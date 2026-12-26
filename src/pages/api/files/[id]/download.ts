import type { APIRoute } from 'astro';
import { apiHandler, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { createDownloadTicket } from '@/lib/server/files';

export const prerender = false;

/**
 * GET /api/files/:id/download — authorize, record history and 302-redirect to
 * a short-lived signed attachment URL. Files are served from private storage,
 * so other members can download even after the uploader has gone offline.
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const fileId = context.params.id ?? '';
  const admin = createAdminClient();
  const ticket = await createDownloadTicket(admin, user, fileId);
  return new Response(null, {
    status: 302,
    headers: {
      location: ticket.url,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
    },
  });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
