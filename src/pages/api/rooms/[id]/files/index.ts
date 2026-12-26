import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getRoomFiles } from '@/lib/server/files';

export const prerender = false;

/**
 * GET /api/rooms/:id/files — Shared Files listing.
 * Supports ?q= (name search), ?sort=date|name|size|type, ?order=asc|desc and
 * ?type=<category>. Members only; includes usage, quota and upload config.
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const params = context.url.searchParams;
  const admin = createAdminClient();
  const result = await getRoomFiles(admin, user, roomId, {
    q: params.get('q') ?? undefined,
    sort: params.get('sort') ?? undefined,
    order: params.get('order') ?? undefined,
    type: params.get('type') ?? undefined,
  });
  return jsonResponse(result);
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
