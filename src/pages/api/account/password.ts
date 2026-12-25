import type { APIRoute } from 'astro';
import { createClient } from '@supabase/supabase-js';
import { PUBLIC_SUPABASE_ANON_KEY, PUBLIC_SUPABASE_URL } from 'astro:env/client';
import { ApiError, apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { enforceRateLimits, RATE_LIMITS } from '@/lib/server/rate-limit';
import { userProviders } from '@/lib/server/profiles';
import { changePasswordSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/account/password
 * Email/password accounts must prove they know the current password (verified
 * on a throwaway client so the active session is untouched). OAuth-only
 * accounts can set a first password. Rate-limited per user.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  await enforceRateLimits(admin, [{ key: `password_change:u:${user.id}`, rule: RATE_LIMITS.passwordChangePerUser }]);

  const input = changePasswordSchema.parse(await readJsonBody(context.request));
  const hasPasswordIdentity = userProviders(user).includes('email');

  if (hasPasswordIdentity) {
    if (!input.currentPassword) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Enter your current password.');
    }
    if (!user.email) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Your account has no email address to verify against.');
    }
    const verifier = createClient(PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    const { error: verifyError } = await verifier.auth.signInWithPassword({
      email: user.email,
      password: input.currentPassword,
    });
    if (verifyError) {
      throw new ApiError(400, 'INVALID_CREDENTIALS', 'Your current password is incorrect.');
    }
    if (input.currentPassword === input.newPassword) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a new password that is different from your current one.');
    }
  }

  const { error } = await context.locals.supabase.auth.updateUser({ password: input.newPassword });
  if (error) {
    if (/should be different|same password/i.test(error.message)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a new password that is different from your current one.');
    }
    if (/weak|password/i.test(error.message) && error.status && error.status < 500) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'That password isn’t strong enough. Try a longer one.');
    }
    console.error('[account/password] updateUser failed:', error.message);
    throw new ApiError(500, 'INTERNAL_ERROR', 'We couldn’t update your password right now. Please try again.');
  }

  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
