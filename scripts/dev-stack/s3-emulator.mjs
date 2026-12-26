#!/usr/bin/env node
// ============================================================================
// LOCAL TEST HARNESS ONLY — NOT CLOUDFLARE R2.
//
// An S3-compatible endpoint backed by `s3rver` on disk. Cloudflare R2 speaks
// the same S3 API, so the app talks to this emulator with the real AWS SDK and
// real presigned URLs during automated tests.
//
// s3rver implements PutObject, GetObject, HeadObject, DeleteObject and
// multipart initiate/upload-part/complete. This wrapper adds the three
// operations s3rver 3.7 lacks but the app relies on in production:
//   * ListParts        (GET  /bucket/key?uploadId=…)
//   * AbortMultipartUpload (DELETE /bucket/key?uploadId=…)
//   * ListMultipartUploads (GET /bucket?uploads) — diagnostics only
// and configures bucket CORS so browsers can PUT directly to presigned URLs.
// ============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import S3rver from 's3rver';

const require = createRequire(import.meta.url);
const AWSAccount = require('s3rver/lib/models/account.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STACK_DIR = process.env.TOGETHER_STACK_DIR || path.join(process.env.TEMP || '/tmp', 'opencode', 'sb-local');
const PORT = Number(process.env.S3_EMULATOR_PORT || 19000);
const INTERNAL_PORT = Number(process.env.S3_EMULATOR_INTERNAL_PORT || 19001);
const HOST = '127.0.0.1';
const BUCKET = process.env.R2_BUCKET || 'together-files';
const DATA_DIR = process.env.S3_EMULATOR_DATA_DIR || path.join(STACK_DIR, 's3-data');
const ACCESS_KEY = process.env.R2_ACCESS_KEY_ID || 'together-local-s3';
const SECRET_KEY = process.env.R2_SECRET_ACCESS_KEY || 'together-local-s3-secret';

// Register the same access key pair the app's local .env uses.
new AWSAccount('123456789000', 'TogetherLocal').createKeyPair(ACCESS_KEY, SECRET_KEY);

const uploadsDir = (bucket) => path.join(DATA_DIR, bucket, '._S3rver_uploads');
const uploadDir = (bucket, uploadId) => path.join(uploadsDir(bucket), uploadId);

function xmlEscape(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function parseTarget(rawUrl) {
  const url = new URL(rawUrl, `http://${HOST}:${PORT}`);
  const segments = url.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  return { url, bucket: segments[0] ?? '', key: segments.slice(1).join('/'), query: url.searchParams };
}

async function listUploads(bucket) {
  let ids = [];
  try {
    ids = await fsp.readdir(uploadsDir(bucket));
  } catch {
    return [];
  }
  const uploads = [];
  for (const uploadId of ids) {
    const dir = uploadDir(bucket, uploadId);
    try {
      const [key, stat] = await Promise.all([
        fsp.readFile(path.join(dir, 'key'), 'utf8').catch(() => ''),
        fsp.stat(dir),
      ]);
      uploads.push({ uploadId, key, initiated: stat.birthtime || stat.mtime });
    } catch {
      /* upload disappeared while listing */
    }
  }
  return uploads;
}

async function handleListParts(req, res, target) {
  const uploadId = target.query.get('uploadId');
  const dir = uploadDir(target.bucket, uploadId);
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch {
    res.writeHead(404, { 'content-type': 'application/xml' });
    res.end(`<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchUpload</Code><Message>The specified upload does not exist.</Message></Error>`);
    return;
  }
  const marker = Number(target.query.get('part-number-marker') || 0);
  const maxParts = Number(target.query.get('max-parts') || 1000);
  const partNumbers = names
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .filter((n) => n > marker)
    .sort((a, b) => a - b);
  const page = partNumbers.slice(0, maxParts);
  const truncated = partNumbers.length > page.length;
  const parts = [];
  for (const partNumber of page) {
    const filePath = path.join(dir, String(partNumber));
    const [stat, content] = await Promise.all([fsp.stat(filePath), fsp.readFile(filePath)]);
    const md5 = crypto.createHash('md5').update(content).digest('hex');
    parts.push(
      `<Part><PartNumber>${partNumber}</PartNumber><LastModified>${stat.mtime.toISOString()}</LastModified><ETag>"${md5}"</ETag><Size>${stat.size}</Size></Part>`,
    );
  }
  const nextMarker = truncated ? String(page[page.length - 1]) : '';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ListPartsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
<Bucket>${xmlEscape(target.bucket)}</Bucket>
<Key>${xmlEscape(target.key)}</Key>
<UploadId>${xmlEscape(uploadId)}</UploadId>
<StorageClass>STANDARD</StorageClass>
<PartNumberMarker>${marker}</PartNumberMarker>
<NextPartNumberMarker>${nextMarker}</NextPartNumberMarker>
<MaxParts>${maxParts}</MaxParts>
<IsTruncated>${truncated ? 'true' : 'false'}</IsTruncated>
${parts.join('')}
</ListPartsResult>`;
  res.writeHead(200, { 'content-type': 'application/xml', ...corsHeaders(req) });
  res.end(xml);
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-expose-headers': 'ETag, Content-Length, Content-Range, Accept-Ranges',
    'access-control-allow-credentials': 'true',
    vary: 'Origin',
  };
}

const s3rver = new S3rver({
  port: INTERNAL_PORT,
  address: HOST,
  silent: true,
  directory: DATA_DIR,
  configureBuckets: [
    {
      name: BUCKET,
      configs: [
        `<CORSConfiguration><CORSRule><AllowedOrigin>http://localhost:4321</AllowedOrigin><AllowedOrigin>http://127.0.0.1:4321</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>HEAD</AllowedMethod><AllowedMethod>POST</AllowedMethod><AllowedMethod>DELETE</AllowedMethod><AllowedHeader>*</AllowedHeader><ExposeHeader>ETag</ExposeHeader><ExposeHeader>Content-Length</ExposeHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`,
      ],
    },
  ],
});

await s3rver.run();
console.log(`[s3-emulator] s3rver internal on http://${HOST}:${INTERNAL_PORT}, data: ${DATA_DIR}`);

const server = http.createServer(async (req, res) => {
  try {
    const target = parseTarget(req.url || '/');

    if (req.method === 'GET' && target.url.pathname === '/__health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'together-local-s3', bucket: BUCKET, accessKeyId: ACCESS_KEY }));
      return;
    }
    if (req.method === 'GET' && target.url.pathname === '/__admin/uploads') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ uploads: await listUploads(target.query.get('bucket') || BUCKET) }));
      return;
    }

    const uploadId = target.query.get('uploadId');
    // ListParts
    if (req.method === 'GET' && target.key && uploadId) {
      await handleListParts(req, res, target);
      return;
    }
    // AbortMultipartUpload
    if (req.method === 'DELETE' && target.key && uploadId) {
      await fsp.rm(uploadDir(target.bucket, uploadId), { recursive: true, force: true });
      res.writeHead(204, corsHeaders(req));
      res.end();
      return;
    }
    // ListMultipartUploads (diagnostics)
    if (req.method === 'GET' && !target.key && target.query.has('uploads')) {
      const uploads = await listUploads(target.bucket);
      const items = uploads
        .map(
          (u) =>
            `<Upload><Key>${xmlEscape(u.key)}</Key><UploadId>${xmlEscape(u.uploadId)}</UploadId><StorageClass>STANDARD</StorageClass><Initiated>${u.initiated.toISOString()}</Initiated></Upload>`,
        )
        .join('');
      const xml = `<?xml version="1.0" encoding="UTF-8"?><ListMultipartUploadsResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Bucket>${xmlEscape(target.bucket)}</Bucket><KeyMarker></KeyMarker><UploadIdMarker></UploadIdMarker><NextKeyMarker></NextKeyMarker><NextUploadIdMarker></NextUploadIdMarker><MaxUploads>1000</MaxUploads><IsTruncated>false</IsTruncated>${items}</ListMultipartUploadsResult>`;
      res.writeHead(200, { 'content-type': 'application/xml', ...corsHeaders(req) });
      res.end(xml);
      return;
    }

    // Everything else: transparent proxy to s3rver.
    const headers = { ...req.headers };
    headers.host = `${HOST}:${INTERNAL_PORT}`;
    delete headers['accept-encoding'];
    const upstream = http.request(
      { host: HOST, port: INTERNAL_PORT, method: req.method, path: req.url, headers },
      (upstreamRes) => {
        const outHeaders = { ...upstreamRes.headers };
        delete outHeaders['transfer-encoding'];
        // s3rver's CORS handling sets headers for configured buckets; make
        // sure browser downloads can always read the ETag header.
        if (req.headers.origin) {
          outHeaders['access-control-allow-origin'] = req.headers.origin;
          outHeaders['access-control-expose-headers'] = 'ETag, Content-Length, Content-Range, Accept-Ranges';
          outHeaders.vary = 'Origin';
        }
        res.writeHead(upstreamRes.statusCode || 502, outHeaders);
        upstreamRes.pipe(res);
      },
    );
    upstream.on('error', (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ message: `s3rver upstream error: ${error.message}` }));
      } else {
        res.end();
      }
    });
    req.pipe(upstream);
  } catch (error) {
    console.error('[s3-emulator] request failed:', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: error instanceof Error ? error.message : String(error) }));
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[s3-emulator] listening on http://${HOST}:${PORT} (bucket ${BUCKET})`);
});

function shutdown() {
  server.close();
  s3rver.close().catch(() => undefined).finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
