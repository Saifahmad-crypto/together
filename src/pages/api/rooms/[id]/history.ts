import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getRoomHistory } from '@/lib/server/files';

export const prerender = false;

/** GET /api/rooms/:id/history — upload history and download history. Members only. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await getRoomHistory(admin, user, roomId));
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
