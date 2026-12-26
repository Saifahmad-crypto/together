import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** GET /api/rooms/:roomId/members — get all members of a room. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId } = context.params;
  const admin = createAdminClient();

  // Check the user can manage this room (owner or admin)
  const { data: canManage } = await admin.rpc('can_manage_room', {
    p_room_id: roomId,
    p_user_id: user.id,
  });

  if (!canManage) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to view room members.');
  }

  const { data, error } = await admin
    .from('room_members')
    .select(`
      role,
      joined_at,
      last_accessed_at,
      profiles (id, display_name, avatar_url, avatar_color)
    `)
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load members.', { error: error.message });
  }

  const members = (data ?? []).map((m: any) => ({
    role: m.role,
    joinedAt: m.joined_at,
    lastAccessedAt: m.last_accessed_at,
    ...mapProfileSummary(m.profiles),
    isYou: m.profiles?.id === user.id,
  }));

  return jsonResponse({ members });
});

/** PATCH /api/rooms/:roomId/members/:userId/role — change a member's role. */
export const PATCH: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId, userId } = context.params;
  const { role } = await readJsonBody(context.request);

  const admin = createAdminClient();

  // Check the requesting user can manage the room
  const { data: canManage } = await admin.rpc('can_manage_room', {
    p_room_id: roomId,
    p_user_id: user.id,
  });

  if (!canManage) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to change room roles.');
  }

  // Cannot change the owner's role via this endpoint; use transfer ownership instead
  const { data: currentMember } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', userId)
    .maybeSingle();

  if (!currentMember) {
    throw new ApiError(404, 'MEMBER_NOT_FOUND', 'This user is not a member of the room.');
  }

  if (currentMember.role === 'owner') {
    throw new ApiError(400, 'CANNOT_CHANGE_OWNER', 'The room owner can only be changed via ownership transfer.');
  }

  // Validate the new role
  if (role !== 'owner' && role !== 'admin' && role !== 'member') {
    throw new ApiError(400, 'INVALID_ROLE', 'Invalid role value. Must be owner, admin, or member.');
  }

  // Admin cannot demote the owner (enforced by the check above)
  // Admin cannot promote themselves to owner (would need transfer ownership)

  const { error } = await admin
    .from('room_members')
    .update({ role })
    .eq('room_id', roomId)
    .eq('user_id', userId);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to update member role.', { error: error.message });
  }

  // Log the role change
  const actorName = await getActorName(admin, user);
  await admin.rpc('log_activity', {
    p_room_id: roomId,
    p_actor_id: user.id,
    p_actor_name: actorName,
    p_type: 'member_role_changed',
    p_detail: { targetUserId: userId, newRole: role },
  });

  return jsonResponse({ success: true, newRole: role });
});

/** DELETE /api/rooms/:roomId/members/:userId — remove a member. */
export const DELETE: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId, userId } = context.params;

  const admin = createAdminClient();

  // Check the requesting user can manage the room
  const { data: canManage } = await admin.rpc('can_manage_room', {
    p_room_id: roomId,
    p_user_id: user.id,
  });

  if (!canManage) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not authorized to remove members.');
  }

  // Cannot remove the owner
  const { data: ownerMember } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('role', 'owner')
    .single();

  if (ownerMember && ownerMember.role === 'owner') {
    throw new ApiError(400, 'CANNOT_REMOVE_OWNER', 'Cannot remove the room owner. Transfer ownership first.');
  }

  const { error } = await admin
    .from('room_members')
    .delete()
    .eq('room_id', roomId)
    .eq('user_id', userId);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to remove member.', { error: error.message });
  }

  // Log the member removal
  const actorName = await getActorName(admin, user);
  await admin.rpc('log_activity', {
    p_room_id: roomId,
    p_actor_id: user.id,
    p_actor_name: actorName,
    p_type: 'member_removed',
    p_detail: { targetUserId: userId },
  });

  return jsonResponse({ success: true });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'PATCH', 'DELETE']);