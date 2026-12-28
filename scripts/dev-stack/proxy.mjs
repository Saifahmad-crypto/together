#!/usr/bin/env node
// ============================================================================
// LOCAL TEST HARNESS ONLY — a tiny stand-in for the Supabase API gateway.
//
//   http://127.0.0.1:54321/rest/v1/*  ->  PostgREST   (127.0.0.1:54323, prefix stripped)
//   http://127.0.0.1:54321/auth/v1/*  ->  auth-emulator (127.0.0.1:54324)
//
// It also answers CORS preflights so the browser Supabase client (running on
// http://localhost:4321) can talk to this origin, just like the hosted gateway.
// ============================================================================

import http from 'node:http';

const PORT = Number(process.env.PROXY_PORT || 54321);
const AUTH_PORT = Number(process.env.AUTH_EMULATOR_PORT || 54324);
const REST_PORT = Number(process.env.POSTGREST_PORT || 54323);
const STORAGE_PORT = Number(process.env.STORAGE_EMULATOR_PORT || 19002);
const HOST = '127.0.0.1';

function corsHeaders(req) {
  const origin = req.headers.origin;
  return {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-headers':
      req.headers['access-control-request-headers'] ||
      'authorization, apikey, content-type, x-client-info, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version, prefer, accept, accept-profile, content-profile, range, x-upsert',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS, HEAD',
    'access-control-expose-headers': 'content-range, content-location, x-supabase-api-version, retry-after, location, upload-offset, tus-resumable, etag',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

function sendJson(req, res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...corsHeaders(req) });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  const rawUrl = req.url || '/';
  if (rawUrl === '/__health') {
    return sendJson(req, res, 200, { ok: true, service: 'together-local-gateway' });
  }

  let targetPort = null;
  let path = rawUrl;
  if (rawUrl.startsWith('/rest/v1')) {
    targetPort = REST_PORT;
    path = rawUrl.slice('/rest/v1'.length) || '/';
  } else if (rawUrl.startsWith('/auth/v1')) {
    targetPort = AUTH_PORT;
    path = rawUrl;
  } else if (rawUrl.startsWith('/storage/v1/upload/resumable')) {
    // TUS routes expect the full /storage/v1 prefix (see storage-emulator.mjs).
    targetPort = STORAGE_PORT;
    path = rawUrl;
  } else if (rawUrl.startsWith('/storage/v1')) {
    // Supabase Storage API -> storage emulator (prefix stripped: the
    // emulator's routes are /object/..., /sign/..., /upload/...).
    targetPort = STORAGE_PORT;
    path = rawUrl.slice('/storage/v1'.length) || '/';
  } else if (rawUrl.startsWith('/realtime/v1') || rawUrl.startsWith('/functions/v1')) {
    return sendJson(req, res, 404, { statusCode: '404', error: 'Not found', message: 'Not available in the local test stack.' });
  } else {
    return sendJson(req, res, 404, { message: 'Not found' });
  }

  const headers = { ...req.headers };
  delete headers['accept-encoding']; // keep upstream responses uncompressed for simplicity
  delete headers.host;
  headers.host = `${HOST}:${targetPort}`;

  const upstream = http.request(
    { host: HOST, port: targetPort, method: req.method, path, headers },
    (upstreamRes) => {
      const outHeaders = { ...upstreamRes.headers, ...cors };
      delete outHeaders['transfer-encoding'];
      res.writeHead(upstreamRes.statusCode || 502, outHeaders);
      upstreamRes.pipe(res);
    },
  );

  upstream.on('error', (error) => {
    if (!res.headersSent) {
      return sendJson(req, res, 502, { message: `Local upstream on port ${targetPort} is not reachable: ${error.message}` });
    }
    res.end();
  });

  req.pipe(upstream);
});

server.listen(PORT, HOST, () => {
  console.log(`[proxy] gateway listening on http://${HOST}:${PORT} → rest:${REST_PORT} auth:${AUTH_PORT}`);
});
