import type { APIRoute } from 'astro';

export const prerender = false;

/** Only same-origin paths are accepted (no open redirect via the sign-out form). */
function localRedirectTarget(value: FormDataEntryValue | null): string {
  if (typeof value !== 'string') return '/';
  const target = value.trim();
  if (!target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\')) return '/';
  if (target.includes('://') || /[\r\n]/.test(target) || target.length > 512) return '/';
  return target;
}

/**
 * POST /auth/signout — signs out the current browser session (used by the
 * sidebar and the "sign in with a different account" prompt) and redirects.
 * An optional `next` form field chooses where to land afterwards.
 */
export const POST: APIRoute = async (context) => {
  let next: string = '/';
  try {
    const form = await context.request.formData();
    next = localRedirectTarget(form.get('next'));
  } catch {
    next = '/';
  }
  try {
    await context.locals.supabase.auth.signOut({ scope: 'local' });
  } catch (error) {
    console.warn('[auth/signout] sign-out failed:', error);
  }
  return new Response(null, {
    status: 303,
    headers: { location: next, 'cache-control': 'no-store' },
  });
};
