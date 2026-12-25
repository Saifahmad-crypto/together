// Shared domain types used by both the server API and the React islands.

export type RoomRole = 'owner' | 'member';
export type ThemePreference = 'light' | 'dark' | 'system';
export type AvatarColor = 'ember' | 'amber' | 'moss' | 'teal' | 'sky' | 'indigo' | 'plum' | 'rose';

export const AVATAR_COLORS: readonly AvatarColor[] = [
  'ember',
  'amber',
  'moss',
  'teal',
  'sky',
  'indigo',
  'plum',
  'rose',
];

export type ActivityType =
  | 'room_created'
  | 'member_joined'
  | 'member_left'
  | 'invite_created'
  | 'invite_revoked';

export interface ProfileSummary {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  avatarColor: AvatarColor;
}

export interface Profile extends ProfileSummary {
  theme: ThemePreference;
  email: string;
  emailVerified: boolean;
  providers: string[];
  createdAt: string;
  lastSignInAt: string | null;
}

export interface RoomSummary {
  id: string;
  code: string;
  name: string;
  description: string | null;
  role: RoomRole;
  isOwner: boolean;
  memberCount: number;
  owner: ProfileSummary;
  createdAt: string;
  joinedAt: string;
  lastAccessedAt: string | null;
}

export interface ActivityItem {
  id: string;
  type: ActivityType;
  actorName: string;
  roomId: string;
  roomName: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
}

export type InvitationStatus = 'active' | 'expired' | 'exhausted' | 'revoked';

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
  status: InvitationStatus;
}

export interface RoomMemberInfo extends ProfileSummary {
  role: RoomRole;
  joinedAt: string;
  isYou: boolean;
}

export interface RoomDetail {
  id: string;
  code: string;
  name: string;
  description: string | null;
  role: RoomRole;
  isOwner: boolean;
  owner: ProfileSummary;
  memberCount: number;
  createdAt: string;
  updatedAt: string;
  joinedAt: string;
  members: RoomMemberInfo[];
  /** Only present for the room owner; null for regular members. */
  invitations: InvitationInfo[] | null;
  activity: ActivityItem[];
}

export interface DashboardData {
  profile: Profile;
  rooms: {
    owned: RoomSummary[];
    joined: RoomSummary[];
    recent: RoomSummary[];
  };
  activity: ActivityItem[];
  stats: {
    total: number;
    owned: number;
    shared: number;
  };
}

export interface MyRoomsData {
  owned: RoomSummary[];
  joined: RoomSummary[];
}

export interface RoomPreview {
  room: {
    id: string;
    name: string;
    description: string | null;
    owner: ProfileSummary;
    memberCount: number;
    createdAt: string;
  };
  invitation: {
    emailRestricted: boolean;
    emailHint: string | null;
    expiresAt: string | null;
    expiresInHours: number | null;
  } | null;
  isMember: boolean;
  canJoin: boolean;
}

export interface CreatedRoomResult {
  room: RoomSummary;
  invitation: InvitationInfo;
}

export interface JoinResult {
  roomId: string;
  alreadyMember: boolean;
}

export type ApiErrorCode =
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'INVALID_JSON'
  | 'PAYLOAD_TOO_LARGE'
  | 'INVALID_CODE'
  | 'ROOM_NOT_FOUND'
  | 'NOT_ROOM_OWNER'
  | 'OWNER_CANNOT_LEAVE'
  | 'INVITE_INVALID'
  | 'INVITE_REVOKED'
  | 'INVITE_EXPIRED'
  | 'INVITE_EXHAUSTED'
  | 'INVITE_UNAVAILABLE'
  | 'INVITE_EMAIL_MISMATCH'
  | 'EMAIL_NOT_VERIFIED'
  | 'RATE_LIMITED'
  | 'INVALID_CREDENTIALS'
  | 'PASSWORD_NOT_SET'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';
