import type { APIRoute } from 'astro';
import { ApiError, apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { deleteAccountSchema } from '@/lib/server/validation';
import { drainDeletionJobs } from '@/lib/server/files';

export const prerender = false;

/**
 * POST /api/account/delete — permanently deletes the caller's account.
 * Requires the literal confirmation "DELETE". Cascades remove the profile,
 * all rooms they own (with members/invitations/activity) and their memberships.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  deleteAccountSchema.parse(await readJsonBody(context.request));

  const admin = createAdminClient();
  const { error } = await admin.auth.admin.deleteUser(user.id);
  if (error) {
    console.error('[account/delete] admin.deleteUser failed:', error.message);
    throw new ApiError(500, 'INTERNAL_ERROR', 'We couldn’t delete your account right now. Please try again.');
  }

  // Owned rooms (and their files) were cascaded away; drain the cleanup jobs
  // so their bucket objects don't linger. Failures stay pending for retry.
  await drainDeletionJobs(admin);

  // Clear the (now orphaned) session cookies on this device.
  await context.locals.supabase.auth.signOut({ scope: 'local' }).catch(() => undefined);
  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
