import type { APIRoute } from 'astro';
import { apiHandler, getSiteOrigin, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { deleteRoom, getRoomDetail, updateRoom } from '@/lib/server/rooms';
import { updateRoomSchema } from '@/lib/server/validation';
import { drainDeletionJobs } from '@/lib/server/files';
import { PUBLIC_SITE_URL } from 'astro:env/client';

export const prerender = false;

/** GET /api/rooms/:id — room details. Members only (404 for everyone else). */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();
  const detail = await getRoomDetail(admin, user, roomId, getSiteOrigin(context.request, PUBLIC_SITE_URL));
  return jsonResponse(detail);
});

/** PATCH /api/rooms/:id — owner edits name / description. */
export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const input = updateRoomSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  const room = await updateRoom(admin, user, roomId, input);
  return jsonResponse(room);
});

/** DELETE /api/rooms/:id — owner deletes the room (cascades members/invites/activity). */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();
  await deleteRoom(admin, user, roomId);
  // Deleting a room cascades its file rows and enqueues cleanup jobs via a DB
  // trigger. Try to drain them now; failures stay pending for the worker.
  await drainDeletionJobs(admin);
  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PATCH', 'DELETE']);
