import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';
import type { RoomRole } from '@/lib/types';

export const prerender = false;

/** PATCH /api/rooms/:id/customize — rename / describe a room (owner or admin). */
export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const body = (await readJsonBody(context.request)) as {
    name?: unknown;
    description?: unknown;
    avatarUrl?: unknown;
  };
  const admin = createAdminClient();

  const { data: caller } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  const callerRole = caller?.role as RoomRole | undefined;
  if (callerRole !== 'owner' && callerRole !== 'admin') {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to customize this room.');
  }
  const limitOutcome = await consumeRateLimit(admin, `admin_mutation:u:${user.id}`, RATE_LIMITS.adminMutationPerUser);
  if (!limitOutcome.allowed) {
    const wait = Math.max(1, limitOutcome.retryAfterSeconds);
    throw new ApiError(429, 'RATE_LIMITED', `Too many admin changes. Try again in ${wait} seconds.`, {
      headers: { 'retry-after': String(wait) },
    });
  }

  const patch: Record<string, unknown> = {};

  if (body.name !== undefined) {
    if (typeof body.name !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Room name must be text.');
    }
    const name = body.name.trim();
    if (name.length === 0 || name.length > 80) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Room names must be 1–80 characters.');
    }
    patch.name = name;
  }

  if (body.description !== undefined) {
    if (body.description !== null && typeof body.description !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Description must be text.');
    }
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (description.length > 280) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Description cannot exceed 280 characters.');
    }
    patch.description = description.length > 0 ? description : null;
  }

  if (body.avatarUrl !== undefined) {
    if (body.avatarUrl !== null && typeof body.avatarUrl !== 'string') {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Avatar URL must be text.');
    }
    if (typeof body.avatarUrl === 'string' && body.avatarUrl.length > 0) {
      if (body.avatarUrl.length > 2048) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Avatar URL cannot exceed 2048 characters.');
      }
      if (!body.avatarUrl.startsWith('https://')) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Avatar URL must be a secure HTTPS URL.');
      }
      patch.avatar_url = body.avatarUrl;
    } else {
      patch.avatar_url = null;
    }
  }

  if (Object.keys(patch).length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Nothing to update.');
  }

  const { data, error } = await admin
    .from('rooms')
    .update(patch)
    .eq('id', roomId)
    .select()
    .single();

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to update room details.');
  }

  return jsonResponse({ room: data });
});

export const ALL: APIRoute = () => methodNotAllowed(['PATCH']);
