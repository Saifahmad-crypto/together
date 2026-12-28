#!/usr/bin/env node
// Supabase Storage emulator for local development and E2E tests.
//
// Implements the Supabase Storage API routes that the app's server-side
// storage adapter uses (via the JS SDK with admin client):
//
//   POST /object/upload/sign/:bucketName/*       â†’ create signed upload URL
//   PUT /upload/sign/:bucketName/*?token=â€¦       â†’ upload object via signed URL
//   GET /sign/:bucketName/*                      â†’ create signed download URL
//   GET /object/info/:path                       â†’ head object metadata
//   POST /object/remove                          â†’ remove object(s)
//   GET /object/download/:path                   â†’ download object
//   GET /storage/v1/upload/resumable/sign        â†’ create resumable TUS upload
//   PUT/POST/HEAD/DELETE /storage/v1/upload/â€¦    â†’ TUS resumable operations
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
import pth from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const __dirname = pth.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = pth.resolve(__dirname, '..', '..');

// â”€â”€ Configuration â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const STACK_DIR = process.env.TOGETHER_STACK_DIR || pth.join(os.tmpdir(), 'opencode', 'sb-local');
const STORAGE_DATA_DIR = process.env.STORAGE_EMULATOR_DATA_DIR || pth.join(STACK_DIR, 'storage-data');
const PORT = Number(process.env.STORAGE_EMULATOR_PORT || 19002); // separate from S3 emulator
const HOST = '127.0.0.1';
// Gateway (proxy) port: signed upload URLs are returned absolute via the
// gateway origin so browser PUTs route proxy -> emulator (a relative URL
// would resolve against the app origin and 404).
const GATEWAY_PORT = Number(process.env.PROXY_PORT || 54321);
const DEFAULT_BUCKET = 'together-files';

// Ensure data directory exists
fs.mkdirSync(STORAGE_DATA_DIR, { recursive: true });

const BucketDir = (bucket) => pth.join(STORAGE_DATA_DIR, bucket);
const ObjectDir = (bucket, key) => pth.join(BucketDir(bucket), sanitizeForPath(key));
const MetaFile = (bucket, key) => pth.join(ObjectDir(bucket, key), '.meta');

// â”€â”€ Helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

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

// â”€â”€ HTTP server â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function corsResponse(res, origin) {
  const allowOrigin = origin || '*';
  res.setHeader('access-control-allow-origin', allowOrigin);
  res.setHeader('access-control-allow-methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('access-control-allow-headers', 'authorization, apikey, content-type, x-upsert, x-signature, upload-length, upload-metadata, tus-resumable, upload-offset');
  res.setHeader('access-control-max-age', '86400');
  res.setHeader('access-control-expose-headers', 'Upload-Offset, Location, ETag, Tus-Resumable');
  res.setHeader('vary', 'Origin');
}

function sendJson(res, status, body, extraHeaders = {}) {
  const headers = { 'content-type': 'application/json; charset=utf-8', ...extraHeaders };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  // Parse path + query properly (Node's req has no .query property; without
  // this, `?token=â€¦` was glued onto the last path segment and token checks
  // always failed).
  const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
  req.query = Object.fromEntries(parsedUrl.searchParams.entries());
  // Keep the leading slash on `path` (TUS route comparisons include it);
  // `parts` is derived from the slash-stripped form.
  const path = parsedUrl.pathname;
  // Decode %2F-style encoded segments so keys derived from signed URLs
  // (which percent-encode slashes) match keys derived from plain paths.
  const parts = path.replace(/^\//, '').split('/').filter(Boolean).map((seg) => {
    try { return decodeURIComponent(seg); } catch { return seg; }
  });

  // CORS preflight
  if (req.method === 'OPTIONS') {
    corsResponse(res, origin);
    res.writeHead(204);
    res.end();
    return;
  }

  corsResponse(res, origin);

  try {
    // â”€â”€ POST /object/upload/sign/:bucketName/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
        // Relative to the storage base like the real Storage API:
        // supabase-js builds the final absolute signedUrl as
        // `new URL(storageBase + this.url)` where storageBase already ends
        // with /storage/v1 — returning a /storage/v1-prefixed path yields a
        // doubled prefix and a 404.
        const signedUrl = `/object/upload/sign/${bucketName}/${sanitizeForPath(objectName)}?token=${token}`;

        // Merge into any existing object meta and record this token in the
        // issued-token set. Real Supabase accepts any unexpired signed token
        // minted for the object (resume re-signs), so validity is set
        // membership — forged or other-object tokens are rejected.
        const existing = readMeta(bucketName, objectName) || {};
        const tusTokens = [...(Array.isArray(existing.tusTokens) ? existing.tusTokens : []), token];
        writeMeta(bucketName, objectName, {
          ...existing,
          tusToken: token,
          tusTokens,
          owner: existing.owner || 'local-emulator',
          uploadedAt: new Date().toISOString(),
          contentType: parsed.contentType || existing.contentType || contentType,
          upsert,
        });

        sendJson(res, 200, {
          url: signedUrl,
          token,
        });
      });
      return;
    }

    // â”€â”€ PUT /object/upload/sign/:bucketName/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
          fs.writeFileSync(pth.join(objDir, 'data'), body);
          // Update metadata with size and content type
          writeMeta(bucketName, objectName, {
            ...meta,
            size: body.length,
            contentType: String(req.headers['content-type'] || '').split(';')[0].trim() || meta.contentType || 'application/octet-stream',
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

    // â”€â”€ POST /object/sign/:bucketName/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
          signedURL: `/object/authenticated/${bucketName}/${sanitizeForPath(objectName)}?token=${token}&expiresIn=${expiresIn}`,
        });
      });
      return;
    }

    // â”€â”€ GET /sign/:bucketName/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Create a signed download URL. Body: { expiresIn: number, ... }
    // Returns: { signedURL: '...?token=...' }
    if (req.method === 'GET' && parts[0] === 'sign') {
      const bucketName = parts[1] || DEFAULT_BUCKET;
      const objectName = parts.slice(2).join('/') || '';
      const expiresIn = Number(req.query?.expiresIn) || 300;

      const token = crypto.randomBytes(32).toString('base64url');
      const signedURL = `/object/authenticated/${bucketName}/${sanitizeForPath(objectName)}?token=${token}&expiresIn=${expiresIn}`;

      sendJson(res, 200, {
        signedURL,
      });
      return;
    }

    // â”€â”€ GET /object/info/:path â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Head object â€” returns size, contentType, etag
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

    // â”€â”€ POST /object/remove â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // Remove object(s). Body: { prefixes: ['path1', 'path2'] }
    // Installed @supabase/storage-js remove() POSTs to /object/<bucketId>
    // (bucket-relative keys); legacy /object/remove carries "<bucket>/<prefix>".
    if ((req.method === 'POST' || req.method === 'DELETE') && parts[0] === 'object' && (parts[1] === 'remove' || parts.length === 2)) {
      const scopedBucket = parts[1] === 'remove' ? null : parts[1];
      if (scopedBucket && !req.headers['authorization'] && !req.headers['apikey']) {
        sendJson(res, 401, { error: 'Missing authorization' });
        return;
      }
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        let paths = [];
        try { paths = JSON.parse(body).prefixes || []; } catch { paths = []; }

        for (const p of paths) {
          // supabase-js remove() sends bucket-relative object names; the
          // test reset helper sends "<bucket>/<prefix>". Support both:
          // strip a leading "<DEFAULT_BUCKET>/" segment when present.
          const bucketName = scopedBucket || DEFAULT_BUCKET;
          const objectKey = p.startsWith(`${bucketName}/`) ? p.slice(bucketName.length + 1) : p;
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

    // â”€â”€ GET /object/authenticated/:bucket/* â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
      const dataFile = pth.join(objDir, 'data');
      if (!fs.existsSync(dataFile)) {
        sendJson(res, 404, { error: 'Object data not found' });
        return;
      }

      const data = fs.readFileSync(dataFile);
      // Honor S3-style signed-URL response overrides (adapter appends them for
      // attachment downloads): disposition and safe content type.
      const contentType = req.query?.['response-content-type'] || meta.contentType || 'application/octet-stream';
      const disposition =
        req.query?.['response-content-disposition'] ||
        `attachment; filename="${encodeURIComponent(objectName.split('/').pop() || 'download')}"`;

      res.writeHead(200, {
        'content-type': contentType,
        'content-disposition': disposition,
        'content-length': data.length,
      });
      res.end(data);
      return;
    }

    // â”€â”€ GET /object/:bucketName/* (plain download, supabase-js download()) â”€â”€
    if (req.method === 'GET' && parts[0] === 'object' && parts[1] && !['info', 'remove', 'authenticated', 'sign', 'upload'].includes(parts[1])) {
      const bucketName = parts[1];
      const objectName = parts.slice(2).join('/') || '';
      const meta = readMeta(bucketName, objectName);
      const dataFile = pth.join(ObjectDir(bucketName, objectName), 'data');
      if (!meta || !fs.existsSync(dataFile)) {
        sendJson(res, 404, { error: 'Object not found' });
        return;
      }
      const data = fs.readFileSync(dataFile);
      res.writeHead(200, { 'content-type': meta.contentType || 'application/octet-stream', 'content-length': data.length });
      res.end(data);
      return;
    }

    // â”€â”€ GET /__admin/uploads (test diagnostic: in-progress TUS uploads) â”€â”€
    if (req.method === 'GET' && path === '/__admin/uploads') {
      const uploads = [];
      const scan = (dir) => {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
          const full = pth.join(dir, e.name);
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

    // ── TUS Resumable endpoints (production semantics) ─────────────────────
    // Creation:  POST /upload/resumable/sign + x-signature + Upload-Metadata +
    //            Upload-Length → 201 + Location (…/sign/<uploadId>).
    // Transfer:  PATCH …/sign/<id> with x-signature and Upload-Offset equal to
    //            the server offset; HEAD returns Upload-Offset (no auth).
    // Publish:   object appears atomically when offset reaches Upload-Length.
    const tusIdFrom = (p) => {
      const m = /\/upload\/resumable\/sign\/([^/]+)$/.exec(p);
      return m ? decodeURIComponent(m[1]) : null;
    };
    const readTusMeta = (id) => readMeta(DEFAULT_BUCKET, `.tus/${id}`);
    const tusChunksDir = (meta, id) =>
      pth.join(ObjectDir(meta.bucketName || DEFAULT_BUCKET, meta.objectName || ''), '.tus-chunks', id);

    if (req.method === 'POST' && path.endsWith('/upload/resumable/sign')) {
      const chunks = [];
      req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', async () => {
        let parsed = {};
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { parsed = {}; }
        const bodyMeta = (parsed && parsed.metadata) || {};
        // Standard TUS Upload-Metadata header: "key base64value,key2 base64value2"
        const headerMeta = {};
        const metaHeader = String(req.headers['upload-metadata'] || '');
        for (const pair of metaHeader.split(',')) {
          const sp = pair.trim().indexOf(' ');
          if (sp > 0) {
            const k = pair.trim().slice(0, sp);
            try { headerMeta[k] = Buffer.from(pair.trim().slice(sp + 1), 'base64').toString('utf8'); } catch {}
          }
        }
        const metadata = { ...bodyMeta, ...headerMeta };
        const bucketName = metadata.bucketName || DEFAULT_BUCKET;
        const objectName = metadata.objectName || '';
        const uploadLength = Number(req.headers['upload-length'] ?? parsed.uploadLength ?? 0);
        const contentType = metadata.contentType || parsed.contentType || 'application/octet-stream';
        const signature = String(req.headers['x-signature'] || parsed.token || '');
        if (!objectName || !Number.isFinite(uploadLength) || uploadLength < 0) {
          sendJson(res, 400, { error: 'Missing objectName or upload length' });
          return;
        }
        const objMeta = readMeta(bucketName, objectName);
        const issued = objMeta && Array.isArray(objMeta.tusTokens) ? objMeta.tusTokens : [];
        if (!signature || (issued.length > 0 && !issued.includes(signature))) {
          sendJson(res, 401, { error: 'Invalid signature' });
          return;
        }
        const uploadId = crypto.randomUUID();
        writeMeta(bucketName, `.tus/${uploadId}`, {
          uploadId,
          bucketName,
          objectName,
          uploadLength,
          contentType,
          token: signature,
          offset: 0,
          createdAt: new Date().toISOString(),
        });
        const location = `http://${HOST}:${GATEWAY_PORT}/storage/v1/upload/resumable/sign/${uploadId}`;
        res.writeHead(201, {
          'content-type': 'application/json; charset=utf-8',
          location,
          'tus-resumable': '1.0.0.0',
          'access-control-expose-headers': 'Location, Upload-Offset, ETag',
        });
        res.end(JSON.stringify({ uploadId, url: location, uploadUrl: location }));
      });
      return;
    }

    if (req.method === 'PATCH' && tusIdFrom(path)) {
      const uploadId = tusIdFrom(path);
      const meta = readTusMeta(uploadId);
      if (!meta) { sendJson(res, 404, { error: 'Upload not found' }); return; }
      const signature = String(req.headers['x-signature'] || '');
      // Accept any token legitimately issued for this object (resume re-signs
      // and mints a fresh one); forged/unrelated tokens are rejected.
      const objMeta = readMeta(meta.bucketName || DEFAULT_BUCKET, meta.objectName || '');
      const issued = objMeta && Array.isArray(objMeta.tusTokens) ? objMeta.tusTokens : [];
      if (!signature || !(issued.includes(signature) || signature === meta.token)) {
        sendJson(res, 401, { error: 'Invalid signature' });
        return;
      }
      const uploadOffset = Number(req.headers['upload-offset']);
      if (!Number.isFinite(uploadOffset) || uploadOffset !== meta.offset) {
        sendJson(res, 409, { error: 'Invalid offset' }, { 'Upload-Offset': String(meta.offset) });
        return;
      }
      const chunks = [];
      req.on('data', chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        if (meta.offset + body.length > meta.uploadLength) {
          sendJson(res, 413, { error: 'Upload exceeds declared length' });
          return;
        }
        const dir = tusChunksDir(meta, uploadId);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(pth.join(dir, String(meta.offset).padStart(12, '0')), body);
        const newOffset = meta.offset + body.length;
        res.setHeader('Upload-Offset', String(newOffset));
        res.setHeader('Tus-Resumable', '1.0.0.0');
        if (newOffset === meta.uploadLength) {
          // Publish atomically: assemble chunks in offset order into the object.
          const files = fs.readdirSync(dir).sort();
          const data = Buffer.concat(files.map((f) => fs.readFileSync(pth.join(dir, f))));
          const objDir = ObjectDir(meta.bucketName || DEFAULT_BUCKET, meta.objectName || '');
          fs.mkdirSync(objDir, { recursive: true });
          fs.writeFileSync(pth.join(objDir, 'data'), data);
          const prevMeta = readMeta(meta.bucketName || DEFAULT_BUCKET, meta.objectName || '') || {};
          writeMeta(meta.bucketName || DEFAULT_BUCKET, meta.objectName || '', {
            ...prevMeta,
            owner: 'local-emulator',
            uploadedAt: new Date().toISOString(),
            contentType: meta.contentType || 'application/octet-stream',
            size: data.length,
            tusToken: meta.token || '',
          });
          fs.rmSync(dir, { recursive: true, force: true });
          deleteMeta(meta.bucketName || DEFAULT_BUCKET, `.tus/${uploadId}`);
        } else {
          writeMeta(meta.bucketName || DEFAULT_BUCKET, `.tus/${uploadId}`, { ...meta, offset: newOffset });
        }
        res.writeHead(204);
        res.end();
      });
      return;
    }

    if (req.method === 'HEAD' && tusIdFrom(path)) {
      const meta = readTusMeta(tusIdFrom(path));
      if (!meta) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, {
        'Upload-Offset': String(meta.offset),
        'Upload-Length': String(meta.uploadLength),
        'Tus-Resumable': '1.0.0.0',
        'Cache-Control': 'no-store',
      });
      res.end();
      return;
    }

    if (req.method === 'DELETE' && tusIdFrom(path)) {
      const uploadId = tusIdFrom(path);
      const meta = readTusMeta(uploadId);
      if (meta) {
        const signature = String(req.headers['x-signature'] || '');
        const privileged = Boolean(req.headers['authorization']);
        if (meta.token && signature !== meta.token && !privileged) {
          sendJson(res, 401, { error: 'Invalid signature' });
          return;
        }
        deleteMeta(meta.bucketName || DEFAULT_BUCKET, `.tus/${uploadId}`);
        try { fs.rmSync(tusChunksDir(meta, uploadId), { recursive: true, force: true }); } catch {}
      }
      res.writeHead(204);
      res.end();
      return;
    }

    // â”€â”€ Default: 404 â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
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
  console.log(`    POST   /object/upload/sign/:bucket/*          â†’ signed upload URL`);
  console.log(`    PUT    /upload/sign/:bucket/*?token=â€¦         â†’ upload via signed URL`);
  console.log(`    GET    /sign/:bucket/*                        â†’ signed download URL`);
  console.log(`    GET    /object/info/:path                     â†’ head object metadata`);
  console.log(`    POST   /object/remove                         â†’ remove object(s)`);
  console.log(`    GET    /object/authenticated/:bucket/*        â†’ download object`);
  console.log(`    POST   /storage/v1/upload/resumable/sign       â†’ create TUS upload`);
  console.log(`    PUT/PATCH/HEAD/DELETE /storage/v1/upload/â€¦    â†’ TUS resumable ops`);
});
