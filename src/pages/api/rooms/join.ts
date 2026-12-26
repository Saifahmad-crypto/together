import type { APIRoute } from 'astro';
import { apiHandler, getClientIp, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { joinRoom, type JoinTarget } from '@/lib/server/rooms';
import { joinTargetSchema } from '@/lib/server/validation';
import { assertGuestCanJoinRoom, noteGuestRoomJoined } from '@/lib/server/guest';

export const prerender = false;

/**
 * POST /api/rooms/join
 * Body: { code } or { token }. Re-validates everything on the server and writes
 * the membership with the service-role client. The user id comes from the
 * session, never from the body.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const parsed = joinTargetSchema.parse(await readJsonBody(context.request));
  const target: JoinTarget = 'code' in parsed ? { kind: 'code', code: parsed.code } : { kind: 'invite', token: parsed.token };

  await assertGuestCanJoinRoom(user);
  const admin = createAdminClient();
  const result = await joinRoom(admin, user, target, getClientIp(context.request));
  await noteGuestRoomJoined(user);
  return jsonResponse(result);
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
