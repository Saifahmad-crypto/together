// Server-only Cloudflare R2 / S3-compatible storage adapter.
//
// The bucket is always private. The browser only ever receives short-lived
// presigned URLs for one specific object (or one specific multipart part), and
// all credentials stay in server environment variables.

import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  UploadPartCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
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
  R2_ACCESS_KEY_ID,
  R2_ACCOUNT_ID,
  R2_BUCKET,
  R2_ENDPOINT,
  R2_FORCE_PATH_STYLE,
  R2_REGION,
  R2_SECRET_ACCESS_KEY,
} from 'astro:env/server';
import { ApiError } from './http';
import { contentDisposition, isSafeInlineMime } from '../files/shared';
import type { PresignedPartUrl, UploadPartInfo } from '../types';

const MIB = 1024 * 1024;
const MIN_PART_SIZE = 5 * MIB; // S3/R2 minimum for every part except the last.

function parseIntEnv(raw: string | undefined, fallback: number, min = 0): number {
  const parsed = Number(String(raw ?? '').trim());
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.floor(parsed);
}

export interface FileEngineConfig {
  maxFileSizeBytes: number;
  multipartThresholdBytes: number;
  partSizeBytes: number;
  accountQuotaBytes: number;
  roomQuotaBytes: number;
  uploadUrlTtlSeconds: number;
  downloadUrlTtlSeconds: number;
  previewUrlTtlSeconds: number;
  sessionTtlHours: number;
  defaultExpiryDays: number;
}

/** Client-safe slice of the configuration (no secrets). */
export function getFileConfig() {
  const partSizeBytes = Math.max(parseIntEnv(FILES_MULTIPART_PART_SIZE_BYTES, 8 * MIB, 1), MIN_PART_SIZE);
  const maxFileSizeBytes = Math.max(parseIntEnv(FILES_MAX_FILE_SIZE_BYTES, 100 * MIB, 1), 0);
  const multipartThresholdBytes = Math.min(
    parseIntEnv(FILES_MULTIPART_THRESHOLD_BYTES, 8 * MIB, 0),
    maxFileSizeBytes,
  );
  return {
    maxFileSizeBytes,
    multipartThresholdBytes,
    partSizeBytes,
    accountQuotaBytes: parseIntEnv(FILES_ACCOUNT_QUOTA_BYTES, 1024 * MIB, 1),
    roomQuotaBytes: parseIntEnv(FILES_ROOM_QUOTA_BYTES, 512 * MIB, 1),
    uploadUrlTtlSeconds: Math.min(parseIntEnv(FILES_UPLOAD_URL_TTL_SECONDS, 900, 30), 3600),
    downloadUrlTtlSeconds: Math.min(parseIntEnv(FILES_DOWNLOAD_URL_TTL_SECONDS, 120, 15), 900),
    previewUrlTtlSeconds: Math.min(parseIntEnv(FILES_PREVIEW_URL_TTL_SECONDS, 300, 15), 900),
    sessionTtlHours: Math.min(parseIntEnv(FILES_SESSION_TTL_HOURS, 24, 1), 168),
    defaultExpiryDays: Math.min(parseIntEnv(FILES_DEFAULT_EXPIRY_DAYS, 30, 0), 3650),
  } satisfies FileEngineConfig;
}

interface StorageSettings {
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  presignEndpoint?: string;
}

function readStorageSettings(): StorageSettings {
  const accountId = (R2_ACCOUNT_ID ?? '').trim();
  const configuredEndpoint = (R2_ENDPOINT ?? '').trim().replace(/\/+$/, '');
  const endpoint = configuredEndpoint || (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : '');
  const bucket = (R2_BUCKET ?? '').trim() || 'together-files';
  const accessKeyId = (R2_ACCESS_KEY_ID ?? '').trim();
  const secretAccessKey = (R2_SECRET_ACCESS_KEY ?? '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new ApiError(
      503,
      'STORAGE_UNAVAILABLE',
      'File storage is not configured on this server yet. Add the R2 credentials and try again.',
    );
  }
  return {
    bucket,
    endpoint,
    region: (R2_REGION ?? '').trim() || 'auto',
    accessKeyId,
    secretAccessKey,
    // Custom endpoints (including the local emulator) need path-style URLs.
    forcePathStyle: Boolean(configuredEndpoint) || String(R2_FORCE_PATH_STYLE).toLowerCase() === 'true',
  };
}

export function isStorageConfigured(): boolean {
  try {
    readStorageSettings();
    return true;
  } catch {
    return false;
  }
}

let cachedClient: { key: string; client: S3Client } | null = null;

function getClient(): { client: S3Client; bucket: string } {
  const settings = readStorageSettings();
  const cacheKey = JSON.stringify([settings.endpoint, settings.region, settings.accessKeyId, settings.forcePathStyle]);
  if (!cachedClient || cachedClient.key !== cacheKey) {
    cachedClient = {
      key: cacheKey,
      client: new S3Client({
        region: settings.region,
        endpoint: settings.endpoint,
        forcePathStyle: settings.forcePathStyle,
        credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        maxAttempts: 3,
      }),
    };
  }
  return { client: cachedClient.client, bucket: settings.bucket };
}

function isNotFound(error: unknown): boolean {
  const e = error as { name?: string; Code?: string; $metadata?: { httpStatusCode?: number } } | null;
  return (
    e?.name === 'NotFound' ||
    e?.name === 'NoSuchKey' ||
    e?.Code === 'NoSuchKey' ||
    e?.$metadata?.httpStatusCode === 404
  );
}

function storageError(action: string, error: unknown): ApiError {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[storage] ${action} failed:`, message);
  return new ApiError(502, 'STORAGE_ERROR', 'File storage didn’t respond as expected. Please try again in a moment.');
}

export function normalizeEtag(etag: string | undefined | null): string {
  return String(etag ?? '').trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

/** Short-lived presigned PUT for a single-request upload. */
export async function signSingleUploadUrl(storageKey: string, mimeType: string, expiresIn: number): Promise<string> {
  const { client, bucket } = getClient();
  try {
    return await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: storageKey, ContentType: mimeType }), {
      expiresIn,
    });
  } catch (error) {
    throw storageError('signSingleUploadUrl', error);
  }
}

export async function createMultipartUpload(storageKey: string, mimeType: string): Promise<string> {
  const { client, bucket } = getClient();
  try {
    const result = await client.send(
      new CreateMultipartUploadCommand({ Bucket: bucket, Key: storageKey, ContentType: mimeType }),
    );
    if (!result.UploadId) throw new Error('CreateMultipartUpload returned no UploadId');
    return result.UploadId;
  } catch (error) {
    throw storageError('createMultipartUpload', error);
  }
}

export async function signPartUploadUrls(
  storageKey: string,
  uploadId: string,
  partNumbers: number[],
  expiresIn: number,
): Promise<PresignedPartUrl[]> {
  const { client, bucket } = getClient();
  try {
    return await Promise.all(
      partNumbers.map(async (partNumber) => ({
        partNumber,
        url: await getSignedUrl(
          client,
          new UploadPartCommand({ Bucket: bucket, Key: storageKey, UploadId: uploadId, PartNumber: partNumber }),
          { expiresIn },
        ),
      })),
    );
  } catch (error) {
    throw storageError('signPartUploadUrls', error);
  }
}

export async function completeMultipartUpload(
  storageKey: string,
  uploadId: string,
  parts: Array<{ partNumber: number; etag: string }>,
): Promise<string> {
  const { client, bucket } = getClient();
  try {
    const result = await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: storageKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((part) => ({ PartNumber: part.partNumber, ETag: `"${normalizeEtag(part.etag)}"` })),
        },
      }),
    );
    return normalizeEtag(result.ETag);
  } catch (error) {
    throw storageError('completeMultipartUpload', error);
  }
}

export async function abortMultipartUpload(storageKey: string, uploadId: string): Promise<void> {
  const { client, bucket } = getClient();
  try {
    await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: storageKey, UploadId: uploadId }));
  } catch (error) {
    // Aborting an upload that is already gone/aborted is a success for cleanup.
    if (!isNotFound(error)) {
      const e = error as { name?: string };
      if (e?.name !== 'NoSuchUpload') throw storageError('abortMultipartUpload', error);
    }
  }
}

/** Idempotent object deletion (missing object counts as deleted). */
export async function deleteObject(storageKey: string): Promise<void> {
  const { client, bucket } = getClient();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: storageKey }));
  } catch (error) {
    if (!isNotFound(error)) throw storageError('deleteObject', error);
  }
}

export interface HeadObjectInfo {
  sizeBytes: number;
  mimeType: string;
  etag: string;
}

export async function headObject(storageKey: string): Promise<HeadObjectInfo | null> {
  const { client, bucket } = getClient();
  try {
    const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: storageKey }));
    return {
      sizeBytes: Number(result.ContentLength ?? 0),
      mimeType: String(result.ContentType ?? '').toLowerCase(),
      etag: normalizeEtag(result.ETag),
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw storageError('headObject', error);
  }
}

/** Server-side listing of uploaded parts — never trusts client-reported ETags. */
export async function listUploadedParts(storageKey: string, uploadId: string): Promise<UploadPartInfo[]> {
  const { client, bucket } = getClient();
  const parts: UploadPartInfo[] = [];
  let marker: string | undefined;
  try {
    for (let page = 0; page < 20; page += 1) {
      const result = await client.send(
        new ListPartsCommand({
          Bucket: bucket,
          Key: storageKey,
          UploadId: uploadId,
          PartNumberMarker: marker,
        }),
      );
      for (const part of result.Parts ?? []) {
        if (part.PartNumber && part.ETag) {
          parts.push({
            partNumber: part.PartNumber,
            etag: normalizeEtag(part.ETag),
            sizeBytes: Number(part.Size ?? 0),
          });
        }
      }
      if (!result.IsTruncated) break;
      marker = result.NextPartNumberMarker;
      if (!marker) break;
    }
  } catch (error) {
    const e = error as { name?: string };
    if (e?.name === 'NoSuchUpload' || isNotFound(error)) return [];
    throw storageError('listUploadedParts', error);
  }
  return parts.sort((a, b) => a.partNumber - b.partNumber);
}

/**
 * Presigned GET URL. `mode: 'inline'` is only ever requested for browser-safe
 * types (see previewKindFor); everything else is forced to an attachment with
 * an opaque content type.
 */
export async function signDownloadUrl(params: {
  storageKey: string;
  fileName: string;
  mimeType: string;
  mode: 'attachment' | 'inline';
  expiresIn: number;
}): Promise<string> {
  const { client, bucket } = getClient();
  const safeInline = params.mode === 'inline' && isSafeInlineMime(params.mimeType);
  const responseContentType = safeInline
    ? params.mimeType === 'text/plain'
      ? 'text/plain; charset=utf-8'
      : params.mimeType
    : isSafeInlineMime(params.mimeType)
      ? params.mimeType
      : 'application/octet-stream';
  try {
    return await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: params.storageKey,
        ResponseContentType: responseContentType,
        ResponseContentDisposition: contentDisposition(safeInline ? 'inline' : 'attachment', params.fileName),
      }),
      { expiresIn: params.expiresIn },
    );
  } catch (error) {
    throw storageError('signDownloadUrl', error);
  }
}

/** Opens a server-side byte stream for ZIP streaming. Returns null if missing. */
export async function getObjectStream(storageKey: string) {
  const { client, bucket } = getClient();
  try {
    const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: storageKey }));
    if (!result.Body) return null;
    return {
      body: result.Body,
      sizeBytes: Number(result.ContentLength ?? 0),
    };
  } catch (error) {
    if (isNotFound(error)) return null;
    throw storageError('getObjectStream', error);
  }
}
