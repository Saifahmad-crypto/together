#!/usr/bin/env node
// ============================================================================
// LOCAL TEST STACK — PostgreSQL + PostgREST + auth emulator + gateway proxy.
//
//   node scripts/dev-stack/stack.mjs up      start PostgREST, emulator, proxy
//   node scripts/dev-stack/stack.mjs down    stop those three processes
//   node scripts/dev-stack/stack.mjs reset   drop + re-apply bootstrap & migrations
//   node scripts/dev-stack/stack.mjs status  show what's running
//
// The heavy lifting (PostgreSQL 16 binaries, PostgREST binary, database
// cluster) lives outside the repo in a stack directory:
//   TOGETHER_STACK_DIR  (default: <temp>/opencode/sb-local)
// See docs/LOCAL-TESTING.md for how the directory is laid out.
//
// This harness is only for local development and automated tests. It is NOT
// how the app runs in production (that's a hosted Supabase project).
// ============================================================================

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Test-only fixed secret shared by PostgREST and the auth emulator. It signs
// the local anon / service_role keys in .env and every emulated user JWT.
// Never reuse this value anywhere real.
const LOCAL_JWT_SECRET = process.env.LOCAL_JWT_SECRET || 'together-local-dev-jwt-secret-change-me-0123456789';

const STACK_DIR = process.env.TOGETHER_STACK_DIR || path.join(os.tmpdir(), 'opencode', 'sb-local');
const PG_BIN = path.join(STACK_DIR, 'bin', 'pg', 'pgsql', 'bin');
const PG_DATA = path.join(STACK_DIR, 'pgdata');
const PG_PORT = Number(process.env.LOCAL_PG_PORT || 5499);
const PG_DB = process.env.LOCAL_PG_DB || 'together';
const POSTGREST_EXE = path.join(STACK_DIR, 'bin', 'postgrest', 'postgrest.exe');
const POSTGREST_PORT = Number(process.env.POSTGREST_PORT || 54323);
const AUTH_PORT = Number(process.env.AUTH_EMULATOR_PORT || 54324);
const PROXY_PORT = Number(process.env.PROXY_PORT || 54321);
// Local S3-compatible storage emulator (s3rver wrapper). NOT Cloudflare R2 —
// it only exists so the real AWS SDK + presigned URLs can be exercised locally.
const S3_PORT = Number(process.env.S3_EMULATOR_PORT || 19000);
const S3_INTERNAL_PORT = Number(process.env.S3_EMULATOR_INTERNAL_PORT || 19001);
const S3_DATA_DIR = path.join(STACK_DIR, 's3-data');

// Supabase Storage emulator (custom, not s3rver). Handles signed URLs, TUS,
// and the Supabase Storage API routes that the app's server-side adapter uses.
const STORAGE_EMULATOR_PORT = Number(process.env.STORAGE_EMULATOR_PORT || 19002);
const STORAGE_EMULATOR_DATA_DIR = path.join(STACK_DIR, 'storage-data');

const STATE_FILE = path.join(STACK_DIR, 'stack.json');
const LOG_DIR = path.join(STACK_DIR, 'logs');

function envFileValue(name, fallback = '') {
  if (process.env[name]) return process.env[name];
  try {
    const text = fs.readFileSync(path.join(REPO_ROOT, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (match && match[1] === name) return match[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* no .env */
  }
  return fallback;
}

const SITE_URL = envFileValue('PUBLIC_SITE_URL', 'http://localhost:4321') || 'http://localhost:4321';
const ADMIN_DB_URL = `postgres://postgres@127.0.0.1:${PG_PORT}/${PG_DB}`;

// ---------------------------------------------------------------------------
// Utilities
// ---------------------------------------------------------------------------

function log(message) {
  console.log(`[stack] ${message}`);
}

function portOpen(port, host = '127.0.0.1', timeout = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeout, () => done(false));
    socket.on('connect', () => done(true));
    socket.on('error', () => done(false));
  });
}

async function waitFor(label, port, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await portOpen(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} did not start listening on port ${port} within ${timeoutMs}ms`);
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { pids: {} };
  }
}

function writeState(state) {
  fs.mkdirSync(STACK_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killPid(pid) {
  if (!isAlive(pid)) return false;
  try {
    process.kill(pid);
  } catch {
    /* already gone */
  }
  return true;
}

function spawnDetached(label, command, args, options = {}) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const logPath = path.join(LOG_DIR, `${label}.log`);
  const fd = fs.openSync(logPath, 'a');
  const child = spawn(command, args, {
    cwd: REPO_ROOT,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
    ...options,
    env: { ...process.env, ...(options.env || {}) },
  });
  child.unref();
  fs.closeSync(fd);
  return { pid: child.pid, logPath };
}

function tailLog(logPath, lines = 12) {
  try {
    const text = fs.readFileSync(logPath, 'utf8').trimEnd().split(/\r?\n/);
    return text.slice(-lines).join('\n');
  } catch {
    return '(no log output)';
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

async function ensurePostgres() {
  if (await portOpen(PG_PORT)) return;
  log(`PostgreSQL is not listening on ${PG_PORT}; starting it…`);
  const pgCtl = path.join(PG_BIN, 'pg_ctl.exe');
  if (!fs.existsSync(pgCtl)) throw new Error(`PostgreSQL binaries not found at ${PG_BIN}. Set TOGETHER_STACK_DIR.`);
  if (!fs.existsSync(PG_DATA)) throw new Error(`PostgreSQL data directory not found at ${PG_DATA}.`);
  // Spawn through Node with ignored stdio: pg_ctl otherwise inherits the
  // caller's handles and never lets the shell return.
  spawnDetached('pg-ctl', pgCtl, ['-D', PG_DATA, '-l', path.join(STACK_DIR, 'postgres.log'), '-o', `-p ${PG_PORT}`, 'start'], {
    env: { PATH: `${PG_BIN};${process.env.PATH}` },
  });
  try {
    await waitFor('PostgreSQL', PG_PORT, 30000);
    await waitForPostgresReady(30000);
    log(`PostgreSQL is up on ${PG_PORT}`);
  } catch (error) {
    throw new Error(`${error.message}\n${tailLog(path.join(STACK_DIR, 'postgres.log'), 20)}`);
  }
}

async function waitForPostgresReady(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    const client = new pg.Client({ connectionString: ADMIN_DB_URL });
    try {
      await client.connect();
      await client.query('SELECT 1');
      await client.end().catch(() => {});
      return;
    } catch (err) {
      lastError = err;
      await client.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw lastError ?? new Error('PostgreSQL did not become ready in time');
}

function applySqlFile(client, filePath) {
  const sql = fs.readFileSync(filePath, 'utf8');
  return client.query(sql);
}

async function resetDatabase() {
  await ensurePostgres();
  const client = new pg.Client({ connectionString: ADMIN_DB_URL });
  await client.connect();
  try {
    log('Resetting database (drop + recreate public & auth schemas)…');
    await client.query('drop schema if exists public cascade; create schema public;');
    await client.query('drop schema if exists auth cascade;');
    await applySqlFile(client, path.join(__dirname, 'bootstrap.sql'));

    const migrationsDir = path.join(REPO_ROOT, 'supabase', 'migrations');
    const migrations = fs
      .readdirSync(migrationsDir)
      .filter((name) => name.endsWith('.sql'))
      .sort();
    for (const migration of migrations) {
      await applySqlFile(client, path.join(migrationsDir, migration));
      log(`applied supabase/migrations/${migration}`);
    }

    await applySqlFile(client, path.join(__dirname, 'emulator-schema.sql'));
    await client.query("notify pgrst, 'reload schema'");
    log('Database ready: bootstrap + migrations + emulator schema applied.');
  } finally {
    await client.end();
  }
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

function writePostgrestConfig() {
  const configPath = path.join(STACK_DIR, 'postgrest.local.conf');
  const config = [
    `db-uri = "postgres://authenticator:authenticator@127.0.0.1:${PG_PORT}/${PG_DB}"`,
    'db-schemas = "public"',
    'db-anon-role = "anon"',
    `jwt-secret = "${LOCAL_JWT_SECRET}"`,
    'server-host = "127.0.0.1"',
    `server-port = ${POSTGREST_PORT}`,
    'db-pool = 10',
    'log-level = "error"',
    '',
  ].join('\n');
  fs.writeFileSync(configPath, config);
  return configPath;
}

function stopServices() {
  const state = readState();
  let stopped = 0;
  for (const name of ['proxy', 'auth-emulator', 'postgrest', 's3-emulator', 'storage-emulator']) {
    const pid = state.pids?.[name];
    if (pid && killPid(pid)) {
      stopped += 1;
      log(`stopped ${name} (pid ${pid})`);
    }
  }
  writeState({ pids: {} });
  return stopped;
}

async function startServices() {
  const state = readState();
  const pids = {};

  if (state.pids?.postgrest && isAlive(state.pids.postgrest)) {
    pids.postgrest = state.pids.postgrest;
    log(`postgrest already running (pid ${pids.postgrest})`);
  } else {
    if (!fs.existsSync(POSTGREST_EXE)) throw new Error(`PostgREST binary not found at ${POSTGREST_EXE}. Set TOGETHER_STACK_DIR.`);
    const configPath = writePostgrestConfig();
    const proc = spawnDetached('postgrest', POSTGREST_EXE, [configPath], {
      env: { PATH: `${PG_BIN};${process.env.PATH}` },
    });
    pids.postgrest = proc.pid;
    try {
      await waitFor('PostgREST', POSTGREST_PORT, 20000);
    } catch (error) {
      throw new Error(`${error.message}\n${tailLog(proc.logPath, 20)}`);
    }
    log(`postgrest started (pid ${proc.pid}) on ${POSTGREST_PORT}`);
  }

  if (state.pids?.['auth-emulator'] && isAlive(state.pids['auth-emulator'])) {
    pids['auth-emulator'] = state.pids['auth-emulator'];
    log(`auth emulator already running (pid ${pids['auth-emulator']})`);
  } else {
    const proc = spawnDetached('auth-emulator', process.execPath, [path.join(__dirname, 'auth-emulator.mjs')], {
      env: {
        AUTH_EMULATOR_PORT: String(AUTH_PORT),
        DATABASE_URL: ADMIN_DB_URL,
        JWT_SECRET: LOCAL_JWT_SECRET,
        SITE_URL,
      },
    });
    pids['auth-emulator'] = proc.pid;
    try {
      await waitFor('auth emulator', AUTH_PORT, 15000);
    } catch (error) {
      throw new Error(`${error.message}\n${tailLog(proc.logPath, 20)}`);
    }
    log(`auth emulator started (pid ${proc.pid}) on ${AUTH_PORT}`);
  }

  if (state.pids?.['s3-emulator'] && isAlive(state.pids['s3-emulator'])) {
    pids['s3-emulator'] = state.pids['s3-emulator'];
    log(`s3 emulator already running (pid ${pids['s3-emulator']})`);
  } else {
    const proc = spawnDetached('s3-emulator', process.execPath, [path.join(__dirname, 's3-emulator.mjs')], {
      env: {
        TOGETHER_STACK_DIR: STACK_DIR,
        S3_EMULATOR_PORT: String(S3_PORT),
        S3_EMULATOR_INTERNAL_PORT: String(S3_INTERNAL_PORT),
        S3_EMULATOR_DATA_DIR: S3_DATA_DIR,
        R2_BUCKET: envFileValue('R2_BUCKET', 'together-files'),
        R2_ACCESS_KEY_ID: envFileValue('R2_ACCESS_KEY_ID', 'together-local-s3'),
        R2_SECRET_ACCESS_KEY: envFileValue('R2_SECRET_ACCESS_KEY', 'together-local-s3-secret'),
      },
    });
    pids['s3-emulator'] = proc.pid;
    try {
      await waitFor('s3 emulator', S3_PORT, 15000);
    } catch (error) {
      throw new Error(`${error.message}\n${tailLog(proc.logPath, 20)}`);
    }
    log(`s3 emulator started (pid ${proc.pid}) on ${S3_PORT}`);
  }

  if (state.pids?.['storage-emulator'] && isAlive(state.pids['storage-emulator'])) {
    pids['storage-emulator'] = state.pids['storage-emulator'];
    log(`storage emulator already running (pid ${pids['storage-emulator']})`);
  } else {
    const proc = spawnDetached('storage-emulator', process.execPath, [path.join(__dirname, 'storage-emulator.mjs')], {
      env: {
        TOGETHER_STACK_DIR: STACK_DIR,
        STORAGE_EMULATOR_PORT: String(STORAGE_EMULATOR_PORT),
        STORAGE_EMULATOR_DATA_DIR: STORAGE_EMULATOR_DATA_DIR,
        // Emulator returns absolute signed-upload URLs via the gateway origin.
        PROXY_PORT: String(PROXY_PORT),
      },
    });
    pids['storage-emulator'] = proc.pid;
    try {
      await waitFor('storage emulator', STORAGE_EMULATOR_PORT, 15000);
    } catch (error) {
      throw new Error(`${error.message}\n${tailLog(proc.logPath, 20)}`);
    }
    log(`storage emulator started (pid ${proc.pid}) on ${STORAGE_EMULATOR_PORT}`);
  }

  if (state.pids?.proxy && isAlive(state.pids.proxy)) {
    pids.proxy = state.pids.proxy;
    log(`gateway proxy already running (pid ${pids.proxy})`);
  } else {
    const proc = spawnDetached('proxy', process.execPath, [path.join(__dirname, 'proxy.mjs')], {
      env: {
        PROXY_PORT: String(PROXY_PORT),
        AUTH_EMULATOR_PORT: String(AUTH_PORT),
        POSTGREST_PORT: String(POSTGREST_PORT),
      },
    });
    pids.proxy = proc.pid;
    try {
      await waitFor('gateway proxy', PROXY_PORT, 10000);
    } catch (error) {
      throw new Error(`${error.message}\n${tailLog(proc.logPath, 20)}`);
    }
    log(`gateway proxy started (pid ${proc.pid}) on ${PROXY_PORT}`);
  }

  writeState({ pids, updatedAt: new Date().toISOString() });
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

async function main() {
  const command = process.argv[2] || 'status';

  if (command === 'up') {
    const keepData = process.argv.includes('--keep');
    stopServices();
    await ensurePostgres();
    if (!keepData) {
      await resetDatabase();
      fs.rmSync(S3_DATA_DIR, { recursive: true, force: true });
      fs.rmSync(STORAGE_EMULATOR_DATA_DIR, { recursive: true, force: true });
      log('cleared local S3 and storage emulator data');
    }
    await startServices();
    log(`ready — Supabase URL for .env: http://127.0.0.1:${PROXY_PORT}`);
    log(`logs: ${LOG_DIR}`);
    return;
  }

  if (command === 'down') {
    const stopped = stopServices();
    log(stopped ? `stopped ${stopped} service(s). PostgreSQL was left running.` : 'nothing to stop.');
    return;
  }

  if (command === 'reset') {
    stopServices();
    await resetDatabase();
    fs.rmSync(S3_DATA_DIR, { recursive: true, force: true });
    fs.rmSync(STORAGE_EMULATOR_DATA_DIR, { recursive: true, force: true });
    await startServices();
    log('reset complete.');
    return;
  }

  if (command === 'status') {
    const checks = [
      ['PostgreSQL', PG_PORT],
      ['PostgREST', POSTGREST_PORT],
      ['auth emulator', AUTH_PORT],
      ['gateway proxy', PROXY_PORT],
      ['s3 emulator', S3_PORT],
      ['storage emulator', STORAGE_EMULATOR_PORT],
    ];
    for (const [label, port] of checks) {
      log(`${label.padEnd(15)} :${port} ${(await portOpen(port)) ? 'up' : 'down'}`);
    }
    return;
  }

  console.error(`Unknown command "${command}". Use: up | down | reset | status`);
  process.exitCode = 1;
}

main().catch((error) => {
  console.error('[stack] error:', error instanceof Error ? error.message : error);
  process.exit(1);
});
