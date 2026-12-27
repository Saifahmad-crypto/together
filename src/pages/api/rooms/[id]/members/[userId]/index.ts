import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getActorName } from '@/lib/server/profiles';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';
import type { RoomRole } from '@/lib/types';

export const prerender = false;

/** DELETE /api/rooms/:id/members/:userId — remove a member (owner/admin only; never the owner). */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const targetUserId = context.params.userId ?? '';
  const admin = createAdminClient();

  const { data: caller } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  const callerRole = caller?.role as RoomRole | undefined;
  if (callerRole !== 'owner' && callerRole !== 'admin') {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to remove members.');
  }
  const limitOutcome = await consumeRateLimit(admin, `admin_mutation:u:${user.id}`, RATE_LIMITS.adminMutationPerUser);
  if (!limitOutcome.allowed) {
    const wait = Math.max(1, limitOutcome.retryAfterSeconds);
    throw new ApiError(429, 'RATE_LIMITED', `Too many admin changes. Try again in ${wait} seconds.`, {
      headers: { 'retry-after': String(wait) },
    });
  }
  if (targetUserId === user.id) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Use "Leave room" to remove yourself.');
  }

  const { data: target } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', targetUserId)
    .maybeSingle();
  if (!target) {
    throw new ApiError(404, 'NOT_FOUND', 'This user is not a member of the room.');
  }
  if (target.role === 'owner') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'The room owner cannot be removed. Transfer ownership first.');
  }

  const { error } = await admin
    .from('room_members')
    .delete()
    .eq('room_id', roomId)
    .eq('user_id', targetUserId);
  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to remove member.');
  }

  const actorName = await getActorName(admin, user);
  await admin.from('room_activity').insert({
    room_id: roomId,
    actor_id: user.id,
    actor_name: actorName,
    type: 'system',
    detail: { event: 'member_removed', targetUserId },
  });

  return jsonResponse({ success: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['DELETE']);
