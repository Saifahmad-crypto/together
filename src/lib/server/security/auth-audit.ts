/**
 * Authentication and authorization audit utilities.
 * 
 * These functions can be used to verify that API routes and server operations
 * properly enforce authentication and authorization checks.
 */

import { createAdminClient } from '@/lib/server/supabase';
import { createClient } from '@supabase/supabase-js';

/** 
 * Verify that a user is properly authenticated and has room membership.
 * Returns detailed audit info for logging/monitoring.
 */
export async function authenticateUserForRoom(
  roomId: string,
  userId: string
): Promise<{ 
  authenticated: boolean;
  isMember: boolean;
  isOwner: boolean;
  isAdmin: boolean;
  error?: string;
}> {
  const admin = createAdminClient();
  
  // Check if user is authenticated via profiles table
  const { data: profile, error: profileError } = await admin
    .from('profiles')
    .select('id, role')
    .eq('id', userId)
    .single();

  if (profileError || !profile) {
    return { authenticated: false, isMember: false, isOwner: false, isAdmin: false, error: 'User profile not found' };
  }

  // Check room membership
  const { data: membership, error: membershipError } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .single();

  if (membershipError) {
    return { authenticated: true, isMember: false, isOwner: false, isAdmin: false, error: 'Membership check failed' };
  }

  const isMember = !!membership;
  const isOwner = membership.role === 'owner';
  const isAdmin = membership.role === 'admin';

  return {
    authenticated: true,
    isMember,
    isOwner,
    isAdmin,
    error: undefined,
  };
}

/** 
 * Verify that a file belongs to a room and the user has access.
 * Returns detailed audit info.
 */
export async function verifyFileAccess(
  fileId: string,
  roomId: string,
  userId: string
): Promise<{
  canAccess: boolean;
  isOwner: boolean;
  isMember: boolean;
  fileUploaderId?: string;
  error?: string;
}> {
  const admin = createAdminClient();
  
  // First check room membership
  const { data: membership, error: memError } = await admin
    .from('room_members')
    .select('role, user_id')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .single();

  let isMember = false;
  let isOwner = false;

  if (!memError && membership) {
    isMember = true;
    isOwner = membership.role === 'owner';
  }

  // Check file ownership and access
  const { data: file, error: fileError } = await admin
    .from('files')
    .select('id, room_id, uploader_id, status, category')
    .eq('id', fileId)
    .single();

  if (fileError || !file) {
    return { canAccess: false, isOwner: false, isMember: false, error: 'File not found' };
  }

  // User can access if they are a member of the room
  const canAccess = isMember;

  return {
    canAccess,
    isOwner: isOwner && file.uploader_id === userId,
    isMember,
    fileUploaderId: file.uploader_id,
    error: undefined,
  };
}

/** 
 * Verify invitation token validity and scope.
 * Returns detailed audit info.
 */
export async function verifyInvitationToken(
  token: string,
  roomId: string,
  userId: string
): Promise<{
  valid: boolean;
  roomAccess: boolean;
  error?: string;
}> {
  // This would integrate with the existing invitation system
  // For now, return basic verification
  return {
    valid: false,
    roomAccess: false,
    error: 'Invitation verification not yet implemented in audit module',
  };
}

/** 
 * Log authentication/authorization events for monitoring.
 * Does NOT log sensitive data like tokens or passwords.
 */
export function logAuthEvent(
  event: 'login_attempt' | 'login_success' | 'login_failure' | 'authz_denied' | 'session_renew' | 'session_expire',
  details: Record<string, unknown>,
  ipAddress?: string
) {
  // In production, this would send to a logging service
  // Only log non-sensitive data
  const safeDetails = {
    ...details,
    ipAddress: ipAddress ? 'REDACTED' : undefined,
  };
  console.log(`[AUTH] ${event}:`, safeDetails);
}