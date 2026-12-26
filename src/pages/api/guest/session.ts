import type { APIRoute } from 'astro';
import { apiHandler, getClientIp, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { createAdminClient } from '@/lib/server/supabase';
import { consumeRateLimit } from '@/lib/server/rate-limit';
import { GUEST_LIMITS, createGuestSession, getGuestSession, isGuestUser, revokeGuestSession } from '@/lib/server/guest';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/**
 * POST /api/guest/session — start a guest session.
 * Body: { displayName }. Rate-limited per IP. The guest identity is created
 * entirely server-side; the client only receives a normal Supabase session cookie.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const { displayName } = (await readJsonBody(context.request)) as { displayName?: unknown };
  if (typeof displayName !== 'string' || displayName.trim().length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Enter a display name to continue as a guest.');
  }
  if (displayName.trim().length > 60) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Display names can be up to 60 characters.');
  }

  const ip = getClientIp(context.request);
  const admin = createAdminClient();
  const outcome = await consumeRateLimit(admin, `guest:create:${ip}`, {
    limit: GUEST_LIMITS.createPerIpPerHour,
    windowSeconds: 3600,
  });
  if (!outcome.allowed) {
    throw new ApiError(429, 'RATE_LIMITED', 'Too many guest sessions from this connection. Please wait a while and try again.', {
      headers: { 'retry-after': String(Math.max(1, outcome.retryAfterSeconds)) },
    });
  }

  const result = await createGuestSession(context, displayName);
  return jsonResponse({ isGuest: true, displayName: result.displayName, expiresAt: result.expiresAt }, { status: 201 });
});

/** GET /api/guest/session — current guest status (registered users get isGuest:false). */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = context.locals.user ?? null;
  if (!user || !isGuestUser(user)) {
    return jsonResponse({ isGuest: false, valid: false });
  }
  const session = await getGuestSession(user.id);
  return jsonResponse({ isGuest: true, valid: session.valid, expired: session.expired, expiresAt: session.expiresAt });
});

/** DELETE /api/guest/session — revoke the current guest session and delete the guest account. */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = context.locals.user ?? null;
  if (!user || !isGuestUser(user)) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'Only guest sessions can be revoked here.');
  }
  await revokeGuestSession(context, user);
  return jsonResponse({ success: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST', 'DELETE']);
