import type { SupabaseClient, User } from '@supabase/supabase-js';
import { PUBLIC_SITE_URL } from 'astro:env/client';
import { INVITE_TOKEN_SECRET } from 'astro:env/server';
import { ApiError, getSiteOrigin } from './http';
import { enforceRateLimits, RATE_LIMITS } from './rate-limit';
import { getActorName, getOrCreateProfileRow, getProfile, isEmailVerified, mapProfileSummary } from './profiles';
import {
  deriveInviteToken,
  generateRoomCode,
  isInviteTokenShape,
  isValidRoomCodeShape,
  newInvitationIdentity,
  normalizeRoomCode,
  sha256Hex,
} from '../rooms/tokens';
import type {
  ActivityItem,
  ActivityType,
  AvatarColor,
  CreatedRoomResult,
  DashboardData,
  InvitationInfo,
  InvitationStatus,
  JoinResult,
  MyRoomsData,
  RoomDetail,
  RoomMemberInfo,
  RoomPreview,
  RoomRole,
  RoomSummary,
} from '../types';

// ---------------------------------------------------------------------------
// Constants & row shapes
// ---------------------------------------------------------------------------

const ROOM_ACCESS_ERROR = 'This room doesn’t exist or you don’t have access to it.';
const INVITE_INVALID_MESSAGE =
  'This invitation link isn’t valid. Check that you copied the whole link, or ask the room owner for a new one.';
const DEFAULT_ROOM_LINK_HOURS = 168; // 7 days

const ROOM_COLUMNS =
  'id, code, name, description, owner_id, is_private, storage_quota_bytes, created_at, updated_at, owner:profiles!rooms_owner_id_fkey (id, display_name, avatar_url, avatar_color)';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface ProfileEmbed {
  id: string;
  display_name: string;
  avatar_url: string | null;
  avatar_color: AvatarColor;
}

interface RoomRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  owner_id: string;
  is_private: boolean;
  storage_quota_bytes?: number | string | null;
  created_at: string;
  updated_at: string;
  owner: ProfileEmbed;
}

interface MembershipRow {
  role: RoomRole;
  joined_at: string;
  last_accessed_at: string | null;
}

interface InvitationRow {
  id: string;
  room_id: string;
  created_by: string;
  nonce: string;
  email: string | null;
  label: string | null;
  expires_at: string | null;
  max_uses: number | null;
  use_count: number;
  revoked_at: string | null;
  created_at: string;
  last_used_at: string | null;
  room?: RoomRow | null;
}

interface ActivityRow {
  id: number | string;
  type: ActivityType;
  actor_name: string;
  room_id: string;
  detail: Record<string, unknown> | null;
  created_at: string;
  room?: { name: string } | null;
}

export type JoinTarget = { kind: 'code'; code: string } | { kind: 'invite'; token: string };

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function isUniqueViolation(error: { code?: string } | null | undefined): boolean {
  return error?.code === '23505';
}

/** "someone@example.com" → "s•••@example.com" (never reveal a full address to a non-owner). */
export function maskEmail(email: string): string {
  const [local, domain] = email.split('@');
  if (!local || !domain) return '•••';
  return `${local.slice(0, 1)}•••@${domain}`;
}

export function invitationState(invitation: Pick<InvitationRow, 'revoked_at' | 'expires_at' | 'max_uses' | 'use_count'>, now = Date.now()): InvitationStatus {
  if (invitation.revoked_at) return 'revoked';
  if (invitation.expires_at && new Date(invitation.expires_at).getTime() <= now) return 'expired';
  if (invitation.max_uses !== null && invitation.use_count >= invitation.max_uses) return 'exhausted';
  return 'active';
}

function buildInvitationUrl(id: string, nonce: string, origin: string): string {
  const token = deriveInviteToken(id, nonce, INVITE_TOKEN_SECRET);
  return `${origin}/join?invite=${token}`;
}

function mapInvitation(row: InvitationRow, origin: string): InvitationInfo {
  return {
    id: row.id,
    label: row.label,
    email: row.email,
    url: buildInvitationUrl(row.id, row.nonce, origin),
    expiresAt: row.expires_at,
    maxUses: row.max_uses,
    useCount: row.use_count,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    status: invitationState(row),
  };
}

function mapActivity(row: ActivityRow, roomName: string | null): ActivityItem {
  return {
    id: String(row.id),
    type: row.type,
    actorName: row.actor_name || 'Member',
    roomId: row.room_id,
    roomName: roomName ?? row.room?.name ?? null,
    detail: row.detail ?? {},
    createdAt: row.created_at,
  };
}

function mapRoomSummary(room: RoomRow, role: RoomRole, joinedAt: string, lastAccessedAt: string | null, memberCount: number): RoomSummary {
  return {
    id: room.id,
    code: room.code,
    name: room.name,
    description: room.description,
    role,
    isOwner: role === 'owner',
    memberCount,
    owner: mapProfileSummary(room.owner),
    createdAt: room.created_at,
    joinedAt,
    lastAccessedAt,
  };
}

/** Room activity is a secondary concern — never fail the main operation over it. */
async function logActivity(
  admin: SupabaseClient,
  entry: {
    roomId: string;
    actorId: string;
    actorName: string;
    type: ActivityType;
    detail?: Record<string, unknown>;
  },
): Promise<void> {
  const { error } = await admin.from('room_activity').insert({
    room_id: entry.roomId,
    actor_id: entry.actorId,
    actor_name: entry.actorName,
    type: entry.type,
    detail: entry.detail ?? {},
  });
  if (error) console.warn('[activity] failed to record event:', entry.type, error.message);
}

async function getMembership(admin: SupabaseClient, roomId: string, userId: string): Promise<MembershipRow | null> {
  const { data, error } = await admin
    .from('room_members')
    .select('role, joined_at, last_accessed_at')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return (data as MembershipRow | null) ?? null;
}

async function countMembers(admin: SupabaseClient, roomId: string): Promise<number> {
  const { count, error } = await admin
    .from('room_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('room_id', roomId);
  if (error) throw error;
  return count ?? 0;
}

/** Marks a room as recently opened by this member (drives "Recent Rooms"). */
async function touchMembership(admin: SupabaseClient, roomId: string, userId: string): Promise<void> {
  const { error } = await admin
    .from('room_members')
    .update({ last_accessed_at: new Date().toISOString() })
    .eq('room_id', roomId)
    .eq('user_id', userId);
  if (error) console.warn('[rooms] could not update last_accessed_at:', error.message);
}

async function findRoomByCode(admin: SupabaseClient, code: string): Promise<RoomRow | null> {
  const { data, error } = await admin.from('rooms').select(ROOM_COLUMNS).eq('code', code).maybeSingle();
  if (error) throw error;
  return (data as RoomRow | null) ?? null;
}

async function findRoomById(admin: SupabaseClient, roomId: string): Promise<RoomRow | null> {
  if (!UUID_RE.test(roomId)) return null;
  const { data, error } = await admin.from('rooms').select(ROOM_COLUMNS).eq('id', roomId).maybeSingle();
  if (error) throw error;
  return (data as RoomRow | null) ?? null;
}

async function findInvitationByToken(admin: SupabaseClient, token: string): Promise<InvitationRow | null> {
  const { data, error } = await admin
    .from('room_invitations')
    .select(
      `id, room_id, created_by, nonce, email, label, expires_at, max_uses, use_count, revoked_at, created_at, last_used_at, room:rooms!room_invitations_room_id_fkey (${ROOM_COLUMNS})`,
    )
    .eq('token_hash', sha256Hex(token))
    .maybeSingle();
  if (error) throw error;
  return (data as InvitationRow | null) ?? null;
}

// ---------------------------------------------------------------------------
// Rate limiting for room-code / invitation validation
// ---------------------------------------------------------------------------

async function enforceTargetRateLimit(
  admin: SupabaseClient,
  userId: string,
  ip: string,
  target: JoinTarget,
  mode: 'preview' | 'join',
): Promise<void> {
  const checks =
    mode === 'preview'
      ? target.kind === 'code'
        ? [
            { key: `room_preview:code:u:${userId}`, rule: RATE_LIMITS.roomCodePreviewPerUser },
            { key: `room_preview:code:ip:${ip}`, rule: RATE_LIMITS.roomCodePreviewPerIp },
          ]
        : [
            { key: `room_preview:invite:u:${userId}`, rule: RATE_LIMITS.invitePreviewPerUser },
            { key: `room_preview:invite:ip:${ip}`, rule: RATE_LIMITS.invitePreviewPerIp },
          ]
      : [
          { key: `room_join:u:${userId}`, rule: RATE_LIMITS.roomJoinPerUser },
          { key: `room_join:ip:${ip}`, rule: RATE_LIMITS.roomJoinPerIp },
        ];
  await enforceRateLimits(admin, checks);
}

// ---------------------------------------------------------------------------
// Reading rooms
// ---------------------------------------------------------------------------

async function listRoomsForUser(
  admin: SupabaseClient,
  userId: string,
): Promise<{ owned: RoomSummary[]; joined: RoomSummary[]; recent: RoomSummary[] }> {
  const { data: memberships, error } = await admin
    .from('room_members')
    .select(
      `role, joined_at, last_accessed_at, room:rooms!room_members_room_id_fkey (${ROOM_COLUMNS})`,
    )
    .eq('user_id', userId)
    .order('joined_at', { ascending: false });
  if (error) throw error;

  const rows = (memberships ?? []) as unknown as Array<{
    role: RoomRole;
    joined_at: string;
    last_accessed_at: string | null;
    room: RoomRow | null;
  }>;
  const valid = rows.filter((row): row is typeof row & { room: RoomRow } => Boolean(row.room));
  if (valid.length === 0) return { owned: [], joined: [], recent: [] };

  const roomIds = valid.map((row) => row.room.id);
  const { data: memberRows, error: countError } = await admin
    .from('room_members')
    .select('room_id')
    .in('room_id', roomIds);
  if (countError) throw countError;
  const counts = new Map<string, number>();
  for (const row of (memberRows ?? []) as Array<{ room_id: string }>) {
    counts.set(row.room_id, (counts.get(row.room_id) ?? 0) + 1);
  }

  const summaries = valid.map((row) =>
    mapRoomSummary(row.room, row.role, row.joined_at, row.last_accessed_at, counts.get(row.room.id) ?? 1),
  );
  const owned = summaries.filter((room) => room.isOwner);
  const joined = summaries.filter((room) => !room.isOwner);
  const recent = summaries
    .filter((room) => room.lastAccessedAt !== null)
    .sort((a, b) => new Date(b.lastAccessedAt as string).getTime() - new Date(a.lastAccessedAt as string).getTime())
    .slice(0, 4);

  return { owned, joined, recent };
}

export async function getMyRooms(admin: SupabaseClient, userId: string): Promise<MyRoomsData> {
  const { owned, joined } = await listRoomsForUser(admin, userId);
  return { owned, joined };
}

async function listActivityForUser(admin: SupabaseClient, userId: string, limit: number): Promise<ActivityItem[]> {
  const { data: memberships, error: membershipError } = await admin
    .from('room_members')
    .select('room_id')
    .eq('user_id', userId);
  if (membershipError) throw membershipError;
  const roomIds = ((memberships ?? []) as Array<{ room_id: string }>).map((row) => row.room_id);
  if (roomIds.length === 0) return [];

  const { data, error } = await admin
    .from('room_activity')
    .select('id, type, actor_name, room_id, detail, created_at, room:rooms!room_activity_room_id_fkey (name)')
    .in('room_id', roomIds)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return ((data ?? []) as unknown as ActivityRow[]).map((row) => mapActivity(row, null));
}

export async function getDashboard(admin: SupabaseClient, user: User): Promise<DashboardData> {
  const [profile, rooms, activity] = await Promise.all([
    getProfile(admin, user),
    listRoomsForUser(admin, user.id),
    listActivityForUser(admin, user.id, 8),
  ]);
  return {
    profile,
    rooms,
    activity,
    stats: {
      total: rooms.owned.length + rooms.joined.length,
      owned: rooms.owned.length,
      shared: rooms.joined.length,
    },
  };
}

export async function getRoomDetail(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  origin: string,
): Promise<RoomDetail> {
  if (!UUID_RE.test(roomId)) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);

  const membership = await getMembership(admin, roomId, user.id);
  if (!membership) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);

  const room = await findRoomById(admin, roomId);
  if (!room) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);

  const [memberResult, activityResult, invitationResult] = await Promise.all([
    admin
      .from('room_members')
      .select('role, joined_at, user_id, profile:profiles!room_members_user_id_fkey (id, display_name, avatar_url, avatar_color)')
      .eq('room_id', roomId)
      .order('joined_at', { ascending: true }),
    admin
      .from('room_activity')
      .select('id, type, actor_name, room_id, detail, created_at')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(12),
    membership.role === 'owner'
      ? admin
          .from('room_invitations')
          .select('id, room_id, created_by, nonce, email, label, expires_at, max_uses, use_count, revoked_at, created_at, last_used_at')
          .eq('room_id', roomId)
          .order('created_at', { ascending: false })
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (memberResult.error) throw memberResult.error;
  if (activityResult.error) throw activityResult.error;
  if (invitationResult.error) throw invitationResult.error;

  const members: RoomMemberInfo[] = (
    (memberResult.data ?? []) as unknown as Array<{
      role: RoomRole;
      joined_at: string;
      user_id: string;
      profile: ProfileEmbed | null;
    }>
  )
    .filter((row) => row.profile !== null)
    .map((row) => ({
      ...mapProfileSummary(row.profile as ProfileEmbed),
      role: row.role,
      joinedAt: row.joined_at,
      isYou: row.user_id === user.id,
    }));

  const activity = ((activityResult.data ?? []) as ActivityRow[]).map((row) => mapActivity(row, room.name));
  const invitations =
    membership.role === 'owner'
      ? ((invitationResult.data ?? []) as InvitationRow[]).map((row) => mapInvitation(row, origin))
      : null;

  await touchMembership(admin, roomId, user.id);

  return {
    id: room.id,
    code: room.code,
    name: room.name,
    description: room.description,
    role: membership.role,
    isOwner: membership.role === 'owner',
    owner: mapProfileSummary(room.owner),
    memberCount: members.length,
    storageQuotaBytes: room.storage_quota_bytes === null || room.storage_quota_bytes === undefined ? null : Number(room.storage_quota_bytes),
    createdAt: room.created_at,
    updatedAt: room.updated_at,
    joinedAt: membership.joined_at,
    members,
    invitations,
    activity,
  };
}

// ---------------------------------------------------------------------------
// Creating rooms
// ---------------------------------------------------------------------------

interface CreateInvitationParams {
  roomId: string;
  userId: string;
  label: string | null;
  email: string | null;
  expiresInHours: number | null;
  maxUses: number | null;
  origin: string;
  actorName: string;
  logActivity: boolean;
}

async function insertInvitation(admin: SupabaseClient, params: CreateInvitationParams): Promise<InvitationInfo> {
  const { id, nonce } = newInvitationIdentity();
  const token = deriveInviteToken(id, nonce, INVITE_TOKEN_SECRET);
  const tokenHash = sha256Hex(token);
  const expiresAt =
    params.expiresInHours === null ? null : new Date(Date.now() + params.expiresInHours * 3_600_000).toISOString();

  const { data, error } = await admin
    .from('room_invitations')
    .insert({
      id,
      room_id: params.roomId,
      created_by: params.userId,
      nonce,
      token_hash: tokenHash,
      label: params.label,
      email: params.email,
      expires_at: expiresAt,
      max_uses: params.maxUses,
    })
    .select('id, room_id, created_by, nonce, email, label, expires_at, max_uses, use_count, revoked_at, created_at, last_used_at')
    .single();
  if (error) throw error;

  if (params.logActivity) {
    await logActivity(admin, {
      roomId: params.roomId,
      actorId: params.userId,
      actorName: params.actorName,
      type: 'invite_created',
      detail: {
        label: params.label,
        emailRestricted: Boolean(params.email),
        expiresAt,
        maxUses: params.maxUses,
      },
    });
  }

  return mapInvitation(data as InvitationRow, params.origin);
}

export async function createRoom(
  admin: SupabaseClient,
  user: User,
  input: { name: string; description: string | null },
  request: Request,
): Promise<CreatedRoomResult> {
  await enforceRateLimits(admin, [{ key: `room_create:u:${user.id}`, rule: RATE_LIMITS.roomCreatePerUser }]);

  const origin = getSiteOrigin(request, PUBLIC_SITE_URL);
  const actorName = await getActorName(admin, user);
  const name = input.name.trim();
  const description = input.description?.trim() ? input.description.trim() : null;

  // Generate the code server-side with a CSPRNG; retry only on the
  // (astronomically unlikely) event of a collision with an existing room.
  let room: RoomRow | null = null;
  for (let attempt = 0; attempt < 6 && room === null; attempt += 1) {
    const code = generateRoomCode();
    const { data, error } = await admin
      .from('rooms')
      .insert({ code, name, description, owner_id: user.id, is_private: true })
      .select(ROOM_COLUMNS)
      .single();
    if (!error && data) {
      room = data as unknown as RoomRow;
      break;
    }
    if (isUniqueViolation(error)) continue;
    throw error ?? new Error('room insert returned no row');
  }
  if (!room) {
    throw new ApiError(500, 'INTERNAL_ERROR', 'We couldn’t allocate a room code right now. Please try again.');
  }

  let invitation: InvitationInfo;
  try {
    invitation = await insertInvitation(admin, {
      roomId: room.id,
      userId: user.id,
      label: 'Room link',
      email: null,
      expiresInHours: DEFAULT_ROOM_LINK_HOURS,
      maxUses: null,
      origin,
      actorName,
      logActivity: false,
    });
  } catch (error) {
    // Do not leave a half-created room behind if the default invite fails.
    await admin.from('rooms').delete().eq('id', room.id).eq('owner_id', user.id);
    throw error;
  }

  await logActivity(admin, {
    roomId: room.id,
    actorId: user.id,
    actorName,
    type: 'room_created',
    detail: { name },
  });

  // Notify the owner that their room was created
  await admin.rpc('notify_insert', {
    p_recipient_id: user.id,
    p_type: 'system',
    p_title: 'Room created',
    p_description: `Your room "${name}" has been created.`,
    p_room_id: room.id,
    p_user_id: user.id,
    p_related_id: null,
  });

  const membership = await getMembership(admin, room.id, user.id);
  const summary = mapRoomSummary(room, 'owner', membership?.joined_at ?? room.created_at, null, 1);
  return { room: summary, invitation };
}

export async function updateRoom(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  input: { name?: string; description?: string | null; storageQuotaBytes?: number | null },
): Promise<{ id: string; name: string; description: string | null; storageQuotaBytes?: number | null }> {
  const room = await findRoomById(admin, roomId);
  if (!room) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  if (room.owner_id !== user.id) {
    throw new ApiError(403, 'NOT_ROOM_OWNER', 'Only the room owner can edit the room’s details.');
  }
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = input.name.trim();
  if (input.description !== undefined) patch.description = input.description?.trim() ? input.description.trim() : null;
  if (input.storageQuotaBytes !== undefined) patch.storage_quota_bytes = input.storageQuotaBytes;

  const { data, error } = await admin
    .from('rooms')
    .update(patch)
    .eq('id', roomId)
    .eq('owner_id', user.id)
    .select('id, name, description, storage_quota_bytes')
    .single();
  if (error) throw error;
  const row = data as { id: string; name: string; description: string | null; storage_quota_bytes: number | string | null };
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    storageQuotaBytes: row.storage_quota_bytes === null || row.storage_quota_bytes === undefined ? null : Number(row.storage_quota_bytes),
  };
}

// ---------------------------------------------------------------------------
// Previewing & joining (the security-critical paths)
// ---------------------------------------------------------------------------

function assertInviteRedeemable(invitation: InvitationRow, user: User): void {
  const state = invitationState(invitation);
  if (state === 'revoked') {
    throw new ApiError(410, 'INVITE_REVOKED', 'This invitation was revoked by the room owner. Ask them for a new link.');
  }
  if (state === 'expired') {
    throw new ApiError(410, 'INVITE_EXPIRED', 'This invitation has expired. Ask the room owner for a new link.');
  }
  if (state === 'exhausted') {
    throw new ApiError(410, 'INVITE_EXHAUSTED', 'This invitation has reached its maximum number of uses. Ask the room owner for a new link.');
  }
  if (invitation.email) {
    const userEmail = (user.email ?? '').toLowerCase();
    if (userEmail !== invitation.email) {
      const hint = maskEmail(invitation.email);
      throw new ApiError(
        403,
        'INVITE_EMAIL_MISMATCH',
        `This invitation was sent to ${hint}. Sign in with that account to join.`,
        { details: { emailHint: hint } },
      );
    }
    // Email-bound invitations require a verified address, otherwise someone
    // could claim an invite by registering another person's email.
    if (!isEmailVerified(user)) {
      throw new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Verify your email address before using this invitation.');
    }
  }
}

function invitationPreviewInfo(invitation: InvitationRow): NonNullable<RoomPreview['invitation']> {
  let expiresInHours: number | null = null;
  if (invitation.expires_at) {
    const created = new Date(invitation.created_at).getTime();
    const expires = new Date(invitation.expires_at).getTime();
    expiresInHours = Math.max(0, Math.round(((expires - created) / 3_600_000) * 10) / 10);
  }
  return {
    emailRestricted: Boolean(invitation.email),
    emailHint: invitation.email ? maskEmail(invitation.email) : null,
    expiresAt: invitation.expires_at,
    expiresInHours,
  };
}

/**
 * Validates a room code or invitation token and returns the public room
 * preview the visitor sees BEFORE joining. Rate-limited per user and per IP.
 */
export async function previewRoom(
  admin: SupabaseClient,
  user: User,
  target: JoinTarget,
  ip: string,
): Promise<RoomPreview> {
  if (target.kind === 'code') {
    const code = normalizeRoomCode(target.code);
    await enforceTargetRateLimit(admin, user.id, ip, target, 'preview');
    if (!isValidRoomCodeShape(code)) {
      throw new ApiError(400, 'INVALID_CODE', 'That doesn’t look like a room code. Codes are 8 letters and numbers, like K7M4-P2QX.');
    }
    const room = await findRoomByCode(admin, code);
    if (!room) {
      throw new ApiError(404, 'ROOM_NOT_FOUND', 'We couldn’t find a room with that code. Double-check it and try again.');
    }
    const [membership, memberCount] = await Promise.all([
      getMembership(admin, room.id, user.id),
      countMembers(admin, room.id),
    ]);
    return {
      room: {
        id: room.id,
        name: room.name,
        description: room.description,
        owner: mapProfileSummary(room.owner),
        memberCount,
        createdAt: room.created_at,
      },
      invitation: null,
      isMember: membership !== null,
      canJoin: true,
    };
  }

  await enforceTargetRateLimit(admin, user.id, ip, target, 'preview');
  if (!isInviteTokenShape(target.token)) throw new ApiError(404, 'INVITE_INVALID', INVITE_INVALID_MESSAGE);
  const invitation = await findInvitationByToken(admin, target.token);
  if (!invitation || !invitation.room) throw new ApiError(404, 'INVITE_INVALID', INVITE_INVALID_MESSAGE);

  const room = invitation.room;
  const membership = await getMembership(admin, room.id, user.id);
  if (!membership) assertInviteRedeemable(invitation, user);
  const memberCount = await countMembers(admin, room.id);

  return {
    room: {
      id: room.id,
      name: room.name,
      description: room.description,
      owner: mapProfileSummary(room.owner),
      memberCount,
      createdAt: room.created_at,
    },
    invitation: invitationPreviewInfo(invitation),
    isMember: membership !== null,
    canJoin: true,
  };
}

/**
 * Authorizes and records membership. The user id always comes from the
 * verified session — never from the request body. Rate-limited per user & IP.
 */
export async function joinRoom(
  admin: SupabaseClient,
  user: User,
  target: JoinTarget,
  ip: string,
): Promise<JoinResult> {
  await enforceTargetRateLimit(admin, user.id, ip, target, 'join');
  const actorName = await getActorName(admin, user);

  if (target.kind === 'code') {
    const code = normalizeRoomCode(target.code);
    if (!isValidRoomCodeShape(code)) {
      throw new ApiError(400, 'INVALID_CODE', 'That doesn’t look like a room code. Codes are 8 letters and numbers, like K7M4-P2QX.');
    }
    const room = await findRoomByCode(admin, code);
    if (!room) {
      throw new ApiError(404, 'ROOM_NOT_FOUND', 'We couldn’t find a room with that code. Double-check it and try again.');
    }
    if (await getMembership(admin, room.id, user.id)) {
      await touchMembership(admin, room.id, user.id);
      return { roomId: room.id, alreadyMember: true };
    }
    const { error } = await admin
      .from('room_members')
      .insert({ room_id: room.id, user_id: user.id, role: 'member' });
    if (error) {
      if (isUniqueViolation(error)) {
        await touchMembership(admin, room.id, user.id);
        return { roomId: room.id, alreadyMember: true };
      }
      throw error;
    }
    await touchMembership(admin, room.id, user.id);
    await logActivity(admin, {
      roomId: room.id,
      actorId: user.id,
      actorName,
      type: 'member_joined',
      detail: { via: 'code' },
    });

    // Notify all existing members that user joined
    const { data: members } = await admin
      .from('room_members')
      .select('user_id')
      .eq('room_id', room.id)
      .neq('user_id', user.id);
    if (members && members.length > 0) {
      const recipientIds = members.map((m: any) => m.user_id).filter(Boolean);
      for (const rid of recipientIds) {
        await admin.rpc('notify_insert', {
          p_recipient_id: rid,
          p_type: 'member_joined',
          p_title: 'Member joined',
          p_description: `${actorName} joined the room.`,
          p_room_id: room.id,
          p_user_id: user.id,
          p_related_id: null,
        });
      }
    }

    return { roomId: room.id, alreadyMember: false };
  }

  // ----- Invitation token path -----
  if (!isInviteTokenShape(target.token)) throw new ApiError(404, 'INVITE_INVALID', INVITE_INVALID_MESSAGE);
  const invitation = await findInvitationByToken(admin, target.token);
  if (!invitation || !invitation.room) throw new ApiError(404, 'INVITE_INVALID', INVITE_INVALID_MESSAGE);

  // Already a member? Invitation state no longer matters — just open the room.
  if (await getMembership(admin, invitation.room_id, user.id)) {
    await touchMembership(admin, invitation.room_id, user.id);
    return { roomId: invitation.room_id, alreadyMember: true };
  }

  assertInviteRedeemable(invitation, user);

  // Atomically claim one use. The DB re-checks revoked / expired / max_uses,
  // so two concurrent joins can never over-redeem a limited invitation.
  const { data: claimed, error: claimError } = await admin.rpc('claim_room_invitation', {
    p_invitation_id: invitation.id,
  });
  if (claimError) throw claimError;
  if (claimed !== true) {
    throw new ApiError(410, 'INVITE_UNAVAILABLE', 'This invitation is no longer available. Ask the room owner for a new link.');
  }

  const { error: insertError } = await admin.from('room_members').insert({
    room_id: invitation.room_id,
    user_id: user.id,
    role: 'member',
    invitation_id: invitation.id,
  });
  if (insertError) {
    // Give the claimed use back; the membership was not created.
    await admin.rpc('release_room_invitation_use', { p_invitation_id: invitation.id });
    if (isUniqueViolation(insertError)) {
      await touchMembership(admin, invitation.room_id, user.id);
      return { roomId: invitation.room_id, alreadyMember: true };
    }
    throw insertError;
  }

  await touchMembership(admin, invitation.room_id, user.id);
  await logActivity(admin, {
    roomId: invitation.room_id,
    actorId: user.id,
    actorName,
    type: 'member_joined',
    detail: { via: 'invite' },
  });

  // Notify all existing members that user joined via invitation
  const { data: members } = await admin
    .from('room_members')
    .select('user_id')
    .eq('room_id', invitation.room_id)
    .neq('user_id', user.id);
  if (members && members.length > 0) {
    const recipientIds = members.map((m: any) => m.user_id).filter(Boolean);
    for (const rid of recipientIds) {
      await admin.rpc('notify_insert', {
        p_recipient_id: rid,
        p_type: 'member_joined',
        p_title: 'Member joined',
        p_description: `${actorName} joined the room via invitation.`,
        p_room_id: invitation.room_id,
        p_user_id: user.id,
        p_related_id: null,
      });
    }
  }

  return { roomId: invitation.room_id, alreadyMember: false };
}

// ---------------------------------------------------------------------------
// Membership & room lifecycle
// ---------------------------------------------------------------------------

export async function leaveRoom(admin: SupabaseClient, user: User, roomId: string): Promise<void> {
  if (!UUID_RE.test(roomId)) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  const membership = await getMembership(admin, roomId, user.id);
  if (!membership) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  if (membership.role === 'owner') {
    throw new ApiError(
      409,
      'OWNER_CANNOT_LEAVE',
      'You own this room, so you can’t leave it. Delete the room instead if you no longer need it.',
    );
  }

  const { error } = await admin
    .from('room_members')
    .delete()
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .eq('role', 'member');
  if (error) throw error;

  const actorName = await getActorName(admin, user);
  await logActivity(admin, { roomId, actorId: user.id, actorName, type: 'member_left', detail: {} });
}

export async function deleteRoom(admin: SupabaseClient, user: User, roomId: string): Promise<void> {
  if (!UUID_RE.test(roomId)) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  const room = await findRoomById(admin, roomId);
  if (!room) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  if (room.owner_id !== user.id) {
    throw new ApiError(403, 'NOT_ROOM_OWNER', 'Only the room owner can delete this room.');
  }
  const { error } = await admin.from('rooms').delete().eq('id', roomId).eq('owner_id', user.id);
  if (error) throw error;
}

// ---------------------------------------------------------------------------
// Invitations (owner only)
// ---------------------------------------------------------------------------

export async function createInvitation(
  admin: SupabaseClient,
  user: User,
  roomId: string,
  input: { label: string | null; email: string | null; expiresInHours: number | null; maxUses: number | null },
  request: Request,
): Promise<InvitationInfo> {
  if (!UUID_RE.test(roomId)) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  const room = await findRoomById(admin, roomId);
  if (!room) throw new ApiError(404, 'ROOM_NOT_FOUND', ROOM_ACCESS_ERROR);
  if (room.owner_id !== user.id) {
    throw new ApiError(403, 'NOT_ROOM_OWNER', 'Only the room owner can create invitation links.');
  }
  await enforceRateLimits(admin, [{ key: `invite_create:u:${user.id}`, rule: RATE_LIMITS.inviteCreatePerUser }]);

  const actorName = await getActorName(admin, user);
  return insertInvitation(admin, {
    roomId,
    userId: user.id,
    label: input.label?.trim() ? input.label.trim() : null,
    email: input.email ? input.email.toLowerCase() : null,
    expiresInHours: input.expiresInHours,
    maxUses: input.maxUses,
    origin: getSiteOrigin(request, PUBLIC_SITE_URL),
    actorName,
    logActivity: true,
  });
}

export async function revokeInvitation(admin: SupabaseClient, user: User, invitationId: string): Promise<void> {
  if (!UUID_RE.test(invitationId)) throw new ApiError(404, 'NOT_FOUND', 'That invitation doesn’t exist.');
  const { data: invitation, error } = await admin
    .from('room_invitations')
    .select('id, room_id, label, revoked_at')
    .eq('id', invitationId)
    .maybeSingle();
  if (error) throw error;
  if (!invitation) throw new ApiError(404, 'NOT_FOUND', 'That invitation doesn’t exist.');

  const room = await findRoomById(admin, invitation.room_id);
  if (!room) throw new ApiError(404, 'NOT_FOUND', 'That invitation doesn’t exist.');
  if (room.owner_id !== user.id) {
    throw new ApiError(403, 'NOT_ROOM_OWNER', 'Only the room owner can revoke invitation links.');
  }
  if (invitation.revoked_at) return;

  const { error: updateError } = await admin
    .from('room_invitations')
    .update({ revoked_at: new Date().toISOString(), revoked_by: user.id })
    .eq('id', invitationId)
    .eq('room_id', room.id)
    .is('revoked_at', null);
  if (updateError) throw updateError;

  const actorName = await getActorName(admin, user);
  await logActivity(admin, {
    roomId: room.id,
    actorId: user.id,
    actorName,
    type: 'invite_revoked',
    detail: { label: invitation.label },
  });
}

// Re-export for callers that need the caller's profile row alongside rooms.
export { getOrCreateProfileRow };
