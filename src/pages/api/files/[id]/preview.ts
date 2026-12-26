import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getFilePreview } from '@/lib/server/files';

export const prerender = false;

/**
 * GET /api/files/:id/preview — metadata plus, for browser-safe types ONLY
 * (raster images, PDF, audio, video, plain text), a short-lived inline URL.
 * HTML/SVG/JS and other active content never get a preview URL.
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const fileId = context.params.id ?? '';
  const admin = createAdminClient();
  return jsonResponse(await getFilePreview(admin, user, fileId));
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
