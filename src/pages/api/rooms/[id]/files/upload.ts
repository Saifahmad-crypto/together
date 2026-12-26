import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { initUpload } from '@/lib/server/files';
import { uploadInitSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/rooms/:id/files/upload — authorize an upload and reserve quota.
 * The server picks the final (duplicate-safe) filename, derives MIME/category
 * from the extension and decides single-shot vs multipart. Returns either one
 * presigned PUT URL or presigned URLs for every multipart part.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const input = uploadInitSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  const result = await initUpload(admin, user, roomId, input);
  return jsonResponse(result, { status: 201 });
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
