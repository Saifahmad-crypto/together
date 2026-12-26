import { defineMiddleware } from 'astro:middleware';
import { createRequestClient } from '@/lib/server/supabase';
import { safeNextPath } from '@/lib/navigation';
import { getGuestSession, isGuestUser } from '@/lib/server/guest';

/** Pages that require an authenticated session. */
const PROTECTED_PREFIXES = ['/dashboard', '/rooms', '/settings', '/join', '/reset-password', '/notifications', '/profile'];
/** Pages that make no sense once you're signed in. */
const GUEST_ONLY_PATHS = new Set(['/login', '/signup', '/forgot-password']);

function isProtected(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

function applySecurityHeaders(response: Response): void {
  const headers = response.headers;
  if (!headers.has('x-content-type-options')) headers.set('x-content-type-options', 'nosniff');
  if (!headers.has('x-frame-options')) headers.set('x-frame-options', 'DENY');
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  if (!headers.has('permissions-policy')) headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=()');
}

export const onRequest = defineMiddleware(async (context, next) => {
  const pathname = context.url.pathname;
  const search = context.url.search;

  // Request-scoped Supabase client bound to the visitor's auth cookies.
  const supabase = createRequestClient(context.cookies, context.request.headers);
  context.locals.supabase = supabase;
  context.locals.user = null;

  // Validate the session against Supabase Auth (getUser() checks the JWT with
  // the Auth server; it does not merely decode it). This call also refreshes
  // expired tokens and persists the rotated cookies onto the response.
  let user = null;
  try {
    const { data } = await supabase.auth.getUser();
    user = data.user ?? null;
  } catch (error) {
    console.warn('[middleware] session check failed:', error instanceof Error ? error.message : error);
  }
  // Guest identities are real auth users flagged in metadata; validate them
  // against the server-side guest_sessions record (expiry/revocation).
  let guestExpired = false;
  if (user && isGuestUser(user)) {
    try {
      const gs = await getGuestSession(user.id);
      if (!gs.valid) {
        guestExpired = true;
        user = null;
      }
    } catch {
      guestExpired = true;
      user = null;
    }
  }
  context.locals.user = user;

  // API routes enforce their own auth and always answer with JSON (401), so
  // they must never be redirected to an HTML login page.
  if (pathname.startsWith('/api/')) {
    const response = await next();
    try {
      applySecurityHeaders(response);
    } catch {
      /* ignore */
    }
    return response;
  }

  if (isProtected(pathname)) {
    if (!user) {
      if (pathname === '/reset-password') {
        return context.redirect('/forgot-password?notice=link-expired', 303);
      }
      const target = `${pathname}${search}`;
      // Guest-first: room creation/joining and room pages offer a guest identity
      // instead of forcing registration. Expired guests get a recovery notice.
      const isRoomPath = pathname === '/join' || pathname.startsWith('/rooms');
      if (isRoomPath) {
        const notice = guestExpired ? '&notice=guest-expired' : '';
        return context.redirect(`/guest?next=${encodeURIComponent(target)}${notice}`, 303);
      }
      return context.redirect(`/login?next=${encodeURIComponent(target)}`, 303);
    }
    const response = await next();
    applySecurityHeaders(response);
    return response;
  }

  // Guests may visit signup/login (account conversion path) — only bounce
  // fully registered users away from auth pages.
  if (user && !isGuestUser(user) && GUEST_ONLY_PATHS.has(pathname)) {
    const nextParam = context.url.searchParams.get('next');
    return context.redirect(safeNextPath(nextParam, '/dashboard'), 303);
  }

  const response = await next();
  // Response headers may be immutable for some responses; guard defensively.
  try {
    applySecurityHeaders(response);
  } catch {
    /* ignore */
  }
  return response;
});
