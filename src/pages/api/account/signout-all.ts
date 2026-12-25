import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';

export const prerender = false;

/**
 * POST /api/account/signout-all — revokes every session for this account
 * (all devices) and clears the current browser's auth cookies.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  await requireUser(context);
  const { error } = await context.locals.supabase.auth.signOut({ scope: 'global' });
  if (error) {
    console.error('[account/signout-all] failed:', error.message);
    // Even if the global revoke call fails we still clear local cookies.
    await context.locals.supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
  }
  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
