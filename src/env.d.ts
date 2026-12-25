/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** The authenticated Supabase user, validated by the auth server on every request. */
    user: import('@supabase/supabase-js').User | null;
    /** Request-scoped Supabase client bound to the visitor's auth cookies. */
    supabase: import('@supabase/supabase-js').SupabaseClient;
  }
}
