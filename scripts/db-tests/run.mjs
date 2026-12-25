#!/usr/bin/env node
/**
 * Runs supabase/tests/rls_test.sql against a Postgres database that has the
 * migrations in supabase/migrations applied.
 *
 *   npm run test:db
 *
 * Connection: LOCAL_DB_URL, or DATABASE_URL, or the local test stack default
 * (postgres://postgres@127.0.0.1:5499/together — see scripts/dev-stack).
 *
 * The SQL suite runs inside one transaction and rolls back at the end, so it
 * leaves no data behind. It impersonates the anon / authenticated /
 * service_role roles exactly like PostgREST does (SET LOCAL ROLE +
 * request.jwt.claims), so it tests the real policy behaviour.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const sqlPath = path.join(root, 'supabase', 'tests', 'rls_test.sql');
const connectionString = process.env.LOCAL_DB_URL || process.env.DATABASE_URL || 'postgres://postgres@127.0.0.1:5499/together';

const raw = await readFile(sqlPath, 'utf8');
// psql meta-commands (e.g. \set ON_ERROR_STOP 1) are not SQL; the pg driver
// stops on the first error anyway.
const sql = raw
  .split(/\r?\n/)
  .filter((line) => !/^\s*\\/.test(line))
  .join('\n');

const client = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
client.on('notice', (notice) => {
  if (notice.message) console.log(`  · ${notice.message}`);
});

try {
  await client.connect();
} catch (error) {
  console.error(`Could not connect to ${connectionString}.`);
  console.error('Is the database up? Start the local stack first:  node scripts/dev-stack/stack.mjs up');
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

const started = Date.now();
try {
  const result = await client.query(sql);
  const results = Array.isArray(result) ? result : [result];
  let passed = false;
  for (const entry of results) {
    for (const row of entry.rows ?? []) {
      const text = Object.values(row).join(' ');
      console.log(text);
      if (/ALL RLS & INTEGRITY TESTS PASSED/.test(text)) passed = true;
    }
  }
  if (!passed) {
    console.error('\nDATABASE SUITE FINISHED WITHOUT THE PASS MARKER — treat as a failure.');
    await client.end().catch(() => undefined);
    process.exit(1);
  }
  console.log(`\nDatabase suite finished in ${Date.now() - started} ms (all changes rolled back).`);
  await client.end();
  process.exit(0);
} catch (error) {
  console.error('\nDATABASE SUITE FAILED');
  console.error(error instanceof Error ? error.message : error);
  await client.end().catch(() => undefined);
  process.exit(1);
}
