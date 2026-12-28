#!/usr/bin/env node
// ============================================================================
// LOCAL TEST HARNESS ONLY — NOT PRODUCTION AUTH.
//
// A small stand-in for Supabase Auth (GoTrue) that speaks the slice of the
// HTTP API used by @supabase/supabase-js and @supabase/ssr:
//
//   POST   /auth/v1/signup                      (always "confirm email" mode)
//   POST   /auth/v1/token?grant_type=password|refresh_token
//   POST   /auth/v1/logout?scope=local|global|others
//   GET    /auth/v1/user
//   PUT    /auth/v1/user                        (password / user metadata)
//   POST   /auth/v1/recover
//   POST   /auth/v1/resend
//   POST   /auth/v1/verify                      (token_hash + type)
//   GET    /auth/v1/admin/users/:id
//   DELETE /auth/v1/admin/users/:id             (service-role only)
//
// Users live in the same `auth.users` table the migrations expect. "Emails"
// are written to auth.emulated_outbox and can be read by tests at
// GET /auth/v1/__test/outbox.
//
// Why this exists: the real Supabase stack (Docker / GoTrue) cannot run in
// every development environment. This lets the real application run
// end-to-end against real PostgreSQL + PostgREST + signed JWTs. It is NOT a
// replacement for testing against a hosted Supabase project before release.
// ============================================================================

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

const PORT = Number(process.env.AUTH_EMULATOR_PORT || 54324);
const DB_URL = process.env.DATABASE_URL || 'postgres://postgres@127.0.0.1:5499/together';
const JWT_SECRET = process.env.JWT_SECRET || '';
const SITE_URL = (process.env.SITE_URL || 'http://localhost:4321').replace(/\/+$/, '');
const ACCESS_TOKEN_TTL_SECONDS = Number(process.env.ACCESS_TOKEN_TTL_SECONDS || 3600);

if (!JWT_SECRET) {
  console.error('[auth-emulator] JWT_SECRET is required');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: DB_URL, max: 10 });
const schemaSql = fs.readFileSync(new URL('./emulator-schema.sql', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function iso(value) {
  if (!value) return undefined;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function json(res, status, body, extraHeaders = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function failure(status, errorCode, message, extraHeaders = {}) {
  return { status, body: { code: status, error_code: errorCode, msg: message }, headers: extraHeaders };
}

function sendFailure(res, f) {
  json(res, f.status, f.body, f.headers);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function bearer(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : null;
}

const BASE64URL = (input) => Buffer.from(input).toString('base64url');

function signJwt(payload) {
  const header = BASE64URL(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = BASE64URL(JSON.stringify(payload));
  const signature = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function verifyJwt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload.exp === 'number' && payload.exp <= Math.floor(Date.now() / 1000)) return null;
  return payload;
}

// Passwords are stored as salted scrypt hashes. Local emulation only.
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---------------------------------------------------------------------------
// Users & sessions
// ---------------------------------------------------------------------------

function toUser(row) {
  const confirmedAt = iso(row.email_confirmed_at);
  const createdAt = iso(row.created_at) ?? new Date().toISOString();
  const updatedAt = iso(row.updated_at) ?? createdAt;
  const meta = row.raw_user_meta_data && typeof row.raw_user_meta_data === 'object' ? row.raw_user_meta_data : {};
  const appMeta = row.app_metadata && typeof row.app_metadata === 'object' ? row.app_metadata : { provider: 'email', providers: ['email'] };
  const identities = row.email
    ? [
        {
          identity_id: row.id,
          id: row.id,
          user_id: row.id,
          identity_data: {
            email: row.email,
            email_verified: Boolean(row.email_confirmed_at),
            phone: '',
            sub: row.id,
          },
          provider: 'email',
          last_sign_in_at: iso(row.last_sign_in_at),
          created_at: createdAt,
          updated_at: updatedAt,
          email: row.email,
        },
      ]
    : [];

  return {
    id: row.id,
    aud: 'authenticated',
    role: 'authenticated',
    email: row.email ?? undefined,
    email_confirmed_at: confirmedAt,
    phone: '',
    confirmed_at: confirmedAt,
    last_sign_in_at: iso(row.last_sign_in_at),
    app_metadata: appMeta,
    user_metadata: meta,
    identities,
    created_at: createdAt,
    updated_at: updatedAt,
    is_anonymous: false,
    factors: [],
  };
}

async function findUserByEmail(client, email) {
  const result = await client.query('select * from auth.users where lower(email) = lower($1) limit 1', [email]);
  return result.rows[0] ?? null;
}

async function issueSession(client, user, method = 'password') {
  const sessionRow = await client.query('insert into auth.emulated_sessions (user_id) values ($1) returning id', [user.id]);
  const sessionId = sessionRow.rows[0].id;
  const refreshToken = crypto.randomBytes(32).toString('hex');
  await client.query(
    "insert into auth.emulated_refresh_tokens (token, session_id, user_id, expires_at) values ($1, $2, $3, now() + interval '30 days')",
    [refreshToken, sessionId, user.id],
  );

  const now = Math.floor(Date.now() / 1000);
  const accessToken = signJwt({
    aud: 'authenticated',
    exp: now + ACCESS_TOKEN_TTL_SECONDS,
    iat: now,
    sub: user.id,
    email: user.email ?? '',
    phone: '',
    app_metadata: user.app_metadata ?? {},
    user_metadata: user.raw_user_meta_data ?? {},
    role: 'authenticated',
    aal: 'aal1',
    amr: [{ method, timestamp: now }],
    session_id: sessionId,
    is_anonymous: false,
  });

  return {
    access_token: accessToken,
    token_type: 'bearer',
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    expires_at: now + ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    user: toUser(user),
  };
}

/** Resolves the caller from their bearer JWT and checks the session still exists. */
async function authenticate(req) {
  const token = bearer(req);
  if (!token) return { error: failure(401, 'no_authorization', 'Missing authorization header') };
  const payload = verifyJwt(token);
  if (!payload) return { error: failure(401, 'bad_jwt', 'invalid JWT: unable to parse or verify signature') };
  // The service_role key is a JWT with `role: "service_role"` and no `sub`
  // claim (the same shape Supabase issues), so it must be recognised before
  // the user-token checks below. `isServiceRequest` still verifies the role.
  if (payload.role === 'service_role') return { payload };
  if (typeof payload.sub !== 'string') return { error: failure(401, 'bad_jwt', 'invalid JWT: unable to parse or verify signature') };
  if (!payload.session_id) return { error: failure(401, 'bad_jwt', 'invalid JWT: missing session_id') };
  const sessionResult = await pool.query('select * from auth.emulated_sessions where id = $1', [payload.session_id]);
  const session = sessionResult.rows[0];
  if (!session || session.revoked_at || session.user_id !== payload.sub) {
    return { error: failure(403, 'session_not_found', 'Session from session_id claim in JWT does not exist') };
  }
  const userResult = await pool.query('select * from auth.users where id = $1', [payload.sub]);
  const user = userResult.rows[0];
  if (!user) return { error: failure(403, 'user_not_found', 'User from sub claim in JWT does not exist') };
  return { user, session, payload };
}

async function isServiceRequest(req) {
  const auth = await authenticate(req);
  return !auth.error && auth.payload?.role === 'service_role';
}

// ---------------------------------------------------------------------------
// "Emails"
// ---------------------------------------------------------------------------

function callbackLink(redirectTo, tokenHash, type) {
  let url;
  try {
    url = new URL(redirectTo || `${SITE_URL}/auth/callback?next=%2Fdashboard`);
  } catch {
    url = new URL(`${SITE_URL}/auth/callback?next=%2Fdashboard`);
  }
  // The emulator models the email templates documented in docs/SETUP.md, which
  // point at our /auth/callback with ?token_hash=...&type=....
  if (url.pathname.startsWith('/auth/callback')) {
    url.searchParams.set('token_hash', tokenHash);
    url.searchParams.set('type', type);
    return url.toString();
  }
  // Any other redirect target: behave like GoTrue's default ConfirmationURL.
  url.searchParams.set('token_hash', tokenHash);
  url.searchParams.set('type', type);
  return url.toString();
}

async function createActionToken(client, { user, type, redirectTo, ttlSeconds, template }) {
  // Like GoTrue, which keeps a single confirmation/recovery token per user,
  // issuing a new link supersedes any earlier unused link of the same type.
  await client.query(
    'update auth.emulated_action_tokens set consumed_at = now() where user_id = $1 and type = $2 and consumed_at is null',
    [user.id, type],
  );
  const tokenHash = crypto.randomBytes(32).toString('hex');
  await client.query(
    "insert into auth.emulated_action_tokens (token_hash, user_id, type, email, expires_at) values ($1, $2, $3, $4, now() + ($5 * interval '1 second'))",
    [tokenHash, user.id, type, user.email, ttlSeconds],
  );
  const actionLink = callbackLink(redirectTo, tokenHash, type);
  await client.query('insert into auth.emulated_outbox (email, template, action_link, token_hash) values ($1, $2, $3, $4)', [
    user.email,
    template,
    actionLink,
    tokenHash,
  ]);
  return { tokenHash, actionLink };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function handleSignup(req, res, url) {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';
  const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data) ? body.data : {};

  if (!EMAIL_RE.test(email)) return sendFailure(res, failure(400, 'validation_failed', 'Unable to validate email address: invalid format'));
  if (password.length < 8) return sendFailure(res, failure(422, 'weak_password', 'Password should be at least 8 characters.'));
  if (password.length > 72) return sendFailure(res, failure(422, 'weak_password', 'Password cannot be longer than 72 characters.'));

  const existing = await findUserByEmail(pool, email);
  if (existing) return sendFailure(res, failure(422, 'user_already_exists', 'User already registered'));

  let user;
  try {
    const inserted = await pool.query(
      `insert into auth.users (email, encrypted_password, raw_user_meta_data, app_metadata, created_at, updated_at)
       values ($1, $2, $3::jsonb, $4::jsonb, now(), now())
       returning *`,
      [email, hashPassword(password), JSON.stringify(data), JSON.stringify({ provider: 'email', providers: ['email'] })],
    );
    user = inserted.rows[0];
  } catch (error) {
    if (error && error.code === '23505') return sendFailure(res, failure(422, 'user_already_exists', 'User already registered'));
    throw error;
  }

  // Confirmation is always required (matches the recommended Supabase config).
  await createActionToken(pool, {
    user,
    type: 'signup',
    redirectTo: url.searchParams.get('redirect_to') || `${SITE_URL}/auth/callback?next=%2Fdashboard`,
    ttlSeconds: 60 * 60 * 24,
    template: 'signup',
  });

  return json(res, 200, toUser(user));
}

async function handleToken(req, res, url) {
  const grantType = url.searchParams.get('grant_type');
  const body = await readJson(req);

  if (grantType === 'password') {
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const user = await findUserByEmail(pool, email);
    if (!user || !password || !verifyPassword(password, user.encrypted_password)) {
      return sendFailure(res, failure(400, 'invalid_credentials', 'Invalid login credentials'));
    }
    if (!user.email_confirmed_at) {
      return sendFailure(res, failure(400, 'email_not_confirmed', 'Email not confirmed'));
    }
    const updated = await pool.query('update auth.users set last_sign_in_at = now() where id = $1 returning *', [user.id]);
    const session = await issueSession(pool, updated.rows[0], 'password');
    return json(res, 200, session);
  }

  if (grantType === 'refresh_token') {
    const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : '';
    if (!refreshToken) return sendFailure(res, failure(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'));
    const tokenResult = await pool.query('select * from auth.emulated_refresh_tokens where token = $1', [refreshToken]);
    const tokenRow = tokenResult.rows[0];
    if (!tokenRow || new Date(tokenRow.expires_at).getTime() <= Date.now()) {
      return sendFailure(res, failure(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'));
    }
    const sessionResult = await pool.query('select * from auth.emulated_sessions where id = $1', [tokenRow.session_id]);
    const session = sessionResult.rows[0];
    if (!session || session.revoked_at) {
      return sendFailure(res, failure(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'));
    }
    const userResult = await pool.query('select * from auth.users where id = $1', [tokenRow.user_id]);
    const user = userResult.rows[0];
    if (!user) return sendFailure(res, failure(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'));

    const now = Math.floor(Date.now() / 1000);
    const accessToken = signJwt({
      aud: 'authenticated',
      exp: now + ACCESS_TOKEN_TTL_SECONDS,
      iat: now,
      sub: user.id,
      email: user.email ?? '',
      phone: '',
      app_metadata: user.app_metadata ?? {},
      user_metadata: user.raw_user_meta_data ?? {},
      role: 'authenticated',
      aal: 'aal1',
      amr: [{ method: 'password', timestamp: now }],
      session_id: session.id,
      is_anonymous: false,
    });
    return json(res, 200, {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: ACCESS_TOKEN_TTL_SECONDS,
      expires_at: now + ACCESS_TOKEN_TTL_SECONDS,
      refresh_token: refreshToken,
      user: toUser(user),
    });
  }

  if (grantType === 'pkce') {
    return sendFailure(res, failure(400, 'flow_state_not_found', 'invalid flow state, no valid flow state found'));
  }

  return sendFailure(res, failure(400, 'unsupported_grant_type', 'Unsupported grant type'));
}

async function handleLogout(req, res, url) {
  const auth = await authenticate(req);
  if (auth.error) return sendFailure(res, auth.error);
  const scope = url.searchParams.get('scope') || 'global';

  if (scope === 'global') {
    await pool.query('update auth.emulated_sessions set revoked_at = now() where user_id = $1 and revoked_at is null', [auth.user.id]);
    await pool.query('delete from auth.emulated_refresh_tokens where user_id = $1', [auth.user.id]);
  } else if (scope === 'local') {
    await pool.query('update auth.emulated_sessions set revoked_at = now() where id = $1', [auth.session.id]);
    await pool.query('delete from auth.emulated_refresh_tokens where session_id = $1', [auth.session.id]);
  } else if (scope === 'others') {
    await pool.query('update auth.emulated_sessions set revoked_at = now() where user_id = $1 and id <> $2 and revoked_at is null', [
      auth.user.id,
      auth.session.id,
    ]);
    await pool.query('delete from auth.emulated_refresh_tokens where user_id = $1 and session_id <> $2', [auth.user.id, auth.session.id]);
  } else {
    return sendFailure(res, failure(400, 'validation_failed', `Unsupported scope: ${scope}`));
  }

  res.writeHead(204, { 'cache-control': 'no-store' });
  res.end();
}

async function handleGetUser(req, res) {
  const auth = await authenticate(req);
  if (auth.error) return sendFailure(res, auth.error);
  return json(res, 200, toUser(auth.user));
}

async function handleUpdateUser(req, res) {
  const auth = await authenticate(req);
  if (auth.error) return sendFailure(res, auth.error);
  const body = await readJson(req);
  const user = auth.user;

  if (typeof body.password === 'string') {
    const password = body.password;
    if (password.length < 8) return sendFailure(res, failure(422, 'weak_password', 'Password should be at least 8 characters.'));
    if (password.length > 72) return sendFailure(res, failure(422, 'weak_password', 'Password cannot be longer than 72 characters.'));
    if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) {
      return sendFailure(res, failure(422, 'weak_password', 'Password should contain letters and numbers.'));
    }
    if (verifyPassword(password, user.encrypted_password)) {
      return sendFailure(res, failure(422, 'same_password', 'New password should be different from the old password.'));
    }
    await pool.query('update auth.users set encrypted_password = $2, updated_at = now() where id = $1', [user.id, hashPassword(password)]);
  }

  if (body.data && typeof body.data === 'object' && !Array.isArray(body.data)) {
    await pool.query(
      "update auth.users set raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || $2::jsonb, updated_at = now() where id = $1",
      [user.id, JSON.stringify(body.data)],
    );
  }

  if (typeof body.email === 'string' && normalizeEmail(body.email) !== normalizeEmail(user.email)) {
    // Not used by the app. Email changes are intentionally unsupported locally.
    return sendFailure(res, failure(422, 'validation_failed', 'Changing email is not supported by the local test auth server.'));
  }

  const updated = await pool.query('select * from auth.users where id = $1', [user.id]);
  return json(res, 200, toUser(updated.rows[0]));
}

async function handleRecover(req, res, url) {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const user = email ? await findUserByEmail(pool, email) : null;
  if (user) {
    await createActionToken(pool, {
      user,
      type: 'recovery',
      redirectTo: url.searchParams.get('redirect_to') || `${SITE_URL}/auth/callback?next=%2Freset-password`,
      ttlSeconds: 60 * 60,
      template: 'recovery',
    });
  }
  // Always answer 200 so the endpoint can't be used to enumerate accounts.
  return json(res, 200, {});
}

async function handleResend(req, res, url) {
  const body = await readJson(req);
  const email = normalizeEmail(body.email);
  const type = typeof body.type === 'string' ? body.type : 'signup';
  const user = email ? await findUserByEmail(pool, email) : null;
  if (user && type === 'signup' && !user.email_confirmed_at) {
    await createActionToken(pool, {
      user,
      type: 'signup',
      redirectTo: url.searchParams.get('redirect_to') || `${SITE_URL}/auth/callback?next=%2Fdashboard`,
      ttlSeconds: 60 * 60 * 24,
      template: 'signup',
    });
  }
  return json(res, 200, {});
}

const OTP_TYPES = new Set(['signup', 'invite', 'magiclink', 'recovery', 'email_change', 'email']);

async function handleVerify(req, res) {
  const body = await readJson(req);
  const tokenHash = typeof body.token_hash === 'string' ? body.token_hash : '';
  const type = typeof body.type === 'string' ? body.type : '';
  if (!tokenHash || !OTP_TYPES.has(type)) {
    return sendFailure(res, failure(403, 'otp_expired', 'Email link is invalid or has expired'));
  }

  const tokenResult = await pool.query('select * from auth.emulated_action_tokens where token_hash = $1', [tokenHash]);
  const tokenRow = tokenResult.rows[0];
  if (
    !tokenRow ||
    tokenRow.consumed_at ||
    new Date(tokenRow.expires_at).getTime() <= Date.now() ||
    tokenRow.type !== type
  ) {
    return sendFailure(res, failure(403, 'otp_expired', 'Email link is invalid or has expired'));
  }

  // Claim the token atomically so two concurrent clicks can't both succeed.
  const claimed = await pool.query(
    'update auth.emulated_action_tokens set consumed_at = now() where token_hash = $1 and consumed_at is null returning user_id',
    [tokenHash],
  );
  if (claimed.rowCount !== 1) return sendFailure(res, failure(403, 'otp_expired', 'Email link is invalid or has expired'));

  let userResult = await pool.query('select * from auth.users where id = $1', [tokenRow.user_id]);
  let user = userResult.rows[0];
  if (!user) return sendFailure(res, failure(403, 'otp_expired', 'Email link is invalid or has expired'));

  if (type !== 'recovery' && !user.email_confirmed_at) {
    userResult = await pool.query(
      'update auth.users set email_confirmed_at = coalesce(email_confirmed_at, now()), updated_at = now(), last_sign_in_at = now() where id = $1 returning *',
      [user.id],
    );
    user = userResult.rows[0];
  } else {
    userResult = await pool.query('update auth.users set last_sign_in_at = now() where id = $1 returning *', [user.id]);
    user = userResult.rows[0];
  }

  const session = await issueSession(pool, user, type === 'recovery' ? 'recovery' : 'otp');
  return json(res, 200, session);
}

async function handleAdmin(req, res, url, pathname) {
  if (!(await isServiceRequest(req))) {
    return sendFailure(res, failure(403, 'not_admin', 'User not allowed'));
  }
  // POST /auth/v1/admin/users — create a confirmed user (used by guest sessions).
  if (req.method === 'POST' && /^\/auth\/v1\/admin\/users\/?$/.test(pathname)) {
    const body = await readJson(req);
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const meta = body.user_metadata && typeof body.user_metadata === 'object' ? body.user_metadata : {};
    if (!EMAIL_RE.test(email)) return sendFailure(res, failure(400, 'validation_failed', 'Invalid email'));
    if (password.length < 8) return sendFailure(res, failure(422, 'weak_password', 'Password should be at least 8 characters.'));
    if (await findUserByEmail(pool, email)) return sendFailure(res, failure(422, 'user_already_exists', 'User already registered'));
    const inserted = await pool.query(
      `insert into auth.users (email, encrypted_password, email_confirmed_at, raw_user_meta_data, app_metadata, created_at, updated_at)
       values ($1, $2, now(), $3::jsonb, $4::jsonb, now(), now()) returning *`,
      [email, hashPassword(password), JSON.stringify(meta), JSON.stringify({ provider: 'email', providers: ['email'] })],
    );
    return json(res, 200, toUser(inserted.rows[0]));
  }
  const match = /^\/auth\/v1\/admin\/users\/([0-9a-f-]{36})$/i.exec(pathname);
  if (!match) return sendFailure(res, failure(404, 'not_found', 'User not found'));
  const id = match[1];

  if (req.method === 'GET') {
    const result = await pool.query('select * from auth.users where id = $1', [id]);
    if (!result.rows[0]) return sendFailure(res, failure(404, 'user_not_found', 'User not found'));
    return json(res, 200, toUser(result.rows[0]));
  }
  if (req.method === 'DELETE') {
    const result = await pool.query('delete from auth.users where id = $1 returning id', [id]);
    if (result.rowCount === 0) return sendFailure(res, failure(404, 'user_not_found', 'User not found'));
    return json(res, 200, {});
  }
  if (req.method === 'PUT') {
    // PUT /auth/v1/admin/users/:id — updateUserById (ban_duration, metadata).
    const body = await readJson(req);
    const updates = [];
    const values = [];
    if (typeof body.ban_duration === 'string') {
      if (body.ban_duration === 'none') {
        updates.push('banned_until = null');
      } else {
        const hours = /^(\d+)h$/.exec(body.ban_duration);
        // GoTrue durations like "876000h" mean hours — push bare digits.
        values.push(hours ? hours[1] : body.ban_duration);
        updates.push(hours
          ? `banned_until = now() + ($${values.length} || ' hours')::interval`
          : `banned_until = now() + $${values.length}::interval`);
      }
    }
    if (body.user_metadata && typeof body.user_metadata === 'object') {
      values.push(JSON.stringify(body.user_metadata));
      updates.push(`raw_user_meta_data = coalesce(raw_user_meta_data, '{}'::jsonb) || $${values.length}::jsonb`);
    }
    if (typeof body.email === 'string' && body.email) {
      values.push(normalizeEmail(body.email));
      updates.push(`email = $${values.length}`);
    }
    if (updates.length === 0) {
      const existing = await pool.query('select * from auth.users where id = $1', [id]);
      if (!existing.rows[0]) return sendFailure(res, failure(404, 'user_not_found', 'User not found'));
      return json(res, 200, toUser(existing.rows[0]));
    }
    values.push(id);
    const result = await pool.query(
      `update auth.users set ${updates.join(', ')}, updated_at = now() where id = $${values.length} returning *`,
      values,
    );
    if (!result.rows[0]) return sendFailure(res, failure(404, 'user_not_found', 'User not found'));
    return json(res, 200, toUser(result.rows[0]));
  }
  return sendFailure(res, failure(405, 'method_not_allowed', 'Method not allowed'));
}

// ---------------------------------------------------------------------------
// Test-only endpoints (not part of Supabase)
// ---------------------------------------------------------------------------

async function handleTest(req, res, url, pathname) {
  if (pathname === '/auth/v1/__test/outbox' && req.method === 'GET') {
    const email = normalizeEmail(url.searchParams.get('email') || '');
    const template = url.searchParams.get('template') || '';
    const consume = url.searchParams.get('consume') === 'true' || url.searchParams.get('consume') === '1';
    const conditions = [];
    const params = [];
    if (email) {
      params.push(email);
      conditions.push(`lower(email) = $${params.length}`);
    }
    if (template) {
      params.push(template);
      conditions.push(`template = $${params.length}`);
    }
    const where = conditions.length ? `where ${conditions.join(' and ')}` : '';
    const rows = await pool.query(`select id, email, template, action_link, token_hash, created_at from auth.emulated_outbox ${where} order by id asc`, params);
    if (consume && rows.rows.length > 0) {
      await pool.query('delete from auth.emulated_outbox where id = any($1::bigint[])', [rows.rows.map((row) => row.id)]);
    }
    return json(res, 200, { messages: rows.rows });
  }

  if (pathname === '/auth/v1/__test/outbox' && req.method === 'DELETE') {
    await pool.query('delete from auth.emulated_outbox');
    return json(res, 200, { ok: true });
  }

  if (pathname === '/auth/v1/__test/reset' && req.method === 'POST') {
    await pool.query('truncate table auth.users, auth.emulated_outbox, public.rate_limits cascade');
    return json(res, 200, { ok: true });
  }

  return sendFailure(res, failure(404, 'not_found', 'Not found'));
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url || '/', 'http://localhost');
  } catch {
    return sendFailure(res, failure(400, 'bad_request', 'Bad request'));
  }
  const pathname = url.pathname;
  const method = req.method || 'GET';

  try {
    if (pathname === '/auth/v1/health' && method === 'GET') return json(res, 200, { ok: true, service: 'auth-emulator' });
    if (pathname.startsWith('/auth/v1/__test/')) return await handleTest(req, res, url, pathname);
    if (pathname.startsWith('/auth/v1/admin/users')) return await handleAdmin(req, res, url, pathname);

    if (pathname === '/auth/v1/signup' && method === 'POST') return await handleSignup(req, res, url);
    if (pathname === '/auth/v1/token' && method === 'POST') return await handleToken(req, res, url);
    if (pathname === '/auth/v1/logout' && method === 'POST') return await handleLogout(req, res, url);
    if (pathname === '/auth/v1/user' && method === 'GET') return await handleGetUser(req, res);
    if (pathname === '/auth/v1/user' && method === 'PUT') return await handleUpdateUser(req, res);
    if (pathname === '/auth/v1/recover' && method === 'POST') return await handleRecover(req, res, url);
    if (pathname === '/auth/v1/resend' && method === 'POST') return await handleResend(req, res, url);
    if (pathname === '/auth/v1/verify' && method === 'POST') return await handleVerify(req, res);
    if (pathname === '/auth/v1/authorize') {
      return json(res, 501, {
        code: 501,
        error_code: 'oauth_not_supported',
        msg: 'OAuth providers (Google) are not emulated by the local test auth server. Configure a hosted Supabase project to exercise Google sign-in.',
      });
    }
    if (pathname === '/auth/v1/otp' && method === 'POST') {
      return json(res, 200, {});
    }
    if (pathname === '/auth/v1/settings' && method === 'GET') {
      return json(res, 200, { external: {}, disable_signup: false, mailer_autoconfirm: false, phone_autoconfirm: false });
    }

    return sendFailure(res, failure(404, 'not_found', `No emulated auth route for ${method} ${pathname}`));
  } catch (error) {
    console.error(`[auth-emulator] ${method} ${pathname} failed:`, error);
    return sendFailure(res, failure(500, 'unexpected_failure', 'Internal auth emulator error'));
  }
});

async function main() {
  await pool.query(schemaSql);
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[auth-emulator] listening on http://127.0.0.1:${PORT} (local test harness — not production auth)`);
  });
}

main().catch((error) => {
  console.error('[auth-emulator] failed to start:', error);
  process.exit(1);
});
