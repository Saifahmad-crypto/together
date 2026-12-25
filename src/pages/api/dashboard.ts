import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { getDashboard } from '@/lib/server/rooms';

export const prerender = false;

export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const data = await getDashboard(admin, user);
  return jsonResponse(data);
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
