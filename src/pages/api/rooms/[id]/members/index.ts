import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { mapProfileSummary, type ProfileRow } from '@/lib/server/profiles';
import { ApiError } from '@/lib/server/http';
import type { AvatarColor, RoomRole } from '@/lib/types';

export const prerender = false;

interface MemberJoinRow {
  user_id: string;
  role: RoomRole;
  joined_at: string;
  last_accessed_at: string | null;
  profiles: Pick<ProfileRow, 'id' | 'display_name' | 'avatar_url' | 'avatar_color'> | null;
}

/** GET /api/rooms/:id/members — list members (room members only). */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const roomId = context.params.id ?? '';
  const admin = createAdminClient();

  const { data: caller } = await admin
    .from('room_members')
    .select('role')
    .eq('room_id', roomId)
    .eq('user_id', user.id)
    .maybeSingle();
  if (!caller) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not a member of this room.');
  }

  const { data, error } = await admin
    .from('room_members')
    .select('user_id, role, joined_at, last_accessed_at, profiles (id, display_name, avatar_url, avatar_color)')
    .eq('room_id', roomId)
    .order('joined_at', { ascending: true });

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load members.');
  }

  const members = ((data ?? []) as unknown as MemberJoinRow[]).map((m) => {
    const summary = m.profiles
      ? mapProfileSummary({
          id: m.profiles.id,
          display_name: m.profiles.display_name,
          avatar_url: m.profiles.avatar_url,
          avatar_color: m.profiles.avatar_color as AvatarColor,
        })
      : { id: m.user_id, displayName: 'Member', avatarUrl: null, avatarColor: 'ember' as AvatarColor };
    return {
      ...summary,
      role: m.role,
      joinedAt: m.joined_at,
      lastAccessedAt: m.last_accessed_at,
      isYou: m.user_id === user.id,
    };
  });

  return jsonResponse({ members });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET']);
