import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** GET /api/rooms/:roomId/activity — get recent activity events for a room. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId } = context.params;
  const admin = createAdminClient();

  const { searchParams } = new URL(context.request.url);
  const limit = Number(searchParams.get('limit')) || 30;

  // Check the user is a member of the room
  const { data: membership } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .single();

  if (!membership) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not a member of this room.');
  }

  // Build the query: get activity events for this room, ordered by created_at desc
  let query = admin
    .from('room_activity')
    .select('id, actor_id, type, detail, created_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(limit);

  const { data, error } = await query;

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load activity.', { error: error.message });
  }

  // Format the events for the UI
  const events = (data ?? []).map((a: any) => ({
    id: a.id,
    type: a.type,
    actor_name: a.actor_name ?? 'Someone',
    room_id: a.room_id,
    created_at: a.created_at,
    detail: a.detail,
  }));

  return jsonResponse({ events });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);