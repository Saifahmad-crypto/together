/**
 * Sanitizes a `next` redirect target so it can only ever point to a local path
 * (no open redirects to other origins, no protocol-relative "//evil.com").
 */
export function safeNextPath(value: string | null | undefined, fallback = '/dashboard'): string {
  if (!value) return fallback;
  let candidate = value.trim();
  if (!candidate) return fallback;
  if (!candidate.startsWith('/') || candidate.startsWith('//') || candidate.startsWith('/\\')) return fallback;
  if (candidate.includes('://') || candidate.includes('\n') || candidate.includes('\r')) return fallback;
  // Never bounce back into auth pages (prevents redirect loops).
  if (/^\/(login|signup|forgot-password|auth)(\/|\?|$)/.test(candidate)) return fallback;
  candidate = candidate.slice(0, 512);
  return candidate;
}

export function buildLoginUrl(next: string): string {
  const safe = safeNextPath(next, '');
  if (!safe) return '/login';
  return `/login?next=${encodeURIComponent(safe)}`;
}

/** Reads `next` from a URLSearchParams-like object and returns a safe path. */
export function nextFromSearch(search: string, fallback = '/dashboard'): string {
  try {
    const value = new URLSearchParams(search).get('next');
    return safeNextPath(value, fallback);
  } catch {
    return fallback;
  }
}
