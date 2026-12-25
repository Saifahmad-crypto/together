import { createBrowserClient } from '@supabase/ssr';
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from 'astro:env/client';

/**
 * Cookie-based Supabase client for the browser. Only the public anon key is
 * ever available here; every privileged operation goes through `/api/*`.
 */
export function createBrowserSupabase() {
  return createBrowserClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY);
}
