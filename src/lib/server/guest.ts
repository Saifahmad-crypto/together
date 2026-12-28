import { randomBytes, randomUUID } from 'node:crypto';
import type { APIContext } from 'astro';
import type { User } from '@supabase/supabase-js';
import { FILES_ACCOUNT_QUOTA_BYTES, GUEST_MAX_ROOMS_CREATED, GUEST_MAX_ROOMS_JOINED, GUEST_SESSION_HOURS } from 'astro:env/server';
import { createAdminClient, createRequestClient } from './supabase';
import { ApiError } from './http';

function parsePositiveInt(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/** Configurable guest limits (see astro.config env schema). 0 = unlimited. */
export const GUEST_LIMITS = {
  sessionHours: Math.max(1, parsePositiveInt(GUEST_SESSION_HOURS, 24)),
  maxRoomsCreated: parsePositiveInt(GUEST_MAX_ROOMS_CREATED, 3),
  maxRoomsJoined: parsePositiveInt(GUEST_MAX_ROOMS_JOINED, 10),
  /** Per-IP creations per hour (route-level abuse guard). */
  createPerIpPerHour: 20,
} as const;

export function isGuestUser(user: User | null | undefined): boolean {
  if (!user) return false;
  const meta = user.user_metadata as { guest?: unknown } | undefined;
  return meta?.guest === true;
}

export interface GuestSessionInfo {
  valid: boolean;
  expired: boolean;
  revoked: boolean;
  expiresAt: string | null;
}

/**
 * Validate a guest identity against the server-side guest_sessions record.
 * A guest is a real Supabase auth user (metadata guest=true) whose session row
 * exists, is not revoked, and has not expired. Client-provided ids are never trusted:
 * the caller passes the already-verified auth user id from the session cookie.
 */
export async function getGuestSession(userId: string): Promise<GuestSessionInfo> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from('guest_sessions')
    .select('expires_at, revoked')
    .eq('guest_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error || !data) return { valid: false, expired: false, revoked: false, expiresAt: null };
  const expiresAt = data.expires_at as string;
  const revoked = Boolean(data.revoked);
  const expired = !revoked && new Date(expiresAt).getTime() <= Date.now();
  return { valid: !revoked && !expired, expired, revoked, expiresAt };
}

/**
 * Create a guest identity: a dedicated Supabase auth user (random email +
 * random password, metadata guest=true) signed in through the normal
 * cookie-based request client, plus a guest_sessions tracking row.
 * The password is never returned or stored in plaintext anywhere client-side.
 */
export async function createGuestSession(
  context: APIContext,
  displayName: string
): Promise<{ userId: string; displayName: string; expiresAt: string }> {
  const name = displayName.trim();
  const admin = createAdminClient();
  const email = `guest-${randomUUID()}@guest.together.local`;
  const password = randomBytes(32).toString('base64url');

  const { data: created, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { guest: true, display_name: name, full_name: name },
  });
  if (error || !created.user) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Could not start a guest session. Please try again.');
  }
  const userId = created.user.id;
  const expiresAt = new Date(Date.now() + GUEST_LIMITS.sessionHours * 3600_000).toISOString();

  const { error: insertError } = await admin.from('guest_sessions').insert({
    guest_id: userId,
    display_name: name,
    expires_at: expiresAt,
  });
  if (insertError) {
    // Roll back the orphan auth user so failed signups do not accumulate.
    await admin.auth.admin.deleteUser(userId).catch(() => undefined);
    throw new ApiError(500, 'STORAGE_ERROR', 'Could not start a guest session. Please try again.');
  }

  // M3: seed the guest-specific upload quota on the profile (created by the
  // auth trigger) from the configured account quota. reserve_upload
  // enforces it atomically; if this update fails the RPC falls back to the
  // same configured default, so failure here is logged, never fatal.
  const guestQuota = Number(FILES_ACCOUNT_QUOTA_BYTES) || 1024 * 1024 * 1024;
  const { error: quotaError } = await admin
    .from('profiles')
    .update({ guest_upload_quota_bytes: guestQuota })
    .eq('id', userId);
  if (quotaError) {
    console.warn('[guest] could not seed guest upload quota (RPC default still applies):', quotaError.message);
  }

  const supabase = createRequestClient(context.cookies, context.request.headers);
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Could not start a guest session. Please try again.');
  }
  context.locals.user = created.user;
  return { userId, displayName: name, expiresAt };
}

/** Revoke the current guest: mark the session revoked, delete the auth user, sign out. */
export async function revokeGuestSession(context: APIContext, user: User): Promise<void> {
  const admin = createAdminClient();
  await admin
    .from('guest_sessions')
    .update({ revoked: true, revoked_at: new Date().toISOString() })
    .eq('guest_id', user.id);
  const supabase = createRequestClient(context.cookies, context.request.headers);
  await supabase.auth.signOut().catch(() => undefined);
  await admin.auth.admin.deleteUser(user.id).catch(() => undefined);
  context.locals.user = null;
}

async function guestCounter(userId: string, column: 'guest_rooms_created' | 'guest_rooms_joined'): Promise<number> {
  const admin = createAdminClient();
  const { data, error } = await admin.from('profiles').select(column).eq('id', userId).maybeSingle();
  if (error || !data) {
    // Fail closed: guest limits gate create/join, so an unreadable counter
    // must deny rather than silently allow unlimited guest rooms.
    console.error('[guest] counter read failed', { column, code: error?.code ?? 'NO_ROW' });
    throw new ApiError(500, 'STORAGE_ERROR', 'Could not verify guest limits. Please try again.');
  }
  return Number((data as Record<string, unknown>)[column] ?? 0);
}

async function bumpGuestCounter(userId: string, column: 'guest_rooms_created' | 'guest_rooms_joined'): Promise<void> {
  const admin = createAdminClient();
  const current = await guestCounter(userId, column);
  const { error } = await admin.from('profiles').update({ [column]: current + 1 }).eq('id', userId);
  if (error) {
    // The room action already succeeded, so surface loudly in logs (never
    // silently) without misreporting the completed action as failed. The
    // read-side gate above remains fail-closed on the next attempt.
    console.error('[guest] counter update failed', { column, code: error.code, message: error.message });
  }
}

/** Enforce guest room-creation limit. No-op for registered users / when unlimited. */
export async function assertGuestCanCreateRoom(user: User): Promise<void> {
  if (!isGuestUser(user) || GUEST_LIMITS.maxRoomsCreated === 0) return;
  const used = await guestCounter(user.id, 'guest_rooms_created');
  if (used >= GUEST_LIMITS.maxRoomsCreated) {
    throw new ApiError(
      403,
      'DELETE_FORBIDDEN',
      `Guests can create up to ${GUEST_LIMITS.maxRoomsCreated} rooms. Create a free account to make more — your rooms come with you.`
    );
  }
}

export async function noteGuestRoomCreated(user: User): Promise<void> {
  if (isGuestUser(user)) await bumpGuestCounter(user.id, 'guest_rooms_created');
}

/** Enforce guest room-join limit. */
export async function assertGuestCanJoinRoom(user: User): Promise<void> {
  if (!isGuestUser(user) || GUEST_LIMITS.maxRoomsJoined === 0) return;
  const used = await guestCounter(user.id, 'guest_rooms_joined');
  if (used >= GUEST_LIMITS.maxRoomsJoined) {
    throw new ApiError(
      403,
      'DELETE_FORBIDDEN',
      `Guests can join up to ${GUEST_LIMITS.maxRoomsJoined} rooms. Create a free account to join more.`
    );
  }
}

export async function noteGuestRoomJoined(user: User): Promise<void> {
  if (isGuestUser(user)) await bumpGuestCounter(user.id, 'guest_rooms_joined');
}
