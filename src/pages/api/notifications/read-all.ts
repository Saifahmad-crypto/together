import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** POST /api/notifications/read-all — mark all of the user's notifications read. */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const { error } = await admin
    .from('notifications')
    .update({ read: true })
    .eq('recipient_id', user.id)
    .eq('read', false);
  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to mark notifications as read.');
  }
  return jsonResponse({ success: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
