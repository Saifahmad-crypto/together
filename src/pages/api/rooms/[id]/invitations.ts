import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { createInvitation } from '@/lib/server/rooms';
import { createInvitationSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/rooms/:id/invitations — the room owner creates a new invitation.
 * Optional email binding, expiry and max uses. The token is generated
 * server-side and only its hash is stored.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const input = createInvitationSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  const invitation = await createInvitation(
    admin,
    user,
    roomId,
    {
      label: input.label ?? null,
      email: input.email ?? null,
      expiresInHours: input.expiresInHours ?? null,
      maxUses: input.maxUses ?? null,
    },
    context.request,
  );
  return jsonResponse(invitation, { status: 201 });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
