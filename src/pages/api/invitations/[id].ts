import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { revokeInvitation } from '@/lib/server/rooms';

export const prerender = false;

/**
 * DELETE /api/invitations/:id — revoke (not hard-delete) an invitation.
 * Only the owner of the invitation's room may revoke it; existing members are
 * unaffected.
 */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const invitationId = context.params.id ?? '';
  const admin = createAdminClient();
  await revokeInvitation(admin, user, invitationId);
  return jsonResponse({ ok: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['DELETE']);
