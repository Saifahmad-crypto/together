import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { signUploadParts } from '@/lib/server/files';
import { uploadPartUrlsSchema } from '@/lib/server/validation';

export const prerender = false;

/** POST /api/upload-sessions/:id/parts — re-sign selected multipart part URLs. */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const sessionId = context.params.id ?? '';
  const input = uploadPartUrlsSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  const partUrls = await signUploadParts(admin, user, sessionId, input.partNumbers);
  return jsonResponse({ partUrls });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
