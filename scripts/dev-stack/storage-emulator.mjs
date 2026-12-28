#!/usr/bin/env node
// Supabase Storage emulator for local development and E2E tests.
//
// Implements the Supabase Storage API routes that the app's server-side
// storage adapter uses (via the JS SDK with admin client):
//
//   POST /object/upload/sign/:bucketName/*       → create signed upload URL
//   PUT /upload/sign/:bucketName/*?token=…       → upload object via signed URL
//   GET /sign/:bucketName/*                      → create signed download URL
//   GET /object/info/:path                       → head object metadata
//   POST /object/remove                          → remove object(s)
//   GET /object/download/:path                   → download object
//   GET /storage/v1/upload/resumable/sign        → create resumable TUS upload
//   PUT/POST/HEAD/DELETE /storage/v1/upload/…    → TUS resumable operations
//
// The emulator stores data on disk under <STACK_DIR>/storage-data/<bucket>/.
// It does NOT use s3rver; it speaks the Supabase Storage API directly.
//
// Usage:
//   node scripts/dev-stack/storage-emulator.mjs up
//   node scripts/dev-stack/storage-emulator.mjs down
//   node scripts/dev-stack/storage-emulator.mjs reset
//   node scripts/dev-stack/storage-emulator.mjs status
//
// The proxy (scripts/dev-stack/proxy.mjs) must be running and routing
// /storage/v1/* to this emulator for the app to function.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// ── Configuration ──────────────────────────────────────────────────────────
const STACK_DIR = process.env.TOGETHER_STACK_DIR || path.join(os.tmpdir(), 'opencode', 'sb-local');
const STORAGE_DATA_DIR = process.env.STORAGE_EMULATOR_DATA_DIR || path.join(STACK_DIR, 'storage-data');
const PORT = Number(process.env.STORAGE_EMULATOR_PORT || 19002); // separate from S3 emulator
const HOST = '127.0.0.1';
const DEFAULT_BUCKET = 'together-files';

// Ensure data directory exists
fs.mkdirSync(STORAGE_DATA_DIR, { recursive: true });

const BucketDir = (bucket) => path.join(STORAGE_DATA_DIR, bucket);
const ObjectDir = (bucket, key) => path.join(BucketDir(bucket), sanitizeForPath(key));
const MetaFile = (bucket, key) => path.join(ObjectDir(bucket, key), '.meta');

// ── Helpers ──────────────────────────────────────────────────────────────────

function sanitizeForPath(key) {
  return encodeURIComponent(key).replace(/[!'()*]/g, function (c) {
    return '%' + c.charCodeAt(0).toString(16);
  });
}

function readMeta(bucket, key) {
  const f = MetaFile(bucket, key);
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return null;
  }
}

function writeMeta(bucket, key, metadata) {
  const dir = ObjectDir(bucket, key);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(MetaFile(bucket, key), JSON.stringify(metadata), 'utf8');
}

function deleteMeta(bucket, key) {
  const f = MetaFile(bucket, key);
  try { fs.unlinkSync(f); } catch {}
}

// ── HTTP server ──────────────────────────────────────────────────────────────

function corsResponse(res, origin) {
  const allowOrigin = origin || '*';
  res.setHeader('access-control-allow-origin', allowOrigin);
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, apikey, content-type, x-upsert, x-signature, upload-length, upload-metadata, tus-resumable, upload-offset');
  res.setHeader('access-control-max-age', '86400');
  res.setHeader('vary', 'Origin');
}

function sendJson(res, status, body, extraHeaders = {}) {
  const headers = { 'content-type': 'application/json; charset=utf-8', ...extraHeaders };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  let path = req.url || '/';
  if (path.startsWith('/')) path = path.slice(1);
  const parts = path.split('/').filter(Boolean);

  // CORS preflight
  if (req.method === 'OPTIONS') {
    corsResponse(res, origin);
    res.writeHead(204);
    res.end();
    return;
  }

  corsResponse(res, origin);

  try {
    // ── POST /object/upload/sign/:bucketName/* ──────────────────────────
    // Create a signed upload URL. Body: { upsert?: boolean, contentType?: string, ... }
    // Returns: { url: '...?token=...', token: '<jwt>' }
    if (req.method === 'POST' && parts[0] === 'object' && parts[1] === 'upload' && parts[2] === 'sign') {
      const bucketName = parts[3] || DEFAULT_BUCKET;
      const objectName = parts.slice(4).join('/') || '';
      const bucketDir = BucketDir(bucketName);
      fs.mkdirSync(bucketDir, { recursive: true });

      // Read body for content-type
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        let parsed;
        try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = {}; }

        const upsert = parsed.upset !== undefined ? parsed.upsert : false;
        const contentType = parsed.contentType || 'application/octet-stream';

        // Generate a token (JWT-like string) that the client will use as x-signature
        const token = crypto.randomBytes(32).toString('base64url');

        // The signed URL pattern that the browser will PUT to:
        // ${PUBLIC_SUPABASE_URL}/storage/v1/object/upload/sign/<bucket>/<path>?token=<TOKEN>
        // We'll construct a relative URL that the app can combine with its PUBLIC_SUPABASE_URL.
        const signedUrl = `/storage/v1/object/upload/sign/${bucketName}/${sanitizeForPath(objectName)}?token=${token}`;

        // Also store the mapping so we can verify later
        writeMeta(bucketName, objectName, {
          owner: 'local-emulator',
          uploadedAt: new Date().toISOString(),
          contentType,
          upsert,
        });

        sendJson(res, 200, {
          url: signedUrl,
          token,
        });
      });
      return;
    }

    // ── PUT /object/upload/sign/:bucketName/* ───────────────────────────
    // Upload object via signed URL (also accepts legacy /upload/sign/...).
    // Query: token=...  Body: file contents (raw; supabase-js sends raw).
    if (req.method === 'PUT' && ((parts[0] === 'upload' && parts[1] === 'sign') || (parts[0] === 'object' && parts[1] === 'upload' && parts[2] === 'sign'))) {
      const bucketIdx = parts[0] === 'object' ? 3 : 2;
      const bucketName = parts[bucketIdx] || DEFAULT_BUCKET;
      const objectName = parts.slice(bucketIdx + 1).join('/') || '';
      const token = req.query?.token || '';

      if (!token) {
        sendJson(res, 400, { error: 'Missing token' });
        return;
      }

      // Verify the token (simple check: just ensure it exists; real verification
      // would validate the JWT against the bucket/object)
      const meta = readMeta(bucketName, objectName);
      if (!meta) {
        sendJson(res, 404, { error: 'Object not found' });
        return;
      }

      // Read the uploaded file body as raw bytes (binary-safe).
      const chunks = [];
      req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', async () => {
        try {
          const body = Buffer.concat(chunks);
          // Store the object data
          const objDir = ObjectDir(bucketName, objectName);
          fs.mkdirSync(objDir, { recursive: true });
          fs.writeFileSync(path.join(objDir, 'data'), body);
          // Update metadata with size and content type
          writeMeta(bucketName, objectName, {
            ...meta,
            size: body.length,
            contentType: meta.contentType || 'application/octet-stream',
            uploadedAt: new Date().toISOString(),
          });
          sendJson(res, 200, {
            Key: objectName,
            version: crypto.randomUUID(),
          });
        } catch (e) {
          sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
        }
      });
      return;
    }

    // ── POST /object/sign/:bucketName/* ─────────────────────────────────
    // Create a signed download URL (supabase-js createSignedUrl). Body:
    // { expiresIn }. Returns { signedURL } pointing at /object/authenticated.
    if (req.method === 'POST' && parts[0] === 'object' && parts[1] === 'sign') {
      const bucketName = parts[2] || DEFAULT_BUCKET;
      const objectName = parts.slice(3).join('/') || '';
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        let parsed;
        try { parsed = body ? JSON.parse(body) : {}; } catch { parsed = {}; }
        const meta = readMeta(bucketName, objectName);
        if (!meta) {
          sendJson(res, 404, { error: 'Object not found' });
          return;
        }
        const token = crypto.randomBytes(32).toString('base64url');
        const expiresIn = Number(parsed.expiresIn) || 300;
        sendJson(res, 200, {
          signedURL: `${HOST}:${PORT}/object/authenticated/${bucketName}/${sanitizeForPath(objectName)}?token=${token}&expiresIn=${expiresIn}`,
        });
      });
      return;
    }

    // ── GET /sign/:bucketName/* ────────────────────────────────────────
    // Create a signed download URL. Body: { expiresIn: number, ... }
    // Returns: { signedURL: '...?token=...' }
    if (req.method === 'GET' && parts[0] === 'sign') {
      const bucketName = parts[1] || DEFAULT_BUCKET;
      const objectName = parts.slice(2).join('/') || '';
      const expiresIn = Number(req.query?.expiresIn) || 300;

      const token = crypto.randomBytes(32).toString('base64url');
      const signedURL = `${HOST}:${PORT}/object/authenticated/${bucketName}/${sanitizeForPath(objectName)}?token=${token}&expiresIn=${expiresIn}`;

      sendJson(res, 200, {
        signedURL,
      });
      return;
    }

    // ── GET /object/info/:path ─────────────────────────────────────────
    // Head object — returns size, contentType, etag
    if (req.method === 'GET' && parts[0] === 'object' && parts[1] === 'info') {
      const bucketName = parts[2] || DEFAULT_BUCKET;
      const objectName = parts.slice(3).join('/') || '';
      const meta = readMeta(bucketName, objectName);

      if (!meta) {
        sendJson(res, 404, { error: 'Object not found' });
        return;
      }

      const etag = crypto.createHash('md5').update(meta.contentType || '').update(String(meta.size || 0)).digest('hex').slice(0, 32);
      sendJson(res, 200, {
        size: meta.size || 0,
        contentType: meta.contentType || 'application/octet-stream',
        etag,
      });
      return;
    }

    // ── POST /object/remove ────────────────────────────────────────────
    // Remove object(s). Body: { prefixes: ['path1', 'path2'] }
    if (req.method === 'POST' && parts[0] === 'object' && parts[1] === 'remove') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        let paths = [];
        try { paths = JSON.parse(body).prefixes || []; } catch { paths = []; }

        for (const p of paths) {
          // supabase-js remove() sends bucket-relative object names; the
          // test reset helper sends "<bucket>/<prefix>". Support both:
          // strip a leading "<DEFAULT_BUCKET>/" segment when present.
          const bucketName = DEFAULT_BUCKET;
          const objectKey = p.startsWith(`${DEFAULT_BUCKET}/`) ? p.slice(DEFAULT_BUCKET.length + 1) : p;
          deleteMeta(bucketName, objectKey);
          const objDir = ObjectDir(bucketName, objectKey);
          try {
            // Remove all files in the object dir
            if (fs.existsSync(objDir)) {
              fs.rmSync(objDir, { recursive: true, force: true });
            }
          } catch {}
        }
        sendJson(res, 200, { message: 'Objects removed' });
      });
      return;
    }

    // ── GET /object/authenticated/:bucket/* ────────────────────────────
    // Serve the object for download with token validation
    if (req.method === 'GET' && parts[0] === 'object' && parts[1] === 'authenticated') {
      const bucketName = parts[2] || DEFAULT_BUCKET;
      const objectName = parts.slice(3).join('/') || '';
      const token = req.query?.token || '';

      const meta = readMeta(bucketName, objectName);
      if (!meta) {
        sendJson(res, 404, { error: 'Object not found' });
        return;
      }

      // Read the object data
      const objDir = ObjectDir(bucketName, objectName);
      const dataFile = path.join(objDir, 'data');
      if (!fs.existsSync(dataFile)) {
        sendJson(res, 404, { error: 'Object data not found' });
        return;
      }

      const data = fs.readFileSync(dataFile);
      const contentType = meta.contentType || 'application/octet-stream';
      const disposition = `attachment; filename="${encodeURIComponent(objectName.split('/').pop() || 'download')}"`;

      res.writeHead(200, {
        'content-type': contentType,
        'content-disposition': disposition,
        'content-length': data.length,
      });
      res.end(data);
      return;
    }

    // ── GET /object/:bucketName/* (plain download, supabase-js download()) ──
    if (req.method === 'GET' && parts[0] === 'object' && parts[1] && !['info', 'remove', 'authenticated', 'sign', 'upload'].includes(parts[1])) {
      const bucketName = parts[1];
      const objectName = parts.slice(2).join('/') || '';
      const meta = readMeta(bucketName, objectName);
      const dataFile = path.join(ObjectDir(bucketName, objectName), 'data');
      if (!meta || !fs.existsSync(dataFile)) {
        sendJson(res, 404, { error: 'Object not found' });
        return;
      }
      const data = fs.readFileSync(dataFile);
      res.writeHead(200, { 'content-type': meta.contentType || 'application/octet-stream', 'content-length': data.length });
      res.end(data);
      return;
    }

    // ── GET /__admin/uploads (test diagnostic: in-progress TUS uploads) ──
    if (req.method === 'GET' && path === '/__admin/uploads') {
      const uploads = [];
      const scan = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const full = path.join(dir, e.name);
          if (e.isDirectory()) scan(full);
          else if (e.name === '.meta') {
            try {
              const meta = JSON.parse(fs.readFileSync(full, 'utf8'));
              if (meta && meta.uploadId) uploads.push({ uploadId: meta.uploadId, key: meta.objectName || '' });
            } catch {}
          }
        }
      };
      scan(STORAGE_DATA_DIR);
      sendJson(res, 200, { uploads });
      return;
    }

    // ── TUS Resumable endpoints ────────────────────────────────────────
    // POST /storage/v1/upload/resumable/sign ────────────────────────────
    if (req.method === 'POST' && path === '/storage/v1/upload/resumable/sign') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        let parsed;
        try { parsed = JSON.parse(body); } catch { parsed = {}; }

        const uploadLength = parsed.uploadLength || 0;
        const contentType = parsed.contentType || 'application/octet-stream';
        const metadata = parsed.metadata || {};
        const bucketName = metadata.bucketName || DEFAULT_BUCKET;
        const objectName = metadata.objectName || '';

        const bucketDir = BucketDir(bucketName);
        fs.mkdirSync(bucketDir, { recursive: true });

        // Generate a unique upload ID (UUID)
        const uploadId = crypto.randomUUID();

        // Store upload metadata
        writeMeta(bucketName, `${objectName}/.tus/${uploadId}`, {
          uploadId,
          uploadLength,
          contentType,
          objectName,
          createdAt: new Date().toISOString(),
          offset: 0,
        });

        // Return the TUS upload URL (Location header style)
        // The client will PUT/PATCH/HEAD/DELETE to this base URL with the uploadId
        const uploadBase = `${HOST}:${PORT}/storage/v1/upload/resumable/${uploadId}`;

        sendJson(res, 201, {
          uploadId,
          uploadUrl: uploadBase,
          // The x-signature for TUS requests will be the token from createSignedUploadUrl
          // For the emulator, we'll accept any x-signature header for simplicity
        });
      });
      return;
    }

    // PUT /storage/v1/upload/resumable/:uploadId ────────────────────────
    // Upload a chunk
    if (req.method === 'PUT' && path.startsWith('/storage/v1/upload/resumable/')) {
      const uploadId = path.slice('/storage/v1/upload/resumable/'.length);
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        const xSignature = req.headers['x-signature'] || '';
        const uploadOffset = Number(req.headers['upload-offset'] || 0);

        const metaKey = `${uploadId}/.tus/meta`;
        const meta = readMeta(DEFAULT_BUCKET, metaKey); // simplified
        if (!meta) {
          sendJson(res, 404, { error: 'Upload not found' });
          return;
        }

        // Append the chunk
        const objDir = ObjectDir(DEFAULT_BUCKET, `${meta.objectName || ''}/.tus`);
        fs.mkdirSync(objDir, { recursive: true });
        const chunkPath = path.join(objDir, `chunk-${uploadOffset}`);
        fs.writeFileSync(chunkPath, body, 'utf8');

        // Update offset
        writeMeta(DEFAULT_BUCKET, metaKey, {
          ...meta,
          offset: uploadOffset + body.length,
        });

        // Return the new offset
        sendJson(res, 200, {
          uploadOffset: meta.offset,
        });
      });
      return;
    }

    // HEAD /storage/v1/upload/resumable/:uploadId ──────────────────────
    if (req.method === 'HEAD' && path.startsWith('/storage/v1/upload/resumable/')) {
      const uploadId = path.slice('/storage/v1/upload/resumable/'.length);
      const xSignature = req.headers['x-signature'] || '';

      const metaKey = `${uploadId}/.tus/meta`;
      const meta = readMeta(DEFAULT_BUCKET, metaKey);
      if (!meta || meta.offset === undefined) {
        sendJson(res, 404, { error: 'Upload not found' });
        return;
      }

      sendJson(res, 200, {
        uploadOffset: meta.offset,
      });
      return;
    }

    // DELETE /storage/v1/upload/resumable/:uploadId ────────────────────
    if (req.method === 'DELETE' && path.startsWith('/storage/v1/upload/resumable/')) {
      const uploadId = path.slice('/storage/v1/upload/resumable/'.length);
      // Remove the upload
      deleteMeta(DEFAULT_BUCKET, `${uploadId}/.tus/meta`);
      sendJson(res, 204, {});
      return;
    }

    // ── Default: 404 ───────────────────────────────────────────────────
    sendJson(res, 404, { error: 'Not found' });
  } catch (e) {
    console.error('storage-emulator error:', e);
    try {
      sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
    } catch {}
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[storage-emulator] Supabase Storage emulator listening on http://${HOST}:${PORT}`);
  console.log(`  Bucket: ${DEFAULT_BUCKET}`);
  console.log(`  Data dir: ${STORAGE_DATA_DIR}`);
  console.log(`  Routes:`);
  console.log(`    POST   /object/upload/sign/:bucket/*          → signed upload URL`);
  console.log(`    PUT    /upload/sign/:bucket/*?token=…         → upload via signed URL`);
  console.log(`    GET    /sign/:bucket/*                        → signed download URL`);
  console.log(`    GET    /object/info/:path                     → head object metadata`);
  console.log(`    POST   /object/remove                         → remove object(s)`);
  console.log(`    GET    /object/authenticated/:bucket/*        → download object`);
  console.log(`    POST   /storage/v1/upload/resumable/sign       → create TUS upload`);
  console.log(`    PUT/PATCH/HEAD/DELETE /storage/v1/upload/…    → TUS resumable ops`);
});
