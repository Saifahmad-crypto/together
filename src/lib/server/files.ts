// Server-side file engine: authorization, quota-aware upload sessions,
// multipart verification, downloads, ZIP streaming, deletion jobs, history
// and maintenance. Every entry point verifies the caller's room membership.

import { PassThrough, Readable } from 'node:stream';
import type { SupabaseClient, User } from '@supabase/supabase-js';
import yazl from 'yazl';
import { ApiError } from './http';
import { enforceRateLimits, RATE_LIMITS } from './rate-limit';
import { getActorName } from './profiles';
import {
  abortTusUpload,
  createTusUpload,
  deleteObject,
  getFileConfig,
  getObjectStream,
  getTusOffset,
  getTusUploadUrl,
  headObject,
  isStorageConfigured,
  normalizeEtag,
  signDownloadUrl,
  signSingleUploadUrl,
} from './storage';
import {
  CATEGORY_LABELS,
  classifyFile,
  contentDisposition,
  dedupeName,
  previewKindFor,
  sanitizeFileName,
  type FileCategory,
} from '../files/shared';
import type {
  ActiveUploadInfo,
  FileHistoryDownload,
  FileHistoryResponse,
  FileHistoryUpload,
  FileInfo,
  FileUploadConfig,
  PresignedPartUrl,
  RoomFilesResponse,
  StorageUsage,
  UploadInitResult,
  UploadPartInfo,
  UploadSessionState,
} from '../types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROOM_ACCESS_ERROR = 'This room doesn’t exist or you don’t have access to it.';
const FILE_NOT_FOUND_MESSAGE = 'This file doesn’t exist or you don’t have access to it.';

// ---------------------------------------------------------------------------
// Row shapes
// ---------------------------------------------------------------------------

interface FileRow {
  id: string;
  room_id: string;
  uploader_id: string | null;
  uploader_name: string;
  storage_key: string;
  original_name: string;
  name: string;
  mime_type: string;
  category: FileCategory;
  size_bytes: number | string;
  status: 'uploading' | 'ready' | 'deletion_pending' | 'deleted';
  upload_mode: 'single' | 'multipart';
  multipart_upload_id: string | null;
  etag: string | null;
  download_count: number;
  expires_at: string | null;
  completed_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deletion_reason: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  id: string;
  file_id: string;
  room_id: string;
  uploader_id: string | null;
  status: 'active' | 'completed' | 'aborted' | 'expired';
  upload_mode: 'single' | 'multipart';
  declared_size_bytes: number | string;
  part_size_bytes: number | null;
  part_count: number | null;
  r2_upload_id: string | null;
  parts: unknown;
  expires_at: string;
  last_activity_at: string;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface DeletionJobRow {
  id: number | string;
  file_id: string | null;
  room_id: string | null;
  storage_key: string;
  r2_upload_id: string | null;
  reason: string;
  status: 'pending' | 'processing' | 'done' | 'failed';
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  run_after: string;
  locked_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

const FILE_COLUMNS =
  'id, room_id, uploader_id, uploader_name, storage_key, original_name, name, mime_type, category, size_bytes, status, upload_mode, multipart_upload_id, etag, download_count, expires_at, completed_at, deleted_at, deleted_by, deletion_reason, created_at, updated_at';
const SESSION_COLUMNS =
  'id, file_id, room_id, uploader_id, status, upload_mode, declared_size_bytes, part_size_bytes, part_count, r2_upload_id, parts, expires_at, last_activity_at, completed_at, created_at, updated_at';
const JOB_COLUMNS =
  'id, file_id, room_id, storage_key, r2_upload_id, reason, status, attempts, max_attempts, last_error, run_after, locked_at, completed_at, created_at, updated_at';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function num(value: number | string | null | undefined): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isExpired(expiresAt: string | null | undefined, now = Date.now()): boolean {
  if (!expiresAt) return false;
  const time = new Date(expiresAt).getTime();
  return Number.isFinite(time) && time <= now;
}

function normalizeMime(mime: string): string {
  return String(mime ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
}

function parseParts(raw: unknown): UploadPartInfo[] {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = [];
    }
  }
  if (!Array.isArray(value)) return [];
  const parts: UploadPartInfo[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const partNumber = Number(record.partNumber);
    const etag = normalizeEtag(typeof record.etag === 'string' ? record.etag : '');
    const sizeBytes = Number(record.sizeBytes ?? 0);
    if (Number.isInteger(partNumber) && partNumber > 0 && etag) {
      parts.push({ partNumber, etag, sizeBytes: Number.isFinite(sizeBytes) ? sizeBytes : 0 });
    }
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

function clientConfig(): FileUploadConfig {
  const config = getFileConfig();
  return {
    maxFileSizeBytes: config.maxFileSizeBytes,
    multipartThresholdBytes: config.multipartThresholdBytes,
    partSizeBytes: config.partSizeBytes,
    uploadUrlTtlSeconds: config.uploadUrlTtlSeconds,
    sessionTtlHours: config.sessionTtlHours,
    defaultExpiryDays: config.defaultExpiryDays,
  };
}

async function getMembershipRole(admin: SupabaseClient, roomId: string, userId: string): Promise<'owner' | 'admin' | 'member' | null> {
  if (!UUID_RE.test(roomId)) return null;
  const { data, error } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  const role = (data as { role?: string } | null)?.role;
  // 'admin' is a full file member (list/upload/download/delete-as-manager).
  // Anything else — including a hypothetical 'guest' role row — is denied
  // (fail closed). Guests created by the guest flow hold 'member' rows and
  // are unaffected: they gain no admin privileges from this.
  return role === 'owner' || role === 'admin' || role === 'member' ? role : null;
}

async function requireMembership(admin: SupabaseClient, roomId: string, userId: string): Promise<'owner' | 'admin' | 'member'> {
  const role = await getMembershipRole(admin, roomId, userId);
  if (!role) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  return role;
}

function assertStorageReady(): void {
  if (!isStorageConfigured()) {
    throw new ApiError(
      503,
      'STORAGE_UNAVAILABLE',
      'File storage is not configured on this server yet. Add the R2 credentials and try again.',
    );
  }
}

function mapFile(row: FileRow, userId: string, membershipRole: 'owner' | 'admin' | 'member'): FileInfo {
  return {
    id: row.id,
    roomId: row.room_id,
    name: row.name,
    originalName: row.original_name,
    mimeType: row.mime_type,
    category: row.category,
    sizeBytes: num(row.size_bytes),
    uploaderId: row.uploader_id,
    uploaderName: row.uploader_name || 'Former member',
    uploadedAt: row.completed_at,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    downloadCount: row.download_count,
    canDelete: membershipRole === 'owner' || membershipRole === 'admin' || (row.uploader_id !== null && row.uploader_id === userId),
    previewKind: previewKindFor(row.mime_type),
  };
}

/** Fan out notifications in bounded-concurrency chunks (10 at a time). */
async function notifyMembersChunked(recipientIds: string[], send: (recipientId: string) => PromiseLike<unknown>): Promise<void> {
  for (let i = 0; i < recipientIds.length; i += 10) {
    await Promise.all(recipientIds.slice(i, i + 10).map((rid) => send(rid)));
  }
}

async function logActivity(
  admin: SupabaseClient,
  entry: { roomId: string; actorId: string | null; actorName: string; type: 'file_uploaded' | 'file_deleted'; detail: Record<string, unknown> },
): Promise<void> {
  const { error } = await admin.from('room_activity').insert({
    room_id: entry.roomId,
    actor_id: entry.actorId,
    actor_name: entry.actorName,
    type: entry.type,
    detail: entry.detail,
  });
  if (error) console.warn('[files] failed to record activity:', entry.type, error.message);
}

// ---------------------------------------------------------------------------
// Usage, listing & history
// ---------------------------------------------------------------------------

async function readUsage(admin: SupabaseClient, roomId: string, userId: string): Promise<StorageUsage> {
  const config = getFileConfig();
  const { data, error } = await admin.rpc('get_storage_usage', {
    p_room_id: roomId,
    p_user_id: userId,
    p_default_room_quota: config.roomQuotaBytes,
    p_default_account_quota: config.accountQuotaBytes,
  });
  if (error) throw error;
  const row = (Array.isArray(data) ? data[0] : data) as
    | { room_bytes?: number | string; account_bytes?: number | string; room_quota_bytes?: number | string; account_quota_bytes?: number | string }
    | undefined;
  const roomBytes = num(row?.room_bytes);
  const accountBytes = num(row?.account_bytes);
  const roomQuotaBytes = num(row?.room_quota_bytes);
  const accountQuotaBytes = num(row?.account_quota_bytes);
  return {
    roomBytes,
    accountBytes,
    roomQuotaBytes,
    accountQuotaBytes,
    roomRemainingBytes: Math.max(0, roomQuotaBytes - roomBytes),
    accountRemainingBytes: Math.max(0, accountQuotaBytes - accountBytes),
  };
}

async function listActiveUploads(admin: SupabaseClient, roomId: string, userId: string): Promise<ActiveUploadInfo[]> {
  const { data: sessions, error } = await admin
    .from('upload_sessions')
    .select(SESSION_COLUMNS)
    .eq('room_id', roomId)
    .eq('uploader_id', userId)
    .eq('status', 'active')
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  const rows = (sessions ?? []) as unknown as SessionRow[];
  if (rows.length === 0) return [];
  const fileIds = rows.map((row) => row.file_id);
  const { data: files, error: filesError } = await admin
    .from('files')
    .select('id, name, original_name, status, mime_type, category, size_bytes')
    .in('id', fileIds);
  if (filesError) throw filesError;
  const fileMap = new Map(
    ((files ?? []) as unknown as Array<Pick<FileRow, 'id' | 'name' | 'original_name' | 'status' | 'mime_type' | 'category' | 'size_bytes'>>).map(
      (file) => [file.id, file],
    ),
  );
  const active: ActiveUploadInfo[] = [];
  for (const session of rows) {
    const file = fileMap.get(session.file_id);
    if (!file || file.status !== 'uploading') continue;
    const parts = parseParts(session.parts);
    const totalParts = session.part_count ?? 1;
    active.push({
      sessionId: session.id,
      fileId: session.file_id,
      originalName: file.original_name,
      name: file.name,
      sizeBytes: num(session.declared_size_bytes),
      uploadMode: session.upload_mode,
      uploadedParts: parts.length,
      partCount: totalParts,
      uploadedBytes: session.upload_mode === 'single' ? 0 : parts.reduce((sum, part) => sum + part.sizeBytes, 0),
      expiresAt: session.expires_at,
      createdAt: session.created_at,
    });
  }
  return active;
}

export interface RoomFilesQuery {
  q?: string;
  sort?: string;
  order?: string;
  type?: string;
}

const SORT_COLUMNS: Record<string, string> = {
  date: 'completed_at',
  name: 'name',
  size: 'size_bytes',
  type: 'category',
};

export async function getRoomFiles(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  query: RoomFilesQuery = {},
): Promise<RoomFilesResponse> {
  await enforceRateLimits(admin, [{ key: `files_list:u:${user.id}`, rule: RATE_LIMITS.fileListPerUser }]);
  const role = await requireMembership(admin, roomId, user.id);

  const sortKey = query.sort && SORT_COLUMNS[query.sort] ? query.sort : 'date';
  const sortColumn = SORT_COLUMNS[sortKey] as string;
  const ascending = query.order === 'asc' ? true : query.order === 'desc' ? false : sortKey === 'name' || sortKey === 'type';
  const typeFilter = query.type && query.type !== 'all' && query.type in CATEGORY_LABELS ? (query.type as FileCategory) : null;
  const search = (query.q ?? '').trim().slice(0, 100);

  let request = admin
    .from('files')
    .select(FILE_COLUMNS)
    .eq('room_id', roomId)
    .eq('status', 'ready')
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`);
  if (typeFilter) request = request.eq('category', typeFilter);
  if (search) request = request.ilike('name', `%${search.replace(/[\\%_]/g, '\\$&')}%`);
  const { data, error } = await request
    .order(sortColumn, { ascending })
    .order('id', { ascending: false })
    .limit(500);
  if (error) throw error;

  const [usage, activeUploads] = await Promise.all([
    readUsage(admin, roomId, user.id),
    listActiveUploads(admin, roomId, user.id),
  ]);

  return {
    files: ((data ?? []) as unknown as FileRow[]).map((row) => mapFile(row, user.id, role)),
    usage,
    config: clientConfig(),
    activeUploads,
  };
}

export async function getRoomHistory(admin: SupabaseClient, user: User, roomId: string): Promise<FileHistoryResponse> {
  await enforceRateLimits(admin, [{ key: `files_list:u:${user.id}`, rule: RATE_LIMITS.fileListPerUser }]);
  await requireMembership(admin, roomId, user.id);

  const [uploadsResult, downloadsResult] = await Promise.all([
    admin
      .from('files')
      .select('id, name, uploader_name, size_bytes, category, status, completed_at, expires_at, deleted_at')
      .eq('room_id', roomId)
      .not('completed_at', 'is', null)
      .order('created_at', { ascending: false })
      .limit(100),
    admin
      .from('file_downloads')
      .select('id, file_id, file_name, user_id, user_name, kind, bytes, downloaded_at')
      .eq('room_id', roomId)
      .order('downloaded_at', { ascending: false })
      .limit(100),
  ]);
  if (uploadsResult.error) throw uploadsResult.error;
  if (downloadsResult.error) throw downloadsResult.error;

  const uploads: FileHistoryUpload[] = (
    (uploadsResult.data ?? []) as unknown as Array<{
      id: string;
      name: string;
      uploader_name: string;
      size_bytes: number | string;
      category: FileCategory;
      status: string;
      completed_at: string | null;
      expires_at: string | null;
      deleted_at: string | null;
    }>
  ).map((row) => ({
    id: row.id,
    name: row.name,
    uploaderName: row.uploader_name || 'Former member',
    sizeBytes: num(row.size_bytes),
    category: row.category,
    status: row.status === 'ready' ? 'ready' : row.status === 'deletion_pending' ? 'deletion_pending' : 'deleted',
    uploadedAt: row.completed_at,
    expiresAt: row.expires_at,
    deletedAt: row.deleted_at,
  }));

  const downloads: FileHistoryDownload[] = (
    (downloadsResult.data ?? []) as unknown as Array<{
      id: number | string;
      file_id: string | null;
      file_name: string;
      user_id: string | null;
      user_name: string;
      kind: 'single' | 'zip';
      bytes: number | string;
      downloaded_at: string;
    }>
  ).map((row) => ({
    id: String(row.id),
    fileId: row.file_id,
    fileName: row.file_name,
    userId: row.user_id,
    userName: row.user_name || 'Former member',
    kind: row.kind,
    bytes: num(row.bytes),
    downloadedAt: row.downloaded_at,
  }));

  return { uploads, downloads };
}

// ---------------------------------------------------------------------------
// Upload authorization & sessions
// ---------------------------------------------------------------------------

function mapReserveError(error: { message?: string } | null): ApiError | null {
  const message = error?.message ?? '';
  if (message.includes('QUOTA_EXCEEDED:room')) {
    return new ApiError(413, 'QUOTA_EXCEEDED', 'This room doesn’t have enough storage left for this file. Free up space or ask the owner to raise the room quota.', {
      details: { scope: 'room' },
    });
  }
  if (message.includes('QUOTA_EXCEEDED:account')) {
    return new ApiError(413, 'QUOTA_EXCEEDED', 'Your account doesn’t have enough storage left for this file. Delete some of your uploads or raise your account quota.', {
      details: { scope: 'account' },
    });
  }
  if (message.includes('FILE_TOO_LARGE')) {
    const config = getFileConfig();
    return new ApiError(413, 'FILE_TOO_LARGE', `Files can be up to ${Math.round(config.maxFileSizeBytes / (1024 * 1024))} MB.`, {
      details: { maxFileSizeBytes: config.maxFileSizeBytes },
    });
  }
  if (message.includes('UPLOAD_FORBIDDEN') || message.includes('ROOM_NOT_FOUND')) {
    return new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  }
  if (message.includes('INVALID_FILE_NAME')) return new ApiError(400, 'VALIDATION_ERROR', 'That filename isn’t valid. Rename the file and try again.');
  if (message.includes('INVALID_FILE_SIZE')) return new ApiError(400, 'VALIDATION_ERROR', 'That file size is invalid.');
  return null;
}

export async function initUpload(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  input: { fileName: string; sizeBytes: number },
): Promise<UploadInitResult> {
  await enforceRateLimits(admin, [{ key: `file_init:u:${user.id}`, rule: RATE_LIMITS.fileInitPerUser }]);
  await requireMembership(admin, roomId, user.id);
  assertStorageReady();

  const config = getFileConfig();
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes < 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'That file size is invalid.');
  }
  if (input.sizeBytes > config.maxFileSizeBytes) {
    throw new ApiError(413, 'FILE_TOO_LARGE', `Files can be up to ${Math.round(config.maxFileSizeBytes / (1024 * 1024))} MB.`, {
      details: { maxFileSizeBytes: config.maxFileSizeBytes },
    });
  }

  const safeName = sanitizeFileName(input.fileName);
  const { mimeType, category } = classifyFile(safeName);
  const mode: 'single' | 'multipart' = input.sizeBytes > config.multipartThresholdBytes ? 'multipart' : 'single';
  const partSize = mode === 'multipart' ? config.partSizeBytes : null;
  const partCount = mode === 'multipart' && partSize ? Math.ceil(input.sizeBytes / partSize) : null;
  if (partCount !== null && partCount > 10000) {
    throw new ApiError(413, 'FILE_TOO_LARGE', 'That file has too many parts to upload. Try a smaller file.');
  }

  const now = Date.now();
  const sessionExpiresAt = new Date(now + config.sessionTtlHours * 3_600_000).toISOString();
  const fileExpiresAt =
    config.defaultExpiryDays > 0 ? new Date(now + config.defaultExpiryDays * 86_400_000).toISOString() : null;

  const { data, error } = await admin.rpc('reserve_upload', {
    p_room_id: roomId,
    p_uploader_id: user.id,
    p_file_name: safeName,
    p_mime_type: mimeType,
    p_category: category,
    p_size_bytes: input.sizeBytes,
    p_upload_mode: mode,
    p_part_size_bytes: partSize,
    p_part_count: partCount,
    p_max_file_size: config.maxFileSizeBytes,
    p_default_room_quota: config.roomQuotaBytes,
    p_default_account_quota: config.accountQuotaBytes,
    p_session_expires_at: sessionExpiresAt,
    p_file_expires_at: fileExpiresAt,
  });
  if (error) {
    const mapped = mapReserveError(error);
    if (mapped) throw mapped;
    throw error;
  }
  const reservation = (Array.isArray(data) ? data[0] : data) as
    | {
        file_id: string;
        upload_id: string;
        storage_key: string;
        final_name: string;
        original_name: string;
        session_expires_at: string;
        expires_at: string | null;
      }
    | undefined;
  if (!reservation) throw new Error('reserve_upload returned no row');

  let r2UploadId: string | null = null;
  try {
    let partUrls: PresignedPartUrl[] = [];
    let tusToken = '';
    let uploadUrl: string | null = null;
    if (mode === 'multipart') {
      // Supabase TUS: create the resumable session server-side; the browser
      // PATCHes chunks straight to the returned upload URL with x-signature.
      const tus = await createTusUpload(reservation.storage_key, mimeType, input.sizeBytes);
      r2UploadId = tus.uploadId;
      const { error: updateError } = await admin
        .from('files')
        .update({ multipart_upload_id: r2UploadId })
        .eq('id', reservation.file_id)
        .eq('status', 'uploading');
      if (updateError) throw updateError;
      const { error: sessionError } = await admin
        .from('upload_sessions')
        .update({ r2_upload_id: r2UploadId })
        .eq('id', reservation.upload_id);
      if (sessionError) throw sessionError;
      uploadUrl = tus.uploadUrl;
      tusToken = tus.token;
    } else {
      uploadUrl = (await signSingleUploadUrl(reservation.storage_key, mimeType, config.uploadUrlTtlSeconds)).uploadUrl;
    }

    return {
      sessionId: reservation.upload_id,
      fileId: reservation.file_id,
      name: reservation.final_name,
      originalName: reservation.original_name,
      mimeType,
      category,
      sizeBytes: input.sizeBytes,
      mode,
      uploadUrl,
      uploadHeaders:
        mode === 'single'
          ? { 'content-type': mimeType }
          : { 'x-signature': tusToken, 'tus-resumable': '1.0.0.0' },
      partSizeBytes: partSize,
      partCount,
      partUrls,
      expiresAt: reservation.session_expires_at,
      fileExpiresAt: reservation.expires_at,
    };
  } catch (error) {
    // Never leave a quota reservation or R2 multipart upload behind when the
    // storage provider fails while we are preparing the session.
    if (r2UploadId) {
      await abortTusUpload(reservation.storage_key, r2UploadId).catch(() => undefined);
    }
    await admin.from('upload_sessions').delete().eq('id', reservation.upload_id).eq('status', 'active');
    await admin.from('files').delete().eq('id', reservation.file_id).eq('status', 'uploading');
    await processPendingJobsForStorageKey(admin, reservation.storage_key).catch(() => undefined);
    throw error;
  }
}

async function loadOwnedSession(
  admin: SupabaseClient,
  user: User,
  sessionId: string,
): Promise<{ session: SessionRow; file: FileRow }> {
  if (!UUID_RE.test(sessionId)) throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'That upload session doesn’t exist.');
  const { data, error } = await admin.from('upload_sessions').select(SESSION_COLUMNS).eq('id', sessionId).maybeSingle();
  if (error) throw error;
  const session = (data as unknown as SessionRow | null) ?? null;
  if (!session || session.uploader_id !== user.id) {
    throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'That upload session doesn’t exist.');
  }
  await requireMembership(admin, session.room_id, user.id);
  const { data: fileData, error: fileError } = await admin.from('files').select(FILE_COLUMNS).eq('id', session.file_id).maybeSingle();
  if (fileError) throw fileError;
  const file = (fileData as unknown as FileRow | null) ?? null;
  if (!file) throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'That upload session doesn’t exist.');
  return { session, file };
}

async function buildSessionState(
  session: SessionRow,
  file: FileRow,
  options: { withUrls: boolean },
): Promise<UploadSessionState> {
  const config = getFileConfig();
  let uploadUrl: string | null = null;
  let tusToken = '';
  const partUrls: PresignedPartUrl[] = [];
  if (options.withUrls && session.status === 'active' && !isExpired(session.expires_at)) {
    if (session.upload_mode === 'single') {
      uploadUrl = (await signSingleUploadUrl(file.storage_key, file.mime_type, config.uploadUrlTtlSeconds)).uploadUrl;
    } else if (session.r2_upload_id) {
      // TUS resume: fresh signed-upload token (per-object) + stored upload URL.
      tusToken = (await signSingleUploadUrl(file.storage_key, file.mime_type, config.uploadUrlTtlSeconds)).token;
      uploadUrl = getTusUploadUrl(session.r2_upload_id);
    }
  }
  return {
    sessionId: session.id,
    fileId: session.file_id,
    roomId: session.room_id,
    originalName: file.original_name,
    name: file.name,
    mimeType: file.mime_type,
    category: file.category,
    sizeBytes: num(session.declared_size_bytes),
    mode: session.upload_mode,
    status: session.status,
    partSizeBytes: session.part_size_bytes,
    partCount: session.part_count,
    uploadedParts: parseParts(session.parts),
    uploadUrl,
    uploadHeaders:
      session.upload_mode === 'single'
        ? { 'content-type': file.mime_type }
        : { 'x-signature': tusToken, 'tus-resumable': '1.0.0.0' },
    partUrls,
    expiresAt: session.expires_at,
    fileExpiresAt: file.expires_at,
  };
}

/** Active upload state for the owner; used by the client to resume uploads. */
export async function getUploadSession(admin: SupabaseClient, user: User, sessionId: string): Promise<UploadSessionState> {
  await enforceRateLimits(admin, [{ key: `file_poll:u:${user.id}`, rule: RATE_LIMITS.fileUploadPollPerUser }]);
  const { session, file } = await loadOwnedSession(admin, user, sessionId);
  if (session.status === 'active' && isExpired(session.expires_at)) {
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session expired. Start the upload again.');
  }
  if (session.status === 'completed' || file.status !== 'uploading') {
    throw new ApiError(409, 'UPLOAD_SESSION_EXPIRED', 'This upload is no longer active.');
  }
  if (session.status !== 'active') {
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session is closed. Start the upload again.');
  }
  assertStorageReady();
  return buildSessionState(session, file, { withUrls: true });
}

/** Re-signs URLs for selected multipart parts (short-lived presigned URLs expire). */
export async function signUploadParts(
  admin: SupabaseClient,
  user: User,
  sessionId: string,
  partNumbers: number[],
): Promise<PresignedPartUrl[]> {
  await enforceRateLimits(admin, [{ key: `file_poll:u:${user.id}`, rule: RATE_LIMITS.fileUploadPollPerUser }]);
  const { session, file } = await loadOwnedSession(admin, user, sessionId);
  if (session.status !== 'active' || isExpired(session.expires_at) || file.status !== 'uploading') {
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session expired. Start the upload again.');
  }
  if (session.upload_mode !== 'multipart' || !session.r2_upload_id || !session.part_count) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'This upload is not a multipart upload.');
  }
  const unique = Array.from(new Set(partNumbers)).sort((a, b) => a - b);
  if (unique.length === 0 || unique.some((n) => !Number.isInteger(n) || n < 1 || n > (session.part_count as number))) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'That part number is out of range for this upload.');
  }
  assertStorageReady();
  // TUS has a single upload URL per session; every part PATCHes to it at its
  // offset. Returned per-part for API compatibility with existing clients.
  const url = getTusUploadUrl(session.r2_upload_id);
  return unique.map((partNumber) => ({ partNumber, url }));
}

/**
 * Records a completed part only after confirming with the storage provider
 * (TUS HEAD offset) that the bytes up to this part's end have arrived.
 * TUS exposes no per-part ETags, so verification is offset/length based;
 * any client-reported etag is informational only.
 */
export async function reportUploadPart(
  admin: SupabaseClient,
  user: User,
  sessionId: string,
  input: { partNumber: number; etag?: string },
): Promise<{ part: UploadPartInfo; uploadedParts: UploadPartInfo[]; uploadedBytes: number }> {
  await enforceRateLimits(admin, [{ key: `file_poll:u:${user.id}`, rule: RATE_LIMITS.fileUploadPollPerUser }]);
  const { session, file } = await loadOwnedSession(admin, user, sessionId);
  if (session.status !== 'active' || isExpired(session.expires_at) || file.status !== 'uploading') {
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session expired. Start the upload again.');
  }
  if (session.upload_mode !== 'multipart' || !session.r2_upload_id || !session.part_size_bytes || !session.part_count) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'This upload is not a multipart upload.');
  }
  if (!Number.isInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > session.part_count) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'That part number is out of range for this upload.');
  }
  assertStorageReady();

  const declared = num(session.declared_size_bytes);
  const partSize = session.part_size_bytes;
  const chunkStart = (input.partNumber - 1) * partSize;
  const chunkSize = Math.min(partSize, declared - chunkStart);
  const expectedOffset = chunkStart + chunkSize;
  const offset = await getTusOffset(session.r2_upload_id);
  if (chunkSize <= 0) {
    throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'We couldn’t verify that upload part. Please try sending it again.');
  }
  if (offset === null) {
    // The TUS session is gone because the final chunk already published the
    // object atomically — verify against the published object instead.
    const head = await headObject(file.storage_key);
    if (!head || head.sizeBytes < expectedOffset) {
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'We couldn’t verify that upload part. Please try sending it again.');
    }
  } else if (offset < expectedOffset) {
    throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'We couldn’t verify that upload part. Please try sending it again.');
  }
  const remote: UploadPartInfo = {
    partNumber: input.partNumber,
    etag: normalizeEtag(input.etag) || `tus-offset-${offset}`,
    sizeBytes: chunkSize,
  };

  const parts = parseParts(session.parts).filter((part) => part.partNumber !== remote.partNumber);
  parts.push(remote);
  parts.sort((a, b) => a.partNumber - b.partNumber);
  const { error } = await admin
    .from('upload_sessions')
    .update({ parts, last_activity_at: new Date().toISOString() })
    .eq('id', session.id)
    .eq('status', 'active');
  if (error) throw error;

  return {
    part: remote,
    uploadedParts: parts,
    uploadedBytes: parts.reduce((sum, part) => sum + part.sizeBytes, 0),
  };
}

async function discardUploadingFile(admin: SupabaseClient, sessionId: string, file: FileRow): Promise<void> {
  await admin.from('upload_sessions').update({ status: 'aborted' }).eq('id', sessionId).eq('status', 'active');
  await admin.from('files').delete().eq('id', file.id).eq('status', 'uploading');
  await processPendingJobsForStorageKey(admin, file.storage_key).catch((error) => {
    console.warn('[files] deferred upload cleanup:', error instanceof Error ? error.message : error);
  });
}

/** Server-side completion: verifies the real object/parts in R2 before marking ready. */
export async function completeUpload(admin: SupabaseClient, user: User, sessionId: string): Promise<FileInfo> {
  await enforceRateLimits(admin, [{ key: `file_poll:u:${user.id}`, rule: RATE_LIMITS.fileUploadPollPerUser }]);
  const { session, file } = await loadOwnedSession(admin, user, sessionId);
  const role = await requireMembership(admin, file.room_id, user.id);

  // Idempotent: completing an already-completed session returns the file.
  if (session.status === 'completed' && file.status === 'ready') {
    return mapFile(file, user.id, role);
  }
  if (session.status !== 'active' || (file.status !== 'uploading' && file.status !== 'ready')) {
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session is closed. Start the upload again.');
  }
  if (isExpired(session.expires_at)) {
    await discardUploadingFile(admin, session.id, file);
    throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session expired. Start the upload again.');
  }
  assertStorageReady();

  const declared = num(session.declared_size_bytes);
  let actualSize: number;
  let etag: string;

  if (session.upload_mode === 'single') {
    const head = await headObject(file.storage_key);
    if (!head) {
      throw new ApiError(400, 'UPLOAD_INCOMPLETE', 'We haven’t received this file yet. Let the upload finish and try again.');
    }
    if (normalizeMime(head.mimeType) !== normalizeMime(file.mime_type)) {
      await discardUploadingFile(admin, session.id, file);
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'The uploaded file type didn’t match what was authorized. Please upload it again.');
    }
    if (head.sizeBytes > declared) {
      await discardUploadingFile(admin, session.id, file);
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'The uploaded file was larger than authorized. Please upload it again.');
    }
    actualSize = head.sizeBytes;
    etag = head.etag;
  } else {
    // TUS finalization: Supabase publishes the object atomically when the
    // final chunk lands. Verify (a) the TUS offset reached the declared
    // length — or the session already published and HEAD is gone — and
    // (b) the published object matches expected size and MIME type.
    const partSize = session.part_size_bytes ?? 0;
    const partCount = session.part_count ?? 0;
    if (!session.r2_upload_id || !partSize || !partCount) {
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'This multipart upload is missing its upload id. Start again.');
    }
    const offset = await getTusOffset(session.r2_upload_id);
    if (offset !== null && offset < declared) {
      const firstMissing = Math.floor(offset / partSize) + 1;
      const missing = Array.from({ length: partCount - firstMissing + 1 }, (_, i) => firstMissing + i);
      throw new ApiError(409, 'UPLOAD_INCOMPLETE', 'Some parts of this file haven’t arrived yet. Resume the upload to finish it.', {
        details: { missingParts: missing },
      });
    }
    const head = await headObject(file.storage_key);
    if (!head) {
      const missing = Array.from({ length: partCount }, (_, i) => i + 1);
      throw new ApiError(409, 'UPLOAD_INCOMPLETE', 'Some parts of this file haven’t arrived yet. Resume the upload to finish it.', {
        details: { missingParts: missing },
      });
    }
    if (normalizeMime(head.mimeType) !== normalizeMime(file.mime_type)) {
      await discardUploadingFile(admin, session.id, file);
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'The uploaded file type didn’t match what was authorized. Please upload it again.');
    }
    if (head.sizeBytes !== declared) {
      await discardUploadingFile(admin, session.id, file);
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'The assembled file size didn’t match the uploaded parts. Please upload it again.');
    }
    actualSize = head.sizeBytes;
    etag = head.etag;
  }

  const { data, error } = await admin.rpc('complete_upload_record', {
    p_session_id: session.id,
    p_uploader_id: user.id,
    p_actual_size: actualSize,
    p_etag: etag,
  });
  if (error) {
    const message = error.message ?? '';
    await discardUploadingFile(admin, session.id, file);
    if (message.includes('SIZE_MISMATCH')) {
      throw new ApiError(400, 'UPLOAD_VERIFICATION_FAILED', 'The uploaded file was larger than authorized. Please upload it again.');
    }
    if (message.includes('UPLOAD_SESSION_EXPIRED')) {
      throw new ApiError(410, 'UPLOAD_SESSION_EXPIRED', 'This upload session expired. Start the upload again.');
    }
    throw error;
  }
  const completed = (Array.isArray(data) ? data[0] : data) as
    | { file_id: string; room_id: string; name: string; size_bytes: number | string; uploaded_at: string | null }
    | undefined;
  if (!completed) throw new Error('complete_upload_record returned no row');

  const readyFile: FileRow = {
    ...file,
    status: 'ready',
    size_bytes: actualSize,
    etag,
    multipart_upload_id: null,
    completed_at: completed.uploaded_at,
  };
  const actorName = file.uploader_name || (await getActorName(admin, user));
  await logActivity(admin, {
    roomId: file.room_id,
    actorId: user.id,
    actorName,
    type: 'file_uploaded',
    detail: { fileId: file.id, name: readyFile.name, sizeBytes: actualSize, category: file.category },
  });

  // Notify all room members (except uploader) that a file was uploaded
  const { data: members } = await admin
    .from('room_members')
    .select('user_id')
    .eq('room_id', file.room_id)
    .neq('user_id', user.id);
  if (members && members.length > 0) {
    const recipientIds = members.map((m: { user_id: string }) => m.user_id).filter(Boolean);
    await notifyMembersChunked(recipientIds, (rid) =>
      admin.rpc('notify_insert', {
        p_recipient_id: rid,
        p_type: 'file_uploaded',
        p_title: 'File uploaded',
        p_description: `${actorName} uploaded ${readyFile.name}.`,
        p_room_id: file.room_id,
        p_user_id: user.id,
        p_related_id: file.id,
      })
    );
  }

  return mapFile(readyFile, user.id, role);
}

/** Cancels an unfinished upload: removes the row and aborts/deletes bucket state. */
export async function abortUploadSession(
  admin: SupabaseClient,
  user: User,
  sessionId: string,
): Promise<{ aborted: true; cleaned: boolean }> {
  await enforceRateLimits(admin, [{ key: `file_delete:u:${user.id}`, rule: RATE_LIMITS.fileDeletePerUser }]);
  const { session, file } = await loadOwnedSession(admin, user, sessionId);
  if (session.status === 'completed' || file.status === 'ready') {
    throw new ApiError(409, 'UPLOAD_SESSION_EXPIRED', 'This upload already finished. Delete the file instead.');
  }
  const storageKey = file.storage_key;
  await admin.from('upload_sessions').delete().eq('id', session.id);
  await admin.from('files').delete().eq('id', file.id).eq('status', 'uploading');
  const jobs = await processPendingJobsForStorageKey(admin, storageKey).catch((error) => {
    console.warn('[files] abort cleanup deferred:', error instanceof Error ? error.message : error);
    return [] as string[];
  });
  return { aborted: true, cleaned: jobs.every((status) => status === 'done') };
}

// ---------------------------------------------------------------------------
// Download authorization, previews, history recording
// ---------------------------------------------------------------------------

async function loadFileForMember(
  admin: SupabaseClient,
  user: User,
  fileId: string,
): Promise<{ file: FileRow; role: 'owner' | 'admin' | 'member' }> {
  if (!UUID_RE.test(fileId)) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  const { data, error } = await admin.from('files').select(FILE_COLUMNS).eq('id', fileId).maybeSingle();
  if (error) throw error;
  const file = (data as unknown as FileRow | null) ?? null;
  if (!file) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  // Authorization first: non-members must not learn whether the file exists.
  const role = await getMembershipRole(admin, file.room_id, user.id);
  if (!role) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  return { file, role };
}

function assertFileDownloadable(file: FileRow): void {
  if (file.status !== 'ready') throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  if (isExpired(file.expires_at)) {
    throw new ApiError(410, 'FILE_EXPIRED', 'This file has expired and is no longer available.');
  }
}

export interface PreviewResult {
  file: FileInfo;
  preview: { kind: NonNullable<FileInfo['previewKind']>; url: string; mimeType: string; expiresAt: string } | null;
}

export async function getFilePreview(admin: SupabaseClient, user: User, fileId: string): Promise<PreviewResult> {
  await enforceRateLimits(admin, [{ key: `file_download:u:${user.id}`, rule: RATE_LIMITS.fileDownloadPerUser }]);
  const { file, role } = await loadFileForMember(admin, user, fileId);
  assertFileDownloadable(file);
  const info = mapFile(file, user.id, role);
  const kind = previewKindFor(file.mime_type);
  if (!kind) return { file: info, preview: null };
  assertStorageReady();
  const ttl = getFileConfig().previewUrlTtlSeconds;
  const url = await signDownloadUrl({
    storageKey: file.storage_key,
    fileName: file.name,
    mimeType: file.mime_type,
    mode: 'inline',
    expiresIn: ttl,
  });
  return {
    file: info,
    preview: {
      kind,
      url,
      mimeType: file.mime_type,
      expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    },
  };
}

async function recordDownloads(
  admin: SupabaseClient,
  user: User,
  files: FileRow[],
  kind: 'single' | 'zip',
): Promise<void> {
  if (files.length === 0) return;
  const userName = await getActorName(admin, user);
  const rows = files.map((file) => ({
    file_id: file.id,
    room_id: file.room_id,
    user_id: user.id,
    user_name: userName,
    file_name: file.name,
    kind,
    bytes: num(file.size_bytes),
  }));
  const { error } = await admin.from('file_downloads').insert(rows);
  if (error) throw error;
  // Atomic increment in the database (migration #19) — no read-modify-write race.
  await Promise.all(
    files.map((file) =>
      admin
        .rpc('increment_file_download_count', { p_file_id: file.id })
        .then(({ error: updateError }) => {
          if (updateError) console.warn('[files] could not bump download_count:', updateError.message);
        }),
    ),
  );
}

export interface DownloadTicket {
  url: string;
  expiresAt: string;
  fileName: string;
  fileId: string;
}

/** Authorizes a single-file download, records history and returns a signed URL. */
export async function createDownloadTicket(admin: SupabaseClient, user: User, fileId: string): Promise<DownloadTicket> {
  await enforceRateLimits(admin, [{ key: `file_download:u:${user.id}`, rule: RATE_LIMITS.fileDownloadPerUser }]);
  const { file } = await loadFileForMember(admin, user, fileId);
  assertFileDownloadable(file);
  assertStorageReady();
  const ttl = getFileConfig().downloadUrlTtlSeconds;
  const url = await signDownloadUrl({
    storageKey: file.storage_key,
    fileName: file.name,
    mimeType: file.mime_type,
    mode: 'attachment',
    expiresIn: ttl,
  });
  await recordDownloads(admin, user, [file], 'single');
  return {
    url,
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
    fileName: file.name,
    fileId: file.id,
  };
}

/**
 * Streams a ZIP of selected room files straight from private storage. Files are
 * read server-side, so the original uploader never needs to be online.
 */
export async function streamZipDownload(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  rawFileIds: string[],
): Promise<Response> {
  await enforceRateLimits(admin, [{ key: `file_download:u:${user.id}`, rule: RATE_LIMITS.fileDownloadPerUser }]);
  await requireMembership(admin, roomId, user.id);
  assertStorageReady();

  const fileIds = Array.from(new Set(rawFileIds));
  if (fileIds.length === 0) throw new ApiError(400, 'ZIP_EMPTY', 'Choose at least one file to download.');
  if (fileIds.length > 100) throw new ApiError(400, 'VALIDATION_ERROR', 'You can download up to 100 files in one ZIP.');
  if (fileIds.some((id) => !UUID_RE.test(id))) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);

  const { data: roomData, error: roomError } = await admin.from('rooms').select('name').eq('id', roomId).maybeSingle();
  if (roomError) throw roomError;
  const roomName = (roomData as { name?: string } | null)?.name ?? 'room';

  const { data, error } = await admin.from('files').select(FILE_COLUMNS).in('id', fileIds).eq('room_id', roomId);
  if (error) throw error;
  const byId = new Map(((data ?? []) as unknown as FileRow[]).map((file) => [file.id, file]));
  const files: FileRow[] = [];
  for (const id of fileIds) {
    const file = byId.get(id);
    if (!file || file.status !== 'ready') throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
    if (isExpired(file.expires_at)) throw new ApiError(410, 'FILE_EXPIRED', 'One of these files has expired and is no longer available.');
    files.push(file);
  }

  await recordDownloads(admin, user, files, 'zip');

  // Streams are opened lazily, one entry at a time, so a 100-file ZIP never
  // holds 100 concurrent storage connections open.
  const zip = new yazl.ZipFile();
  const usedNames = new Set<string>();
  for (const file of files) {
    let entryName = sanitizeFileName(file.name);
    let counter = 1;
    while (usedNames.has(entryName.toLowerCase())) {
      entryName = dedupeName(sanitizeFileName(file.name), usedNames, counter);
      counter += 1;
    }
    usedNames.add(entryName.toLowerCase());
    const mtime = new Date(file.completed_at ?? file.created_at);
    const storageKey = file.storage_key;
    const sizeBytes = num(file.size_bytes);
    zip.addReadStreamLazy(
      entryName,
      {
        mtime: Number.isNaN(mtime.getTime()) ? new Date() : mtime,
        mode: 0o100644,
        compress: sizeBytes > 0,
        size: sizeBytes,
      },
      (callback) => {
        getObjectStream(storageKey)
          .then((object) => {
            if (!object) {
              callback(new Error(`Object missing for ZIP entry: ${storageKey}`), undefined as never);
              return;
            }
            callback(null, Readable.from(object.body as AsyncIterable<Uint8Array>));
          })
          .catch((error) => callback(error instanceof Error ? error : new Error(String(error)), undefined as never));
      },
    );
  }
  zip.end();

  // Bridge yazl's Node stream to a web stream, forwarding upstream errors so
  // the response never hangs half-finished.
  const bridge = new PassThrough();
  zip.outputStream.pipe(bridge);
  zip.on('error', (error) => bridge.destroy(error instanceof Error ? error : new Error(String(error))));
  bridge.on('error', (error) => console.warn('[files] zip stream error:', error.message));

  const zipName = sanitizeFileName(`${roomName} - shared files.zip`);
  const webStream = Readable.toWeb(bridge) as unknown as ReadableStream<Uint8Array>;
  return new Response(webStream, {
    status: 200,
    headers: {
      'content-type': 'application/zip',
      'content-disposition': contentDisposition('attachment', zipName),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

// ---------------------------------------------------------------------------
// Deletion jobs & maintenance
// ---------------------------------------------------------------------------

const JOB_REASONS = new Set([
  'user_deleted',
  'owner_deleted',
  'admin_deleted',
  'room_deleted',
  'account_deleted',
  'expired',
  'upload_aborted',
  'upload_expired',
  'row_deleted',
]);

async function claimDeletionJob(admin: SupabaseClient, jobId: number | string): Promise<DeletionJobRow | null> {
  const { data, error } = await admin
    .from('file_deletion_jobs')
    .update({ status: 'processing', locked_at: new Date().toISOString() })
    .eq('id', jobId)
    .eq('status', 'pending')
    .lte('run_after', new Date().toISOString())
    .select(JOB_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  const job = (data as unknown as DeletionJobRow | null) ?? null;
  if (!job) return null;
  // Attempts are incremented separately so the UPDATE above stays simple and
  // works identically on every PostgREST version.
  const { data: bumped, error: bumpError } = await admin
    .from('file_deletion_jobs')
    .update({ attempts: Number(job.attempts) + 1 })
    .eq('id', job.id)
    .eq('status', 'processing')
    .select(JOB_COLUMNS)
    .maybeSingle();
  if (bumpError) throw bumpError;
  return (bumped as unknown as DeletionJobRow | null) ?? { ...job, attempts: Number(job.attempts) + 1 };
}

/** Executes one pending deletion job. Idempotent; retries with backoff on failure. */
export async function processDeletionJob(admin: SupabaseClient, jobId: number | string): Promise<'done' | 'pending' | 'failed' | 'skipped'> {
  let job: DeletionJobRow | null;
  try {
    job = await claimDeletionJob(admin, jobId);
  } catch (error) {
    console.warn('[files] could not claim deletion job:', error instanceof Error ? error.message : error);
    return 'skipped';
  }
  if (!job) return 'skipped';

  try {
    if (job.r2_upload_id) {
      await abortTusUpload(job.storage_key, job.r2_upload_id);
    }
    await deleteObject(job.storage_key);
    const now = new Date().toISOString();
    await admin
      .from('file_deletion_jobs')
      .update({ status: 'done', completed_at: now, last_error: null, locked_at: null })
      .eq('id', job.id);
    if (job.file_id) {
      await admin
        .from('files')
        .update({ status: 'deleted', deleted_at: now, deletion_reason: job.reason })
        .eq('id', job.file_id)
        .neq('status', 'deleted');
    }
    return 'done';
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 500);
    const attempts = Number(job.attempts);
    const failed = attempts >= Number(job.max_attempts);
    const backoffSeconds = Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
    const { error: updateError } = await admin
      .from('file_deletion_jobs')
      .update({
        status: failed ? 'failed' : 'pending',
        last_error: message,
        locked_at: null,
        run_after: new Date(Date.now() + backoffSeconds * 1000).toISOString(),
      })
      .eq('id', job.id);
    if (updateError) console.warn('[files] could not update failed deletion job:', updateError.message);
    console.warn(`[files] deletion job ${job.id} failed (attempt ${attempts}):`, message);
    return failed ? 'failed' : 'pending';
  }
}

async function processPendingJobsForStorageKey(admin: SupabaseClient, storageKey: string): Promise<Array<'done' | 'pending' | 'failed' | 'skipped'>> {
  const { data, error } = await admin
    .from('file_deletion_jobs')
    .select('id')
    .eq('storage_key', storageKey)
    .eq('status', 'pending')
    .lte('run_after', new Date().toISOString())
    .order('id', { ascending: true })
    .limit(5);
  if (error) throw error;
  const statuses: Array<'done' | 'pending' | 'failed' | 'skipped'> = [];
  for (const row of (data ?? []) as Array<{ id: number | string }>) {
    statuses.push(await processDeletionJob(admin, row.id));
  }
  return statuses;
}

export interface DeleteFileResult {
  id: string;
  status: 'deleted' | 'deletion_pending';
}

export async function deleteFile(admin: SupabaseClient, user: User, fileId: string): Promise<DeleteFileResult> {
  await enforceRateLimits(admin, [{ key: `file_delete:u:${user.id}`, rule: RATE_LIMITS.fileDeletePerUser }]);
  if (!UUID_RE.test(fileId)) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  const { data, error } = await admin.from('files').select(FILE_COLUMNS).eq('id', fileId).maybeSingle();
  if (error) throw error;
  let file = (data as unknown as FileRow | null) ?? null;
  if (!file) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  const role = await getMembershipRole(admin, file.room_id, user.id);
  if (!role) throw new ApiError(404, 'FILE_NOT_FOUND', FILE_NOT_FOUND_MESSAGE);
  const isUploader = file.uploader_id === user.id;
  if (!isUploader && role !== 'owner' && role !== 'admin') {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'Only the person who uploaded this file, an admin, or the room owner can delete it.');
  }

  if (file.status === 'deleted') return { id: file.id, status: 'deleted' };

  if (file.status === 'uploading') {
    // Abort an in-flight upload through the same durable cleanup path.
    await admin.from('upload_sessions').delete().eq('file_id', file.id);
    await admin.from('files').delete().eq('id', file.id).eq('status', 'uploading');
  } else if (file.status === 'ready') {
    const reason = !isUploader && role === 'owner' ? 'owner_deleted' : !isUploader && role === 'admin' ? 'admin_deleted' : 'user_deleted';
    const now = new Date().toISOString();
    const { data: updated, error: updateError } = await admin
      .from('files')
      .update({ status: 'deletion_pending', deleted_at: now, deleted_by: user.id, deletion_reason: reason })
      .eq('id', file.id)
      .eq('status', 'ready')
      .select(FILE_COLUMNS)
      .maybeSingle();
    if (updateError) throw updateError;
    if (updated) {
      const { error: jobError } = await admin.from('file_deletion_jobs').insert({
        file_id: file.id,
        room_id: file.room_id,
        storage_key: file.storage_key,
        reason,
        status: 'pending',
      });
      if (jobError) throw jobError;
      const actorName = await getActorName(admin, user);
      await logActivity(admin, {
        roomId: file.room_id,
        actorId: user.id,
        actorName,
        type: 'file_deleted',
        detail: { fileId: file.id, name: file.name },
      });

      // Notify all room members (except deleter) that a file was deleted
      const { data: members } = await admin
        .from('room_members')
        .select('user_id')
        .eq('room_id', file.room_id)
        .neq('user_id', user.id);
      if (members && members.length > 0) {
        const recipientIds = members.map((m: { user_id: string }) => m.user_id).filter(Boolean);
        await notifyMembersChunked(recipientIds, (rid) =>
          admin.rpc('notify_insert', {
            p_recipient_id: rid,
            p_type: 'file_deleted',
            p_title: 'File deleted',
            p_description: `${actorName} deleted ${file.name}.`,
            p_room_id: file.room_id,
            p_user_id: user.id,
            p_related_id: file.id,
          })
        );
      }
    }
  }

  // Best-effort inline cleanup: if R2 is briefly unavailable the durable job
  // stays pending and the maintenance worker retries it.
  await processPendingJobsForStorageKey(admin, file.storage_key).catch((processError) => {
    console.warn('[files] inline deletion deferred:', processError instanceof Error ? processError.message : processError);
  });

  const { data: after, error: afterError } = await admin.from('files').select('id, status').eq('id', fileId).maybeSingle();
  if (afterError) throw afterError;
  const status = (after as { status?: string } | null)?.status;
  return { id: fileId, status: status === 'deleted' ? 'deleted' : 'deletion_pending' };
}

export interface MaintenanceSummary {
  expiredFiles: number;
  abandonedUploads: number;
  requeuedJobs: number;
  reconciledFiles: number;
  expiredGuestSessions: number;
  /** Guests whose Auth identity was banned/deleted by this pass (H1). */
  expiredGuestIdentities: number;
  /** Guests whose identity cleanup failed and will be retried next pass. */
  guestIdentityFailures: number;
  /** True when another isolate/invocation already holds the maintenance lock. */
  maintenanceLockSkipped: boolean;
  jobs: { done: number; pending: number; failed: number; skipped: number };
  finishedAt: string;
}

/**
 * Revoke expired/revoked guest Auth identities (H1, migration #19).
 * Idempotent and retry-safe: each guest is processed independently; a
 * failure leaves `identity_revoked_at` null so the next pass retries it.
 * Safety rules:
 *  - Only users whose metadata still says guest=true are ever touched.
 *  - Guests who own rooms are banned (sign-in/refresh blocked) but NOT
 *    deleted, so their rooms (and other members' access) are preserved;
 *    RLS guest-validity gating blocks the guest themselves regardless.
 *  - Guests owning no rooms are deleted; the profile/membership cascade
 *    removes their rows. If deletion fails we fall back to a ban.
 *  - Already-deleted users are simply marked done.
 */
async function revokeExpiredGuestIdentities(
  admin: SupabaseClient,
  summary: MaintenanceSummary,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const { data, error } = await admin
    .from('guest_sessions')
    .select('id, guest_id')
    .is('identity_revoked_at', null)
    .or(`revoked.eq.true,expires_at.lte.${nowIso}`)
    .limit(500);
  if (error) throw error;
  for (const row of (data ?? []) as Array<{ id: string; guest_id: string }>) {
    const markDone = async () => {
      const { error: markError } = await admin
        .from('guest_sessions')
        .update({ identity_revoked_at: new Date().toISOString() })
        .eq('id', row.id);
      if (markError) throw markError;
      summary.expiredGuestIdentities += 1;
    };
    try {
      // Malformed (non-UUID) guest ids can never exist in Supabase Auth —
      // no API call needed; treat as identity-gone so the row can purge.
      if (!UUID_RE.test(row.guest_id)) {
        await markDone();
        continue;
      }
      const { data: userData, error: userError } = await admin.auth.admin.getUserById(row.guest_id);
      if (userError || !userData?.user) {
        // 404 = already gone; 400 = invalid id rejected by Auth. Both are
        // confirmed identity-gone. Anything else (429/5xx/network/timeout)
        // is transient: leave unmarked and retry on the next pass.
        const status = (userError as { status?: number } | null)?.status;
        if (status === 404 || status === 400) {
          await markDone();
        } else {
          console.error('[maintenance] guest identity lookup failed', { guestId: row.guest_id, error: userError?.message });
          summary.guestIdentityFailures += 1;
        }
        continue;
      }
      const meta = userData.user.user_metadata as { guest?: unknown } | undefined;
      if (meta?.guest !== true) {
        // Never touch a registered user, even if a stale guest row points at them.
        console.error('[maintenance] guest_sessions row points at non-guest user; skipping identity changes', { guestId: row.guest_id });
        await markDone();
        continue;
      }
      const { data: ownedRoom, error: ownedError } = await admin
        .from('rooms')
        .select('id')
        .eq('owner_id', row.guest_id)
        .limit(1)
        .maybeSingle();
      if (ownedError) throw ownedError;
      if (ownedRoom) {
        const { error: banError } = await admin.auth.admin.updateUserById(row.guest_id, {
          ban_duration: '876000h',
        });
        if (banError) throw banError;
      } else {
        const { error: deleteError } = await admin.auth.admin.deleteUser(row.guest_id);
        if (deleteError) {
          // Fall back to a ban so the identity cannot sign in or refresh.
          const { error: banError } = await admin.auth.admin.updateUserById(row.guest_id, {
            ban_duration: '876000h',
          });
          if (banError) throw banError;
        }
      }
      await markDone();
    } catch (guestError) {
      console.error('[maintenance] guest identity cleanup failed; will retry next pass', {
        guestId: row.guest_id,
        error: guestError instanceof Error ? guestError.message : String(guestError),
      });
      summary.guestIdentityFailures += 1;
    }
  }
}

/**
 * Durable maintenance pass:
 *   1. expire ready files past `expires_at` (→ deletion jobs)
 *   2. clean up abandoned upload sessions / uploading rows
 *   3. reconcile `deletion_pending` rows that somehow have no active job
 *   4. release stale `processing` claims
 *   5. process due deletion jobs (abort multipart + delete object)
 */
export async function runMaintenance(admin: SupabaseClient): Promise<MaintenanceSummary> {
  // Distributed lock (L6, migration #19): claim the single maintenance_locks
  // row with a conditional UPDATE. A crashed holder's lock expires after
  // 15 minutes so maintenance can never wedge permanently. If the lock row
  // is unavailable (pre-migration database), log and proceed unguarded
  // rather than failing the whole pass — the work itself is idempotent.
  const holder = `worker:${Math.random().toString(36).slice(2)}:${Date.now()}`;
  const lockedUntil = new Date(Date.now() + 15 * 60_000).toISOString();
  let lockClaimed = false;
  try {
    const { data: claimed, error: lockError } = await admin
      .from('maintenance_locks')
      .update({ locked_until: lockedUntil, holder, updated_at: new Date().toISOString() })
      .eq('id', 1)
      .lte('locked_until', new Date().toISOString())
      .select('id');
    if (lockError) {
      console.warn('[maintenance] lock claim unavailable; proceeding without distributed lock:', lockError.message);
      lockClaimed = false;
    } else if (!claimed || claimed.length === 0) {
      return {
        expiredFiles: 0,
        abandonedUploads: 0,
        requeuedJobs: 0,
        reconciledFiles: 0,
        expiredGuestSessions: 0,
        expiredGuestIdentities: 0,
        guestIdentityFailures: 0,
        maintenanceLockSkipped: true,
        jobs: { done: 0, pending: 0, failed: 0, skipped: 0 },
        finishedAt: new Date().toISOString(),
      };
    } else {
      lockClaimed = true;
    }
  } catch (lockException) {
    console.warn('[maintenance] lock claim threw; proceeding without distributed lock:', lockException);
  }
  try {
    return await runMaintenancePass(admin);
  } finally {
    if (lockClaimed) {
      await admin
        .from('maintenance_locks')
        .update({ locked_until: new Date().toISOString(), holder: null, updated_at: new Date().toISOString() })
        .eq('id', 1)
        .eq('holder', holder)
        .then(() => undefined, () => undefined);
    }
  }
}

async function runMaintenancePass(admin: SupabaseClient): Promise<MaintenanceSummary> {
  const summary: MaintenanceSummary = {
    expiredFiles: 0,
    abandonedUploads: 0,
    requeuedJobs: 0,
    reconciledFiles: 0,
    expiredGuestSessions: 0,
    expiredGuestIdentities: 0,
    guestIdentityFailures: 0,
    maintenanceLockSkipped: false,
    jobs: { done: 0, pending: 0, failed: 0, skipped: 0 },
    finishedAt: '',
  };

  const { data: expired, error: expireError } = await admin.rpc('expire_files');
  if (expireError) throw expireError;
  summary.expiredFiles = Number(expired ?? 0);

  const { data: abandoned, error: abandonError } = await admin.rpc('abort_expired_upload_sessions', { p_max_age_hours: 24 });
  if (abandonError) throw abandonError;
  summary.abandonedUploads = Number(abandoned ?? 0);

  // Reconcile pending file deletions with no active job.
  const { data: pendingFiles, error: pendingError } = await admin
    .from('files')
    .select('id, room_id, storage_key, deletion_reason')
    .eq('status', 'deletion_pending')
    .order('updated_at', { ascending: true })
    .limit(200);
  if (pendingError) throw pendingError;
  const pendingRows = (pendingFiles ?? []) as Array<{ id: string; room_id: string; storage_key: string; deletion_reason: string | null }>;
  if (pendingRows.length > 0) {
    const { data: activeJobs, error: activeError } = await admin
      .from('file_deletion_jobs')
      .select('file_id')
      .in('file_id', pendingRows.map((row) => row.id))
      .in('status', ['pending', 'processing']);
    if (activeError) throw activeError;
    const covered = new Set(((activeJobs ?? []) as Array<{ file_id: string | null }>).map((row) => row.file_id));
    for (const row of pendingRows) {
      if (covered.has(row.id)) continue;
      const reason = row.deletion_reason && JOB_REASONS.has(row.deletion_reason) ? row.deletion_reason : 'row_deleted';
      const { error: insertError } = await admin.from('file_deletion_jobs').insert({
        file_id: row.id,
        room_id: row.room_id,
        storage_key: row.storage_key,
        reason,
        status: 'pending',
      });
      if (insertError) throw insertError;
      summary.reconciledFiles += 1;
    }
  }

  // Release stale processing claims (a crashed worker never blocks a job).
  const staleBefore = new Date(Date.now() - 10 * 60_000).toISOString();
  const { data: stale, error: staleError } = await admin
    .from('file_deletion_jobs')
    .update({ status: 'pending', locked_at: null, run_after: new Date().toISOString() })
    .eq('status', 'processing')
    .lt('locked_at', staleBefore)
    .select('id');
  if (staleError) throw staleError;
  summary.requeuedJobs = (stale ?? []).length;

  const { data: dueJobs, error: dueError } = await admin
    .from('file_deletion_jobs')
    .select('id')
    .eq('status', 'pending')
    .lte('run_after', new Date().toISOString())
    .order('id', { ascending: true })
    .limit(100);
  if (dueError) throw dueError;
  for (const row of (dueJobs ?? []) as Array<{ id: number | string }>) {
    const status = await processDeletionJob(admin, row.id);
    summary.jobs[status] += 1;
  }

  // H1: revoke expired/revoked guest Auth identities first (idempotent;
  // failures are counted and retried next pass, never blocking other work).
  await revokeExpiredGuestIdentities(admin, summary);

  // Purge expired/revoked guest session records older than 7 days (bounded
  // batch), but only once identity cleanup has completed for that row.
  // Active (unexpired, unrevoked) sessions are never touched: the
  // predicate requires expiry strictly older than the retention window.
  const guestCutoff = new Date(Date.now() - 7 * 24 * 3600_000).toISOString();
  const { data: staleGuests, error: guestSelectError } = await admin
    .from('guest_sessions')
    .select('id')
    .lt('expires_at', guestCutoff)
    .not('identity_revoked_at', 'is', null)
    .limit(500);
  if (guestSelectError) throw guestSelectError;
  const staleGuestIds = ((staleGuests ?? []) as Array<{ id: string }>).map((r) => r.id);
  if (staleGuestIds.length > 0) {
    const { error: guestDeleteError } = await admin.from('guest_sessions').delete().in('id', staleGuestIds);
    if (guestDeleteError) throw guestDeleteError;
    summary.expiredGuestSessions = staleGuestIds.length;
  }

  summary.finishedAt = new Date().toISOString();
  return summary;
}

/** Used when an owned room/account is deleted through the API. */
export async function drainDeletionJobs(admin: SupabaseClient, limit = 100): Promise<void> {
  const { data, error } = await admin
    .from('file_deletion_jobs')
    .select('id')
    .eq('status', 'pending')
    .lte('run_after', new Date().toISOString())
    .order('id', { ascending: true })
    .limit(limit);
  if (error) {
    console.warn('[files] could not list deletion jobs:', error.message);
    return;
  }
  for (const row of (data ?? []) as Array<{ id: number | string }>) {
    await processDeletionJob(admin, row.id);
  }
}
