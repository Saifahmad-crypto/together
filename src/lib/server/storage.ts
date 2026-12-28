// Server-only Supabase Storage adapter.
//
// The bucket is always private. The browser only ever receives short-lived
// presigned URLs for one specific object (or one specific TUS upload), and
// all credentials stay in server environment variables.
//
// References:
//   - Supabase Storage JS SDK: createSignedUploadUrl, uploadToSignedUrl,
//     info, remove, download, createSignedUrl
//   - Signed TUS: POST /storage/v1/upload/resumable/sign, upload with
//     tus-resumable / upload-offset / x-signature, signed TUS routes under /sign
//   - see: https://supabase.com/docs/reference/javascript/storage
//
// All functions that interact with Supabase Storage use createAdminClient()
// (service-role key) so browser code never sees credentials.

import {
  FILES_ACCOUNT_QUOTA_BYTES,
  FILES_DEFAULT_EXPIRY_DAYS,
  FILES_DOWNLOAD_URL_TTL_SECONDS,
  FILES_MAX_FILE_SIZE_BYTES,
  FILES_MULTIPART_PART_SIZE_BYTES,
  FILES_MULTIPART_THRESHOLD_BYTES,
  FILES_PREVIEW_URL_TTL_SECONDS,
  FILES_ROOM_QUOTA_BYTES,
  FILES_SESSION_TTL_HOURS,
  FILES_UPLOAD_URL_TTL_SECONDS,
  R2_BUCKET,
} from 'astro:env/server';
import { PUBLIC_SUPABASE_URL } from 'astro:env/client';
import { SUPABASE_SERVICE_ROLE_KEY } from 'astro:env/server';
import { createAdminClient } from './supabase';

const MB = 1024 * 1024;
const DEFAULT_PART_SIZE = 6 * MB;
const MAX_FILE_SIZE = 50 * MB;
const MIN_PART_SIZE = 5 * MB;

function clampInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** MIME types safe to serve inline from a private bucket via signed URL. */
function isSafeInlineMime(mimeType: string): boolean {
  const m = mimeType.toLowerCase();
  return (
    m === 'application/pdf' ||
    m === 'text/plain' ||
    m === 'image/png' ||
    m === 'image/jpeg' ||
    m === 'image/gif' ||
    m === 'image/webp' ||
    m === 'video/mp4' ||
    m === 'video/webm' ||
    m.startsWith('audio/')
  );
}

/** Read file config from the Astro server environment schema (astro:env/server). */
function getFileConfig() {
  const partSizeBytes = Math.max(
    Number(FILES_MULTIPART_PART_SIZE_BYTES || DEFAULT_PART_SIZE),
    MIN_PART_SIZE,
  );
  const maxFileSizeBytes = Math.max(
    Number(FILES_MAX_FILE_SIZE_BYTES || MAX_FILE_SIZE),
    0,
  );
  const multipartThresholdBytes = Math.min(
    Number(FILES_MULTIPART_THRESHOLD_BYTES || 8 * MB),
    maxFileSizeBytes,
  );
  return {
    partSizeBytes,
    maxFileSizeBytes,
    multipartThresholdBytes,
    accountQuotaBytes: Number(FILES_ACCOUNT_QUOTA_BYTES || 1024 * MB),
    roomQuotaBytes: Number(FILES_ROOM_QUOTA_BYTES || 512 * MB),
    sessionTtlHours: Number(FILES_SESSION_TTL_HOURS || 24),
    defaultExpiryDays: Number(FILES_DEFAULT_EXPIRY_DAYS || 30),
    uploadUrlTtlSeconds: clampInt(FILES_UPLOAD_URL_TTL_SECONDS, 900, 30, 3600),
    downloadUrlTtlSeconds: clampInt(FILES_DOWNLOAD_URL_TTL_SECONDS, 120, 15, 900),
    previewUrlTtlSeconds: clampInt(FILES_PREVIEW_URL_TTL_SECONDS, 300, 15, 900),
  };
}

/** True when the object exists in the bucket. */
async function objectExists(key: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const bucket = getBucket();
    const res = await admin.storage.from(bucket).info(key);
    return res.data?.size !== undefined;
  } catch {
    return false;
  }
}

/** Short-lived presigned PUT for a single-request upload. */
async function signSingleUploadUrl(
  storageKey: string,
  mimeType: string,
  _expiresIn: number,
): Promise<{ uploadUrl: string; token: string; uploadId: string }> {
  void mimeType;
  const admin = createAdminClient();
  const bucket = getBucket();
  // Current Supabase Storage SDK: signed upload URLs are token-based and take
  // no expiresIn option (only { upsert }); the constant is kept for call-site compat.
  const uploadResult = await admin.storage.from(bucket).createSignedUploadUrl(storageKey);
  const token = uploadResult.data?.token || '';
  const signedUrl = uploadResult.data?.signedUrl || '';
  return {
    uploadUrl: signedUrl,
    token,
    uploadId: storageKey,
  };
}

/** Base URL of the Supabase Storage API (project URL + /storage/v1). */
function getStorageBase(): string {
  const base = String(PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  return `${base}/storage/v1`;
}

function tusHeaders(token?: string): Record<string, string> {
  const key = String(SUPABASE_SERVICE_ROLE_KEY || '');
  return {
    apikey: key,
    authorization: `Bearer ${key}`,
    'tus-resumable': '1.0.0.0',
    ...(token ? { 'x-signature': token } : {}),
  };
}

function encodeTusMetadata(metadata: Record<string, string>): string {
  return Object.entries(metadata)
    .map(([key, value]) => `${key} ${Buffer.from(value, 'utf8').toString('base64')}`)
    .join(',');
}

/**
 * Create a TUS resumable upload session for one object (Supabase protocol):
 * mint a signed-upload token, then POST to /upload/resumable/sign with the
 * token in x-signature. Returns the upload URL (Location) to PATCH chunks to;
 * the last path segment is the upload id stored on the session.
 */
async function createTusUpload(
  storageKey: string,
  mimeType: string,
  sizeBytes: number,
): Promise<{ uploadId: string; uploadUrl: string; token: string }> {
  const { token } = await signSingleUploadUrl(storageKey, mimeType, 0);
  const url = `${getStorageBase()}/upload/resumable/sign`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      ...tusHeaders(token),
      'upload-length': String(sizeBytes),
      'upload-metadata': encodeTusMetadata({
        bucketName: getBucket(),
        objectName: storageKey,
        contentType: mimeType,
      }),
    },
  });
  const location = res.headers.get('location') || '';
  let body: { uploadId?: string; id?: string; uploadUrl?: string; url?: string } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    /* TUS creation replies may be empty; Location header is authoritative. */
  }
  const uploadUrl = location || body.uploadUrl || body.url || '';
  if (!res.ok || !uploadUrl) {
    throw new Error(`STORAGE_ERROR: TUS session creation failed (${res.status}).`);
  }
  const uploadId = body.uploadId || body.id || uploadUrl.split('/').filter(Boolean).pop() || '';
  if (!uploadId) throw new Error('STORAGE_ERROR: TUS session creation returned no upload id.');
  return { uploadId, uploadUrl, token };
}

/** Rebuild the TUS upload URL for a stored upload id (last Location segment). */
function getTusUploadUrl(uploadId: string): string {
  return `${getStorageBase()}/upload/resumable/sign/${uploadId}`;
}

/**
 * Current uploaded byte offset for a TUS session (HEAD + Upload-Offset).
 * HEAD needs no authorization in the Supabase TUS protocol. Returns null when
 * the session is gone (completed-and-published or aborted/expired).
 */
async function getTusOffset(uploadId: string): Promise<number | null> {
  try {
    const res = await fetch(getTusUploadUrl(uploadId), { method: 'HEAD', headers: tusHeaders() });
    if (!res.ok) return null;
    const header = res.headers.get('upload-offset');
    if (header !== null) {
      const n = Number(header);
      return Number.isFinite(n) ? n : null;
    }
    return 0;
  } catch {
    return null;
  }
}

/** Abort a TUS upload (DELETE). Server-side only; fresh signature is minted. */
async function abortTusUpload(storageKey: string, uploadId: string): Promise<void> {
  try {
    const { token } = await signSingleUploadUrl(storageKey, 'application/octet-stream', 0);
    await fetch(getTusUploadUrl(uploadId), { method: 'DELETE', headers: tusHeaders(token) });
  } catch {
    // Best-effort: expired sessions are reaped by storage itself.
  }
}

/** Idempotent object deletion (missing object counts as deleted). */
async function deleteObject(storageKey: string): Promise<void> {
  try {
    const admin = createAdminClient();
    const bucket = getBucket();
    await admin.storage.from(bucket).remove([storageKey]);
  } catch {
    // Missing object counts as deleted — idempotent.
  }
}

/** Normalize ETag to remove W/ prefix and quotes. */
function normalizeEtag(etag: string | undefined | null): string {
  return String(etag ?? '').trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

/** Head object — return size, mime type, and etag. */
async function headObject(storageKey: string): Promise<{ sizeBytes: number; mimeType: string; etag: string } | null> {
  try {
    const admin = createAdminClient();
    const bucket = getBucket();
    const res = await admin.storage.from(bucket).info(storageKey);
    const size = Number(res.data?.size ?? 0);
    const mime = (res.data?.contentType ?? res.data?.metadata?.mimetype ?? '').toLowerCase();
    const etag = normalizeEtag(res.data?.etag ?? '');
    if (size === 0) return null;
    return { sizeBytes: size, mimeType: mime, etag };
  } catch {
    return null;
  }
}

/** Presigned GET URL for downloading. */
async function signDownloadUrl(params: {
  storageKey: string;
  fileName: string;
  mimeType: string;
  mode: 'attachment' | 'inline';
  expiresIn: number,
}): Promise<string> {
  const admin = createAdminClient();
  const bucket = getBucket();
  // Unsafe types (HTML/SVG/scripts) are never served inline, even with a
  // signed URL: they fall back to attachment disposition.
  const inline = params.mode === 'inline' && isSafeInlineMime(params.mimeType);

  try {
    // Attachment downloads carry the file name (storage-js `download` option)
    // plus explicit response overrides: disposition always, and a safe
    // content type for unsafe types so HTML/SVG can never render as a page.
    const safeName = params.fileName.replace(/["\r\n]/g, '');
    const result = await admin.storage.from(bucket).createSignedUrl(params.storageKey, params.expiresIn, {
      download: inline ? false : safeName,
    });
    if (result.error || !result.data?.signedUrl) {
      throw new Error('STORAGE_ERROR: File storage did not respond as expected.');
    }
    let url = result.data.signedUrl;
    if (!inline) {
      const sep = url.includes('?') ? '&' : '?';
      url += `${sep}response-content-disposition=${encodeURIComponent(`attachment; filename="${safeName}"`)}`;
      if (!isSafeInlineMime(params.mimeType)) {
        url += '&response-content-type=application%2Foctet-stream';
      }
    }
    return url;
  } catch {
    throw new Error('STORAGE_ERROR: File storage did not respond as expected.');
  }
}

/** Get a server-side byte stream for ZIP streaming. Returns null if missing. */
async function getObjectStream(storageKey: string): Promise<{ body: import('node:stream').Readable; sizeBytes: number } | null> {
  try {
    const admin = createAdminClient();
    const bucket = getBucket();
    const res = await admin.storage.from(bucket).download(storageKey);
    if (!res.data) return null;
    const { Readable } = await import('node:stream');
    // Stream the Blob instead of buffering it whole in memory: ZIP downloads
    // must not hold a full file (up to the 100 MB cap) in Worker RAM.
    const body =
      typeof res.data.stream === 'function'
        ? Readable.fromWeb(res.data.stream() as unknown as Parameters<typeof Readable.fromWeb>[0])
        : Readable.from(Buffer.from(await res.data.arrayBuffer()));
    return {
      body,
      sizeBytes: res.data.size,
    };
  } catch {
    return null;
  }
}

/** Get bucket name from env. */
function getBucket(): string {
  return (R2_BUCKET ?? 'together-files').trim() || 'together-files';
}

/** Check if storage is configured. */
function isStorageConfigured(): boolean {
  try {
    getFileConfig();
    return true;
  } catch {
    return false;
  }
}

/** Export all functions for files.ts consumption. */
export {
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
};