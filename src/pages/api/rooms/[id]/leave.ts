import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { leaveRoom } from '@/lib/server/rooms';

export const prerender = false;

/**
 * POST /api/rooms/:id/leave — a member leaves a room. The owner cannot leave
 * (they must delete the room); ownership is always read from the database.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();
  await leaveRoom(admin, user, roomId);
  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
