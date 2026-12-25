import { nextFromSearch, safeNextPath } from './navigation';

export { nextFromSearch };

/** Absolute callback URL for OAuth / email links, preserving a safe `next` path. */
export function callbackUrl(next: string): string {
  const origin = window.location.origin;
  const safe = safeNextPath(next, '/dashboard');
  return `${origin}/auth/callback?next=${encodeURIComponent(safe)}`;
}

export function nextFromLocation(fallback = '/dashboard'): string {
  return nextFromSearch(window.location.search, fallback);
}

/** Maps Supabase Auth error messages to copy that makes sense to a person. */
export function friendlyAuthError(message: string | undefined, fallback: string): string {
  const text = (message ?? '').toLowerCase();
  if (!text) return fallback;
  if (text.includes('invalid login credentials') || text.includes('invalid credentials')) {
    return 'That email and password don’t match. Check them and try again.';
  }
  if (text.includes('email not confirmed') || text.includes('not confirmed')) {
    return 'Your email isn’t verified yet. Enter your inbox and click the link we sent you.';
  }
  if (text.includes('already registered') || text.includes('already been registered') || text.includes('user already exists')) {
    return 'There’s already an account with that email. Try signing in instead.';
  }
  if (text.includes('rate limit') || text.includes('too many') || text.includes('security purposes')) {
    return 'Too many attempts. Please wait a moment and try again.';
  }
  if (text.includes('password') && (text.includes('should be') || text.includes('at least') || text.includes('weak'))) {
    return 'That password isn’t strong enough. Use at least 8 characters with a mix of letters and numbers.';
  }
  if (text.includes('invalid email') || text.includes('unable to validate email')) {
    return 'That email address doesn’t look right. Check it and try again.';
  }
  if (text.includes('expired') || text.includes('invalid') && text.includes('token')) {
    return 'That link has expired or has already been used. Request a new one.';
  }
  if (text.includes('failed to fetch') || text.includes('network')) {
    return 'We couldn’t reach the sign-in service. Check your connection and try again.';
  }
  return fallback;
}

export function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}
