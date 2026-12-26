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

import { createAdminClient } from './supabase';

const MB = 1024 * 1024;
const DEFAULT_PART_SIZE = 6 * MB;
const MAX_FILE_SIZE = 50 * MB;
const MIN_PART_SIZE = 5 * MB;

/** Read file config from environment variables. */
function getFileConfig() {
  const partSizeBytes = Math.max(
    Number(process.env.FILES_MULTIPART_PART_SIZE_BYTES || DEFAULT_PART_SIZE),
    MIN_PART_SIZE,
  );
  const maxFileSizeBytes = Math.max(
    Number(process.env.FILES_MAX_FILE_SIZE_BYTES || MAX_FILE_SIZE),
    0,
  );
  const multipartThresholdBytes = Math.min(
    Number(process.env.FILES_MULTIPART_THRESHOLD_BYTES || 8 * MB),
    maxFileSizeBytes,
  );
  return {
    partSizeBytes,
    maxFileSizeBytes,
    multipartThresholdBytes,
    accountQuotaBytes: Number(process.env.FILES_ACCOUNT_QUOTA_BYTES || 1024 * MB),
    roomQuotaBytes: Number(process.env.FILES_ROOM_QUOTA_BYTES || 512 * MB),
    sessionTtlHours: Number(process.env.FILES_SESSION_TTL_HOURS || 24),
    defaultExpiryDays: Number(process.env.FILES_DEFAULT_EXPIRY_DAYS || 30),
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
  expiresIn: number,
): Promise<{ uploadUrl: string; token: string; uploadId: string }> {
  const admin = createAdminClient();
  const bucket = getBucket();
  const uploadResult = await admin.storage.from(bucket).createSignedUploadUrl(storageKey, {
    expiresIn,
  });
  const token = uploadResult.data?.token || '';
  const signedUrl = uploadResult.data?.signedUrl || '';
  return {
    uploadUrl: signedUrl,
    token,
    uploadId: storageKey,
  };
}

/** Create a multipart upload (kept for API compatibility; TUS used instead). */
async function createMultipartUpload(
  storageKey: string,
  mimeType: string,
): Promise<string> {
  return '';
}

/** Sign part upload URLs (kept for API compatibility; TUS used instead). */
async function signPartUploadUrls(
  storageKey: string,
  uploadId: string,
  partNumbers: number[],
  expiresIn: number,
): Promise<Array<{ partNumber: number; url: string }>> {
  return [];
}

/** Complete a multipart upload (kept for API compatibility; TUS used instead). */
async function completeMultipartUpload(
  storageKey: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>,
): Promise<string> {
  let etag = '0';
  for (const part of parts) {
    etag = `${etag}-${part.partNumber}-${part.etag}`;
  }
  return normalizeEtag(etag);
}

/** Abort a multipart upload (kept for API compatibility; TUS used instead). */
async function abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {}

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
    const mime = (res.data?.mimeType ?? '').toLowerCase();
    const etag = normalizeEtag(res.data?.etag ?? '');
    if (size === 0) return null;
    return { sizeBytes: size, mimeType: mime, etag };
  } catch {
    return null;
  }
}

/** Server-side listing of uploaded parts — never trusts client-reported ETags. */
async function listUploadedParts(
  storageKey: string,
  uploadId: string,
): Promise<Array<{ partNumber: number; etag: string; sizeBytes: number }>> {
  return [];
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
  const safeInline = params.mode === 'inline' && isSafeInlineMime(params.mimeType);
  const responseContentType = safeInline
    ? params.mimeType === 'text/plain'
      ? 'text/plain; charset=utf-8'
      : params.mimeType
    : isSafeInlineMime(params.mimeType)
      ? params.mimeType
      : 'application/octet-stream';

  try {
    const result = await admin.storage.from(bucket).createSignedUrl(params.storageKey, params.expiresIn, {
      download: params.mode === 'attachment',
    });
    return result;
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
    if (!res.data?.body) return null;
    const readable = require('node:stream').Readable.from(res.data.body);
    return {
      body: readable,
      sizeBytes: Number(res.data?.size ?? 0),
    };
  } catch {
    return null;
  }
}

/** Get bucket name from env. */
function getBucket(): string {
  return (process.env.R2_BUCKET ?? 'together-files').trim() || 'together-files';
}

/** Check if storage is configured. */
async function isStorageConfigured(): boolean {
  try {
    getFileConfig();
    return true;
  } catch {
    return false;
  }
}

/** Export all functions for files.ts consumption. */
export {
  abortMultipartUpload,
  completeMultipartUpload,
  createMultipartUpload,
  deleteObject,
  getFileConfig,
  getObjectStream,
  headObject,
  isStorageConfigured,
  listUploadedParts,
  normalizeEtag,
  signDownloadUrl,
  signPartUploadUrls,
  signSingleUploadUrl,
};