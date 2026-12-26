import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/**
 * GET /api/notifications?limit=50 — recent notifications for the signed-in user,
 * plus the unread count (used by the notifications page).
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const limit = Math.min(100, Math.max(1, Number(new URL(context.request.url).searchParams.get('limit')) || 50));

  const [{ data, error }, { count }] = await Promise.all([
    admin.rpc('notify_recent', { p_recipient_id: user.id, p_limit: limit }),
    admin
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_id', user.id)
      .eq('read', false),
  ]);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load notifications.');
  }
  return jsonResponse({ notifications: data ?? [], unreadCount: count ?? 0 });
});

/** POST /api/notifications — mark one notification read. Body: { id } */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { id } = (await readJsonBody(context.request)) as { id?: string };
  if (!id || typeof id !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'A notification id is required.');
  }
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

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
