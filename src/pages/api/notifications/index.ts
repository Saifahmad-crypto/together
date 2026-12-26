import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** Helper: simple error message fallback. */
function fallbackMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong.';
}

/**
 * GET /api/notifications — get recent notifications for the authenticated user.
 *   Query: limit (default 50), before (optional, notification ID to start before)
 *   Returns paginated notifications, newest first.
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();

  const { searchParams } = new URL(context.request.url);
  const limit = Number(searchParams.get('limit')) || 50;
  const before = searchParams.get('before') || undefined;

  const { data, error } = await admin
    .rpc('notify_recent', {
      p_recipient_id: user.id,
      p_limit: limit,
      p_before_id: before,
    });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load notifications.', { error: error.message });
  }

  return jsonResponse({ notifications: data });
});

/**
 * GET /api/notifications/unread-count — get unread notification count.
 */
export const GET_unread_count: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();

  const { data: countData } = await admin.rpc('notify_unread_count', {
    p_recipient_id: user.id,
  });

  const count = Number(countData?.count ?? 0);

  return jsonResponse({ unreadCount: count });
});

/**
 * POST /api/notifications/{id}/read — mark one notification as read.
 *   Body: { id: string }
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { id } = await readJsonBody(context.request);

  const admin = createAdminClient();

  const { data, error } = await admin.rpc('notify_mark_read', {
    p_notification_id: id,
  });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to mark notification as read.', { error: error.message });
  }

  return jsonResponse({ success: true, markedRead: true });
});

/**
 * POST /api/notifications/read-all — mark all notifications as read.
 */
export const POST_read_all: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();

  const { data } = await admin.rpc('notify_mark_all_read', {
    p_recipient_id: user.id,
  });

  return jsonResponse({ success: true, markedAll: true, newUnreadCount: data });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);