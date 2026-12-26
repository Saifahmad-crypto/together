import { timingSafeEqual } from 'node:crypto';
import type { APIRoute } from 'astro';
import { MAINTENANCE_SECRET } from 'astro:env/server';
import { ApiError, apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { createAdminClient } from '@/lib/server/supabase';
import { runMaintenance } from '@/lib/server/files';

export const prerender = false;

function isAuthorized(request: Request): boolean {
  const secret = (MAINTENANCE_SECRET ?? '').trim();
  if (secret.length < 16) {
    throw new ApiError(503, 'MAINTENANCE_UNAUTHORIZED', 'Maintenance is not configured (set MAINTENANCE_SECRET to a long random value).');
  }
  const header = request.headers.get('authorization') ?? '';
  const bearer = /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim() ?? '';
  const provided = bearer || (request.headers.get('x-maintenance-secret') ?? '').trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GET|POST /api/maintenance/process — authenticated maintenance pass:
 * expires files past their expiry, cleans up abandoned upload sessions,
 * reconciles pending deletions and retries due bucket-cleanup jobs.
 *
 * Call from Vercel Cron (Authorization: Bearer <MAINTENANCE_SECRET>) or any
 * scheduler. Never callable without the secret.
 */
const handler: APIRoute = apiHandler(async (context) => {
  if (!isAuthorized(context.request)) {
    throw new ApiError(401, 'MAINTENANCE_UNAUTHORIZED', 'A valid maintenance secret is required.');
  }
  const admin = createAdminClient();
  const summary = await runMaintenance(admin);
  return jsonResponse(summary);
});

export const GET = handler;
export const POST = handler;

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);
