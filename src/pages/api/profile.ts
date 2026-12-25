import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody, ApiError } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { buildProfile, getProfile, PROFILE_COLUMNS, type ProfileRow } from '@/lib/server/profiles';
import { updateProfileSchema } from '@/lib/server/validation';

export const prerender = false;

export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();
  const profile = await getProfile(admin, user);
  return jsonResponse(profile);
});

export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const input = updateProfileSchema.parse(await readJsonBody(context.request));

  const patch: Record<string, unknown> = {};
  if (input.displayName !== undefined) patch.display_name = input.displayName;
  if (input.avatarColor !== undefined) patch.avatar_color = input.avatarColor;
  if (input.avatarUrl !== undefined) patch.avatar_url = input.avatarUrl;
  if (input.theme !== undefined) patch.theme = input.theme;

  // Use the caller's own client so RLS ("profiles_update_own") is the final gate.
  const supabase = context.locals.supabase;
  const { data, error } = await supabase
    .from('profiles')
    .update(patch)
    .eq('id', user.id)
    .select(PROFILE_COLUMNS)
    .single();

  if (error || !data) {
    if (error?.code === '23514') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Some of those profile details aren’t allowed.');
    }
    throw error ?? new ApiError(500, 'INTERNAL_ERROR', 'We couldn’t save your profile.');
  }

  return jsonResponse(buildProfile(data as ProfileRow, user));
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PATCH']);
