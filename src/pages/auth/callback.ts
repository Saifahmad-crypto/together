import type { APIRoute } from 'astro';
import type { EmailOtpType } from '@supabase/supabase-js';
import { safeNextPath } from '@/lib/navigation';
import { createRequestClient } from '@/lib/server/supabase';

export const prerender = false;

const OTP_TYPES: EmailOtpType[] = ['signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email'];

function redirect(location: string): Response {
  return new Response(null, {
    status: 303,
    headers: { location, 'cache-control': 'no-store' },
  });
}

/**
 * GET /auth/callback — the single landing point for links Supabase Auth sends
 * by email and for OAuth redirects.
 *
 *  - OAuth / PKCE links arrive with `?code=...` → exchangeCodeForSession
 *  - Email templates using `{{ .TokenHash }}` arrive with
 *    `?token_hash=...&type=...` → verifyOtp (works even in a different browser)
 *
 * The session is written to http-only cookies by the SSR client. `next` is
 * sanitized so the callback can never be used as an open redirect.
 */
export const GET: APIRoute = async (context) => {
  const url = context.url;
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const rawType = url.searchParams.get('type');
  const requestedNext = url.searchParams.get('next');
  const next = safeNextPath(requestedNext, '/dashboard');
  const isRecovery = rawType === 'recovery' || next === '/reset-password';

  const supabase = createRequestClient(context.cookies, context.request.headers);
  let failure: string | null = null;

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      console.warn('[auth/callback] code exchange failed:', error.message);
      failure = 'link-invalid';
    }
  } else if (tokenHash && rawType && (OTP_TYPES as string[]).includes(rawType)) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: rawType as EmailOtpType });
    if (error) {
      console.warn('[auth/callback] token verification failed:', error.message);
      failure = isRecovery ? 'link-expired' : 'link-invalid';
    }
  } else {
    failure = 'missing-code';
  }

  if (failure) {
    if (isRecovery) return redirect('/forgot-password?notice=link-expired');
    return redirect(`/login?error=${encodeURIComponent(failure)}`);
  }

  // Never send the freshly verified visitor to an auth page.
  if (/^\/(login|signup|forgot-password|auth)(\/|\?|$)/.test(next)) {
    return redirect(isRecovery ? '/reset-password' : '/dashboard');
  }
  return redirect(next);
};
