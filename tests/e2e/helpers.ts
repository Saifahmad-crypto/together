import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  expect,
  request as playwrightRequest,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import pg from 'pg';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
try {
  process.loadEnvFile(path.join(ROOT, '.env'));
} catch {
  /* environment variables may already be set */
}

export const BASE_URL = process.env.E2E_BASE_URL || 'http://localhost:4321';
export const GATEWAY_URL = process.env.E2E_GATEWAY_URL || 'http://127.0.0.1:54321';
export const ANON_KEY = process.env.PUBLIC_SUPABASE_ANON_KEY || '';
export const DB_URL = process.env.LOCAL_DB_URL || 'postgres://postgres@127.0.0.1:5499/together';
export const SCREENSHOT_DIR = path.join(ROOT, 'test-results', 'screenshots');

// ---------------------------------------------------------------------------
// Local stack helpers (auth emulator test endpoints + direct SQL)
// ---------------------------------------------------------------------------

export async function assertLocalStackIsUp(): Promise<void> {
  let ok = false;
  try {
    const res = await fetch(`${GATEWAY_URL}/__health`);
    ok = res.ok;
  } catch {
    ok = false;
  }
  if (!ok) {
    throw new Error(
      `The local test stack is not running at ${GATEWAY_URL}. Start it with "node scripts/dev-stack/stack.mjs up" (npm run test:e2e does this for you).`,
    );
  }
}

/** Wipes users, rooms, members, invitations, activity, rate limits and the emulated outbox. */
export async function resetLocalTestData(): Promise<void> {
  const res = await fetch(`${GATEWAY_URL}/auth/v1/__test/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`Could not reset local test data: ${res.status} ${await res.text()}`);
}

/** Resets the Supabase Storage emulator data (removes all objects). */
export async function resetStorageEmulator(): Promise<void> {
  try {
    const res = await fetch(`http://127.0.0.1:${Number(process.env.STORAGE_EMULATOR_PORT || 19002)}/object/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Prefix form understood by the emulator: "<bucket>/rooms" clears all
      // room objects (keys are rooms/<roomId>/<fileId>).
      body: JSON.stringify({ prefixes: [`${process.env.R2_BUCKET || 'together-files'}/rooms`] }),
    });
    if (!res.ok) console.warn(`Storage emulator reset returned ${res.status}`);
  } catch {
    // Ignored — the emulator may not be running.
  }
}

let pool: pg.Pool | null = null;
function db(): pg.Pool {
  if (!pool) pool = new pg.Pool({ connectionString: DB_URL, max: 4 });
  return pool;
}

export async function dbQuery<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await db().query(sql, params);
  return result.rows as T[];
}

export async function closeDb(): Promise<void> {
  if (pool) {
    const current = pool;
    pool = null;
    await current.end();
  }
}

export interface TestUser {
  email: string;
  password: string;
  name: string;
}

let userCounter = 0;

export function makeUser(prefix: string, name?: string): TestUser {
  userCounter += 1;
  const tag = `${Date.now().toString(36)}${userCounter}${Math.random().toString(36).slice(2, 6)}`;
  const capitalised = prefix.charAt(0).toUpperCase() + prefix.slice(1);
  return {
    email: `${prefix}.${tag}@example.com`,
    password: 'Together123',
    name: name ?? `${capitalised} Tester`,
  };
}

// ---------------------------------------------------------------------------
// Supabase Auth through the local gateway (same HTTP API the browser uses)
// ---------------------------------------------------------------------------

async function gateway(): Promise<APIRequestContext> {
  return playwrightRequest.newContext({ baseURL: GATEWAY_URL, extraHTTPHeaders: { apikey: ANON_KEY } });
}

export interface OutboxMessage {
  id: number;
  email: string;
  template: 'signup' | 'recovery' | string;
  action_link: string;
  token_hash: string;
  created_at: string;
}

export async function outbox(email: string, template?: string, consume = true): Promise<OutboxMessage[]> {
  const context = await gateway();
  try {
    const params: Record<string, string> = { email, consume: consume ? '1' : '0' };
    if (template) params.template = template;
    const res = await context.get('/auth/v1/__test/outbox', { params });
    expect(res.status(), await res.text()).toBe(200);
    return ((await res.json()) as { messages: OutboxMessage[] }).messages;
  } finally {
    await context.dispose();
  }
}

/** The newest email action link for an address (removed from the outbox when consume=true). */
export async function actionLink(email: string, template: 'signup' | 'recovery' = 'signup', consume = true): Promise<string> {
  const messages = await outbox(email, template, consume);
  const last = messages.at(-1);
  if (!last) throw new Error(`No "${template}" email found in the outbox for ${email}`);
  return last.action_link;
}

/** Creates an unverified email/password account via the Auth API. */
export async function apiSignup(user: TestUser): Promise<{ id: string }> {
  const context = await gateway();
  try {
    const res = await context.post('/auth/v1/signup', {
      params: { redirect_to: `${BASE_URL}/auth/callback?next=%2Fdashboard` },
      data: { email: user.email, password: user.password, data: { display_name: user.name, full_name: user.name } },
    });
    expect(res.status(), `signup ${user.email}: ${await res.text()}`).toBe(200);
    return (await res.json()) as { id: string };
  } finally {
    await context.dispose();
  }
}

export interface PasswordSession {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string };
}

export async function apiLogin(email: string, password: string): Promise<PasswordSession> {
  const context = await gateway();
  try {
    const res = await context.post('/auth/v1/token', { params: { grant_type: 'password' }, data: { email, password } });
    if (res.status() !== 200) throw new Error(`API login failed for ${email}: ${res.status()} ${await res.text()}`);
    return (await res.json()) as PasswordSession;
  } finally {
    await context.dispose();
  }
}

export async function apiRequestPasswordReset(email: string): Promise<void> {
  const context = await gateway();
  try {
    const res = await context.post('/auth/v1/recover', {
      params: { redirect_to: `${BASE_URL}/auth/callback?next=%2Freset-password` },
      data: { email },
    });
    expect(res.status(), await res.text()).toBe(200);
  } finally {
    await context.dispose();
  }
}

// ---------------------------------------------------------------------------
// Browser convenience
// ---------------------------------------------------------------------------

/**
 * Resolves once every client island on the page has hydrated (Astro removes
 * the `ssr` attribute from <astro-island> when hydration completes). Waiting
 * for this before typing avoids filling a React-controlled input before its
 * onChange handler is attached.
 */
export async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(() => document.querySelectorAll('astro-island[ssr]').length === 0, undefined, {
    timeout: 25_000,
  });
}

/** Navigates to a URL and waits until the interactive islands on it are live. */
export async function gotoHydrated(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await waitForHydration(page);
}

/**
 * Creates a verified account (Auth API + emulated email link opened in a real
 * browser context, so the app's own /auth/callback sets the session cookies)
 * and returns the signed-in page.
 */
export async function newSignedInPage(
  browser: Browser,
  user: TestUser,
  options: { contextOptions?: Parameters<Browser['newContext']>[0]; goto?: string } = {},
): Promise<{ context: BrowserContext; page: Page }> {
  await apiSignup(user);
  const link = await actionLink(user.email, 'signup');
  const context = await browser.newContext({ baseURL: BASE_URL, ...(options.contextOptions ?? {}) });
  const page = await context.newPage();
  await page.goto(link);
  await expect(page).toHaveURL(/\/dashboard(\?.*)?$/);
  await waitForHydration(page);
  if (options.goto) await gotoHydrated(page, options.goto);
  return { context, page };
}

export async function uiLogin(page: Page, email: string, password: string): Promise<void> {
  await gotoHydrated(page, '/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/** Fills the signup form and submits it; leaves the page on the "Check your inbox" state. */
export async function submitSignupForm(page: Page, user: TestUser): Promise<void> {
  await gotoHydrated(page, '/signup');
  await page.getByLabel('Display name', { exact: true }).fill(user.name);
  await page.getByLabel('Email', { exact: true }).fill(user.email);
  await page.getByLabel('Password', { exact: true }).fill(user.password);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible();
}

/** Clicks the sidebar's sign-out button (desktop viewport) and waits for the landing page. */
export async function signOutViaSidebar(page: Page): Promise<void> {
  await page.locator('aside').getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/$/);
}

export interface InvitationInfo {
  id: string;
  label: string | null;
  email: string | null;
  url: string;
  expiresAt: string | null;
  maxUses: number | null;
  useCount: number;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'exhausted' | 'revoked';
}

export interface CreatedRoom {
  room: {
    id: string;
    code: string;
    name: string;
    description: string | null;
    role: string;
    isOwner: boolean;
    memberCount: number;
  };
  invitation: InvitationInfo;
}

/** Creates a room through the owner's authenticated API context. */
export async function createRoomViaApi(ownerRequest: APIRequestContext, name: string, description: string | null = null): Promise<CreatedRoom> {
  const res = await ownerRequest.post('/api/rooms', { data: { name, description } });
  const text = await res.text();
  expect(res.status(), text).toBe(201);
  return (JSON.parse(text) as { data: CreatedRoom }).data;
}

export async function createInvitationViaApi(
  ownerRequest: APIRequestContext,
  roomId: string,
  input: { label?: string | null; email?: string | null; expiresInHours?: number | null; maxUses?: number | null },
): Promise<InvitationInfo> {
  const res = await ownerRequest.post(`/api/rooms/${roomId}/invitations`, {
    data: {
      label: input.label ?? null,
      email: input.email ?? null,
      expiresInHours: input.expiresInHours === undefined ? 168 : input.expiresInHours,
      maxUses: input.maxUses ?? null,
    },
  });
  const text = await res.text();
  expect(res.status(), text).toBe(201);
  return (JSON.parse(text) as { data: InvitationInfo }).data;
}

export async function apiError(res: APIResponse): Promise<{ status: number; code: string; message: string; details?: Record<string, unknown> }> {
  const body = (await res.json()) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } };
  return {
    status: res.status(),
    code: body.error?.code ?? '',
    message: body.error?.message ?? '',
    details: body.error?.details,
  };
}

export function roomIdFromUrl(url: string): string {
  const match = /\/rooms\/([0-9a-f-]{36})/.exec(url);
  if (!match) throw new Error(`No room id in URL: ${url}`);
  return match[1];
}

/** Token from an invitation URL like http://localhost:4321/join?invite=<token>. */
export function inviteTokenFromUrl(url: string): string {
  const parsed = new URL(url);
  const token = parsed.searchParams.get('invite');
  if (!token) throw new Error(`No invite token in URL: ${url}`);
  return token;
}

export { expect };
