import { createAdminClient } from './supabase';
import type { RoomRole } from '../types';

export interface RoomPageAccess {
  roomId: string;
  name: string;
  role: RoomRole;
  isOwner: boolean;
}

/**
 * Server-side authorization for room sub-pages (files/chat/members/settings).
 * Returns null when the room does not exist OR the user is not a member, so
 * protected pages answer 404 without leaking whether a room exists.
 * The user always comes from the verified session in middleware locals.
 */
export async function loadRoomPageAccess(locals: App.Locals, roomId: string): Promise<RoomPageAccess | null> {
  const user = locals.user;
  if (!user || !roomId) return null;
  const admin = createAdminClient();

  const { data: membership } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!membership) return null;

  const { data: room } = await admin.from('rooms').select('name').eq('id', roomId).maybeSingle();
  if (!room) return null;

  const role = membership.role as RoomRole;
  return { roomId, name: room.name as string, role, isOwner: role === 'owner' };
}
