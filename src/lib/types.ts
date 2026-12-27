// Shared domain types used by both the server API and the React islands.

import type { FileCategory, PreviewKind } from './files/shared';

export type RoomRole = 'owner' | 'admin' | 'member' | 'guest';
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
  | 'invite_revoked'
  | 'file_uploaded'
  | 'file_deleted';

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
  /** Per-room storage quota override in bytes; null uses the server default. */
  storageQuotaBytes: number | null;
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

// ---------------------------------------------------------------------------
// Phase 2 — shared files
// ---------------------------------------------------------------------------

export interface FileInfo {
  id: string;
  roomId: string;
  name: string;
  originalName: string;
  mimeType: string;
  category: FileCategory;
  sizeBytes: number;
  uploaderId: string | null;
  uploaderName: string;
  uploadedAt: string | null;
  createdAt: string;
  expiresAt: string | null;
  downloadCount: number;
  canDelete: boolean;
  previewKind: PreviewKind | null;
}

export interface StorageUsage {
  roomBytes: number;
  accountBytes: number;
  roomQuotaBytes: number;
  accountQuotaBytes: number;
  roomRemainingBytes: number;
  accountRemainingBytes: number;
}

export interface FileUploadConfig {
  maxFileSizeBytes: number;
  multipartThresholdBytes: number;
  partSizeBytes: number;
  uploadUrlTtlSeconds: number;
  sessionTtlHours: number;
  defaultExpiryDays: number;
}

export interface ActiveUploadInfo {
  sessionId: string;
  fileId: string;
  originalName: string;
  name: string;
  sizeBytes: number;
  uploadMode: 'single' | 'multipart';
  uploadedParts: number;
  partCount: number;
  uploadedBytes: number;
  expiresAt: string;
  createdAt: string;
}

export interface RoomFilesResponse {
  files: FileInfo[];
  usage: StorageUsage;
  config: FileUploadConfig;
  activeUploads: ActiveUploadInfo[];
}

export interface FilePreviewTicket {
  kind: PreviewKind;
  url: string;
  mimeType: string;
  expiresAt: string;
}

export interface FilePreviewPayload {
  file: FileInfo;
  preview: FilePreviewTicket | null;
}

export interface PresignedPartUrl {
  partNumber: number;
  url: string;
}

export interface UploadInitResult {
  sessionId: string;
  fileId: string;
  name: string;
  originalName: string;
  mimeType: string;
  category: FileCategory;
  sizeBytes: number;
  mode: 'single' | 'multipart';
  uploadUrl: string | null;
  uploadHeaders: Record<string, string>;
  partSizeBytes: number | null;
  partCount: number | null;
  partUrls: PresignedPartUrl[];
  expiresAt: string;
  fileExpiresAt: string | null;
}

export interface UploadPartInfo {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface UploadSessionState {
  sessionId: string;
  fileId: string;
  roomId: string;
  originalName: string;
  name: string;
  mimeType: string;
  category: FileCategory;
  sizeBytes: number;
  mode: 'single' | 'multipart';
  status: 'active' | 'completed' | 'aborted' | 'expired';
  partSizeBytes: number | null;
  partCount: number | null;
  uploadedParts: UploadPartInfo[];
  uploadUrl: string | null;
  uploadHeaders: Record<string, string>;
  partUrls: PresignedPartUrl[];
  expiresAt: string;
  fileExpiresAt: string | null;
}

export interface FileHistoryDownload {
  id: string;
  fileId: string | null;
  fileName: string;
  userId: string | null;
  userName: string;
  kind: 'single' | 'zip';
  bytes: number;
  downloadedAt: string;
}

export interface FileHistoryUpload {
  id: string;
  name: string;
  uploaderName: string;
  sizeBytes: number;
  category: FileCategory;
  status: 'ready' | 'deletion_pending' | 'deleted';
  uploadedAt: string | null;
  expiresAt: string | null;
  deletedAt: string | null;
}

export interface FileHistoryResponse {
  uploads: FileHistoryUpload[];
  downloads: FileHistoryDownload[];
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
  | 'FILE_NOT_FOUND'
  | 'FILE_EXPIRED'
  | 'FILE_TOO_LARGE'
  | 'QUOTA_EXCEEDED'
  | 'DELETE_FORBIDDEN'
  | 'UPLOAD_NOT_FOUND'
  | 'UPLOAD_SESSION_EXPIRED'
  | 'UPLOAD_INCOMPLETE'
  | 'UPLOAD_VERIFICATION_FAILED'
  | 'STORAGE_UNAVAILABLE'
  | 'STORAGE_ERROR'
  | 'ZIP_EMPTY'
  | 'MAINTENANCE_UNAUTHORIZED'
  | 'INTERNAL_ERROR';
