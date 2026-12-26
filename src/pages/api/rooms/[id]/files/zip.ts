import type { APIRoute } from 'astro';
import { apiHandler, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { streamZipDownload } from '@/lib/server/files';
import { zipDownloadSchema } from '@/lib/server/validation';

export const prerender = false;

/**
 * POST /api/rooms/:id/files/zip — stream selected room files as one ZIP.
 * Each requested file is re-checked for room membership, readiness and expiry.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const input = zipDownloadSchema.parse(await readJsonBody(context.request));
  const admin = createAdminClient();
  return streamZipDownload(admin, user, roomId, input.fileIds);
});

export const ALL: APIRoute = () => methodNotAllowed(['POST']);
