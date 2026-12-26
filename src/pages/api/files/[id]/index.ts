import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { deleteFile } from '@/lib/server/files';

export const prerender = false;

/**
 * DELETE /api/files/:id — delete a file. Allowed for the uploader or the room
 * owner. The row is marked deletion_pending and a retryable job removes the
 * bucket object (inline first, maintenance worker as backstop).
 */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const fileId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await deleteFile(admin, user, fileId));
});

export const ALL: APIRoute = () => methodNotAllowed(['DELETE']);
