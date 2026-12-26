import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { reportUploadPart } from '@/lib/server/files';
import { uploadPartReportSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/upload-sessions/:id/part-complete — report one uploaded part.
 * The ETag and size are verified against the storage provider before the part
 * is recorded as complete.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const sessionId = context.params.id ?? '';
  const input = uploadPartReportSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  return jsonResponse(await reportUploadPart(admin, user, sessionId, input));
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
