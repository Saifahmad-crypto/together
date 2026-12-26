import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { createRoom, getMyRooms } from '@/lib/server/rooms';
import { createRoomSchema } from '@/lib/server/validation';
import { assertGuestCanCreateRoom, noteGuestRoomCreated } from '@/lib/server/guest';

export const prerender = false;

/** GET /api/rooms — the caller's owned and joined rooms. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  return jsonResponse(await getMyRooms(admin, user.id));
});

/** POST /api/rooms — create a room. Code and invitation are generated server-side. */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const input = createRoomSchema.parse(await readJsonBody(context.request));
  await assertGuestCanCreateRoom(user);
  const admin = createAdminClient();
  const result = await createRoom(admin, user, { name: input.name, description: input.description ?? null }, context.request);
  await noteGuestRoomCreated(user);
  return jsonResponse(result, { status: 201 });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
