import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import type { AstroCookies } from 'astro';
import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from 'astro:env/client';
import { SUPABASE_SERVICE_ROLE_KEY } from 'astro:env/server';

interface CookiePair {
  name: string;
  value: string;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Parses a Cookie request header into name/value pairs for @supabase/ssr. */
function parseCookieHeader(header: string | null): CookiePair[] {
  if (!header) return [];
  const pairs: CookiePair[] = [];
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    pairs.push({ name, value: safeDecode(part.slice(index + 1).trim()) });
  }
  return pairs;
}

/**
 * Request-scoped Supabase client that reads and refreshes the visitor's auth
 * cookies. Use it for authentication (auth.getUser / auth.updateUser) and for
 * user-scoped queries where RLS should be the enforcement layer.
 *
 * Astro does not expose every inbound cookie through `cookies.getAll()`, so the
 * incoming Cookie header (already verified and parsed by the server) is used
 * for reads; refreshed cookies are written back through Astro's cookie API.
 */
export function createRequestClient(cookies: AstroCookies, requestHeaders?: Headers): SupabaseClient {
  return createServerClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll() {
        return parseCookieHeader(requestHeaders?.get('cookie') ?? null);
      },
      setAll(cookiesToSet) {
        for (const { name, value, options } of cookiesToSet) {
          try {
            cookies.set(name, value, {
              ...(options as Record<string, unknown>),
              path: options?.path ?? '/',
            });
          } catch {
            // Cookies can only be written while a response is still being
            // assembled. When an endpoint context cannot set cookies, the
            // middleware has already refreshed the session.
          }
        }
      },
    },
  });
}

/**
 * Privileged Supabase client. Bypasses RLS, so it must NEVER be imported from
 * client-side code and every use must be preceded by an explicit server-side
 * authorization check. Returns a fresh instance per call.
 */
export function createAdminClient(): SupabaseClient {
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured');
  }
  return createClient(PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
