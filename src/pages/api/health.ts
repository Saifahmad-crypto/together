import type { APIRoute } from 'astro';
import { createAdminClient } from '@/lib/server/supabase';

export const prerender = false;

/** GET /api/health — liveness probe. Never returns secrets or internal errors. */
export const GET: APIRoute = async () => {
  let database: 'ok' | 'unreachable' = 'unreachable';
  try {
    const admin = createAdminClient();
    const { error } = await admin.from('rooms').select('id', { head: true, count: 'exact' }).limit(1);
    if (!error) database = 'ok';
  } catch {
    database = 'unreachable';
  }
  const healthy = database === 'ok';
  return new Response(
    JSON.stringify({ data: { status: healthy ? 'ok' : 'degraded', database, time: new Date().toISOString() } }),
    {
      status: healthy ? 200 : 503,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    },
  );
};
