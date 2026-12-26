import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

interface ActivityRow {
  id: number;
  actor_name: string;
  type: string;
  detail: Record<string, unknown>;
  created_at: string;
}

/** GET /api/rooms/:id/activity — recent activity events for a room (members only). */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();

  const limit = Math.min(100, Math.max(1, Number(new URL(context.request.url).searchParams.get('limit')) || 30));

  const { data: membership } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!membership) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not a member of this room.');
  }

  const { data, error } = await admin
    .from('room_activity')
    .select('id, actor_name, type, detail, created_at')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load activity.');
  }

  const events = ((data ?? []) as ActivityRow[]).map((a) => ({
    id: a.id,
    type: a.type,
    actor_name: a.actor_name ?? 'Someone',
    room_id: roomId,
    created_at: a.created_at,
    detail: a.detail,
  }));

  return jsonResponse({ events });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
