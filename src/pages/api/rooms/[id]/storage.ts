import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';
import type { RoomRole } from '@/lib/types';

export const prerender = false;

interface FileSizeRow {
  name: string;
  size_bytes: number | null;
  mime_type: string | null;
}

/** GET /api/rooms/:id/storage — storage overview for managers (owner/admin). */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();

  const { data: caller } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  const callerRole = caller?.role as RoomRole | undefined;
  if (callerRole !== 'owner' && callerRole !== 'admin') {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to view room storage.');
  }

  const { data: room, error: roomError } = await admin
    .from('rooms')
    .select('storage_quota_bytes')
    .eq('id', roomId)
    .maybeSingle();
  if (roomError || !room) {
    throw new ApiError(404, 'ROOM_NOT_FOUND', 'Room not found.');
  }

  const { data: files, error: filesError } = await admin
    .from('files')
    .select('name, size_bytes, mime_type')
    .eq('room_id', roomId)
    .neq('status', 'deleted');
  if (filesError) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load storage usage.');
  }

  const rows = (files ?? []) as FileSizeRow[];
  const usedStorage = rows.reduce((sum, f) => sum + (f.size_bytes ?? 0), 0);
  const quota = (room.storage_quota_bytes as number | null) ?? 0;
  const available = quota > 0 ? quota - usedStorage : null;

  const typeDistribution: Record<string, number> = {};
  for (const f of rows) {
    const ext = f.mime_type?.split('/')[1] ?? 'unknown';
    typeDistribution[ext] = (typeDistribution[ext] ?? 0) + 1;
  }

  const largestFiles = [...rows]
    .sort((a, b) => (b.size_bytes ?? 0) - (a.size_bytes ?? 0))
    .slice(0, 5)
    .map((f) => ({ name: f.name, sizeMb: ((f.size_bytes ?? 0) / (1024 * 1024)).toFixed(1) }));

  return jsonResponse({
    quotaBytes: quota,
    usedBytes: usedStorage,
    availableBytes: available,
    usedMb: (usedStorage / (1024 * 1024)).toFixed(1),
    availableMb: available !== null ? (available / (1024 * 1024)).toFixed(1) : null,
    fileCount: rows.length,
    typeDistribution,
    largestFiles,
  });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
