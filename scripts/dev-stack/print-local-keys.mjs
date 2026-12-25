#!/usr/bin/env node
/**
 * Prints local anon / service_role JWTs signed with the local test secret.
 * Use these values in `.env` when running against scripts/dev-stack (the
 * stack and PostgREST verify JWTs with the same secret).
 *
 *   node scripts/dev-stack/print-local-keys.mjs
 *
 * Test-only — never use these keys or the default secret for anything real.
 */
import crypto from 'node:crypto';

const secret = process.env.LOCAL_JWT_SECRET || 'together-local-dev-jwt-secret-change-me-0123456789';
const iat = Math.floor(Date.now() / 1000);
const exp = iat + 315_360_000; // ~10 years

function sign(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

console.log('PUBLIC_SUPABASE_URL=http://127.0.0.1:54321');
console.log(`PUBLIC_SUPABASE_ANON_KEY=${sign({ role: 'anon', iss: 'together-local', iat, exp })}`);
console.log(`SUPABASE_SERVICE_ROLE_KEY=${sign({ role: 'service_role', iss: 'together-local', iat, exp })}`);
