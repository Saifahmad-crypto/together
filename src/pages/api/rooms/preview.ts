import type { APIRoute } from 'astro';
import { apiHandler, getClientIp, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { previewRoom, type JoinTarget } from '@/lib/server/rooms';
import { joinTargetSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/rooms/preview
 * Body: { code } or { token }. Validates the target on the server WITHOUT
 * joining, so the UI can show room details (or the exact reason it can't be
 * joined) before the visitor commits. Rate-limited per user and per IP.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const parsed = joinTargetSchema.parse(await readJsonBody(context.request));
  const target: JoinTarget = 'code' in parsed ? { kind: 'code', code: parsed.code } : { kind: 'invite', token: parsed.token };

  const admin = createAdminClient();
  const preview = await previewRoom(admin, user, target, getClientIp(context.request));
  return jsonResponse(preview);
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
