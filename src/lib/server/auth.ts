import type { APIContext } from 'astro';
import type { User } from '@supabase/supabase-js';
import { ApiError } from './http';
import { createRequestClient } from './supabase';

/**
 * Returns the authenticated user for an API request. The user is always
 * resolved from the verified session cookie (auth.getUser() checks the token
 * with the Supabase Auth server) — never from a request body or query param.
 */
export async function requireUser(context: APIContext): Promise<User> {
  if (context.locals.user) return context.locals.user;
  const supabase = context.locals.supabase ?? createRequestClient(context.cookies, context.request.headers);
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.');
  }
  context.locals.user = data.user;
  return data.user;
}
