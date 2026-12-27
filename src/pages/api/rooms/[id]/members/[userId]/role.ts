import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getActorName } from '@/lib/server/profiles';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';
import type { RoomRole } from '@/lib/types';

export const prerender = false;

const ASSIGNABLE_ROLES: RoomRole[] = ['admin', 'member'];

/** Only owners and admins may manage membership. */
async function requireCanManage(roomId: string, userId: string): Promise<RoomRole> {
  const admin = createAdminClient();
  const { data } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();
  const role = data?.role as RoomRole | undefined;
  if (role !== 'owner' && role !== 'admin') {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to change member roles.');
  }
  return role;
}

/** PATCH /api/rooms/:id/members/:userId/role — change a member's role to admin/member. */
export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const targetUserId = context.params.userId ?? '';
  const { role } = (await readJsonBody(context.request)) as { role?: unknown };

  if (typeof role !== 'string' || !ASSIGNABLE_ROLES.includes(role as RoomRole)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Role must be "admin" or "member". Ownership changes are handled separately.');
  }
  const newRole = role as RoomRole;

  await requireCanManage(roomId, user.id);
  const admin = createAdminClient();
  const limitOutcome = await consumeRateLimit(admin, `admin_mutation:u:${user.id}`, RATE_LIMITS.adminMutationPerUser);
  if (!limitOutcome.allowed) {
    const wait = Math.max(1, limitOutcome.retryAfterSeconds);
    throw new ApiError(429, 'RATE_LIMITED', `Too many admin changes. Try again in ${wait} seconds.`, {
      headers: { 'retry-after': String(wait) },
    });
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
    throw new ApiError(400, 'VALIDATION_ERROR', 'The room owner\'s role cannot be changed here.');
  }

  const { error } = await admin
    .from('room_members')
    .update({ role: newRole })
    .eq('room_id', roomId)
    .eq('user_id', targetUserId);
  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to update member role.');
  }

  const actorName = await getActorName(admin, user);
  await admin.from('room_activity').insert({
    room_id: roomId,
    actor_id: user.id,
    actor_name: actorName,
    type: 'system',
    detail: { event: 'member_role_changed', targetUserId, newRole },
  });

  return jsonResponse({ success: true, newRole });
});

export const ALL: APIRoute = () => methodNotAllowed(['PATCH']);
