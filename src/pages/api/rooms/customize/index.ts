import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** PATCH /api/rooms/:roomId/customize — customize room details. */
export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId } = context.params;
  const { name, description, avatarUrl } = await readJsonBody(context.request);

  const admin = createAdminClient();

  // Check the user can manage the room (owner or admin)
  const { data: canManage } = await admin.rpc('can_manage_room', {
    p_room_id: roomId,
    p_user_id: user.id,
  });

  if (!canManage) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to customize this room.');
  }

  const room = await admin.from('rooms').select('owner_id').eq('id', roomId).single();

  if (!room) {
    throw new ApiError(404, 'ROOM_NOT_FOUND', 'Room not found.');
  }

  // Admins can customize, but owner_id must remain unchanged
  const patch: Record<string, unknown> = {};
  if (name !== undefined) patch.name = name.trim().length > 0 ? name.trim() : null;
  if (description !== undefined) {
    patch.description = description?.trim() ? description.trim() : null;
    // Length check
    if (patch.description && patch.description.length > 280) {
      throw new ApiError(400, 'DESCRIPTION_TOO_LONG', 'Description cannot exceed 280 characters.');
    }
  }
  // Avatar update - admins can update avatar, but owner_id stays
  if (avatarUrl !== undefined) {
    // Validate URL format
    if (avatarUrl && avatarUrl !== null) {
      if (avatarUrl.length > 2048) {
        throw new ApiError(400, 'AVATAR_TOO_LARGE', 'Avatar URL cannot exceed 2048 characters.');
      }
      if (!avatarUrl.startsWith('https://')) {
        throw new ApiError(400, 'AVATAR_INVALID_URL', 'Avatar URL must be a secure HTTPS URL.');
      }
    }
    patch.avatar_url = avatarUrl || null;
  }

  const { data, error } = await admin
    .from('rooms')
    .update(patch)
    .eq('id', roomId)
    .select()
    .single();

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to update room details.', { error: error.message });
  }

  return jsonResponse({ room: data });
});

/** GET /api/rooms/:roomId/storage — get room storage overview. */
export const GET_storage: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId } = context.params;
  const admin = createAdminClient();

  // Check the user can manage the room
  const { data: canManage } = await admin.rpc('can_manage_room', {
    p_room_id: roomId,
    p_user_id: user.id,
  });

  if (!canManage) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to view room storage.');
  }

  const room = await admin.from('rooms').select('storage_quota_bytes').eq('id', roomId).single();

  if (!room) {
    throw new ApiError(404, 'ROOM_NOT_FOUND', 'Room not found.');
  }

  // Count files and calculate storage used
  const { count: fileCount, error: countError } = await admin
    .from('files')
    .select('size_bytes, storage_key', { count: 'exact' })
    .eq('room_id', roomId)
    .neq('status', 'deleted');

  if (countError) throw countError;

  // Calculate total used storage (only non-deleted files)
  const { data: fileDetails, error: detailError } = await admin
    .from('files')
    .select('size_bytes')
    .eq('room_id', roomId)
    .neq('status', 'deleted');

  let usedStorage = 0;
  if (!detailError && fileDetails) {
    usedStorage = fileDetails.reduce((sum: number, f: any) => sum + (f.size_bytes ?? 0), 0);
  }

  const quota = room.storage_quota_bytes ?? 0;
  const available = quota > 0 ? quota - usedStorage : null;
  const usedMb = usedStorage / (1024 * 1024);
  const availableMb = available !== null ? available / (1024 * 1024) : null;

  // Get file type distribution
  const { data: typeData, error: typeError } = await admin
    .from('files')
    .select('mime_type, size_bytes')
    .eq('room_id', roomId)
    .neq('status', 'deleted');

  const typeDistribution: Record<string, number> = {};
  if (!typeError && typeData) {
    typeData.forEach((f: any) => {
      const ext = f.mime_type?.split('/')[1] ?? 'unknown';
      typeDistribution[ext] = (typeDistribution[ext] ?? 0) + 1;
    });
  }

  // Get largest files
  const { data: largestData, error: largestError } = await admin
    .from('files')
    .select('name, size_bytes')
    .eq('room_id', roomId)
    .neq('status', 'deleted')
    .order('size_bytes', { ascending: false })
    .limit(5);

  const largestFiles = (largestData ?? []).map((f: any) => ({
    name: f.name,
    sizeMb: (f.size_bytes ?? 0) / (1024 * 1024),
  }));

  return jsonResponse({
    quotaBytes: quota,
    usedBytes: usedStorage,
    availableBytes: available,
    usedMb: usedMb?.toFixed(1),
    availableMb: availableMb?.toFixed(1),
    fileCount: fileCount ?? 0,
    typeDistribution,
    largestFiles,
  });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PATCH']);