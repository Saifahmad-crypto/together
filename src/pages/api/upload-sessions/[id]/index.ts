import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { abortUploadSession, getUploadSession } from '@/lib/server/files';

export const prerender = false;

/** GET /api/upload-sessions/:id — resumable state + fresh signed URLs. Owner only. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const sessionId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await getUploadSession(admin, user, sessionId));
});

/** DELETE /api/upload-sessions/:id — cancel the upload and clean up bucket state. */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const sessionId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await abortUploadSession(admin, user, sessionId));
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'DELETE']);
