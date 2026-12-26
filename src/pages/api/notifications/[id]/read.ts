import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** POST /api/notifications/:id/read — mark one of the user's notifications read. */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const id = context.params.id ?? '';
  const admin = createAdminClient();
  const { error } = await admin
    .from('notifications')
    .update({ read: true })
    .eq('id', id)
    .eq('recipient_id', user.id);
  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to mark the notification as read.');
  }
  return jsonResponse({ success: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
