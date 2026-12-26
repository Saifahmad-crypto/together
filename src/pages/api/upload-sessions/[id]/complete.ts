import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { completeUpload } from '@/lib/server/files';

export const prerender = false;

/**
 * POST /api/upload-sessions/:id/complete — server-side upload completion.
 * Verifies the actual object/parts in R2 (size, MIME, ETags), assembles
 * multipart uploads and only then marks the file ready.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const sessionId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await completeUpload(admin, user, sessionId));
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
