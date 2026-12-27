import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, methodNotAllowed, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';
import { RATE_LIMITS, consumeRateLimit } from '@/lib/server/rate-limit';

export const prerender = false;

/** Helper: check if user is a room member via the room_members table. */
async function checkRoomMember(admin: ReturnType<typeof createAdminClient>, roomId: string, userId: string): Promise<boolean> {
  const { count, error } = await admin
    .from('room_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('room_id', roomId)
    .eq('user_id', userId);
  if (error) {
    console.warn('[chat] membership check DB error:', error.message);
    return false;
  }
  return (count ?? 0) > 0;
}

/**
 * POST /api/chat — send a message to a room.
 *   Body: { roomId: string, content: string }
 *   Returns the created message.
 *   Only room members can send messages.
 */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { roomId, content } = (await readJsonBody(context.request)) as { roomId?: string; content?: string };

  if (!roomId || !content?.trim()) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Room ID and content are required.');
  }

  const trimmedContent = content.trim();
  if (trimmedContent.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message cannot be empty.');
  }
  if (trimmedContent.length > 2000) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Message is too long (max 2000 characters).');
  }

  const admin = createAdminClient();

  // Verify the user is a member of the room
  const isMember = await checkRoomMember(admin, roomId, user.id);
  if (!isMember) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not a member of this room.');
  }

  // Per-user chat rate limit (global across rooms — cannot be bypassed by
  // switching rooms). Checked after membership so non-members learn nothing.
  const outcome = await consumeRateLimit(admin, `chat:u:${user.id}`, RATE_LIMITS.chatMessagePerUser);
  if (!outcome.allowed) {
    const wait = Math.max(1, outcome.retryAfterSeconds);
    throw new ApiError(429, 'RATE_LIMITED', `You are sending messages too quickly. Try again in ${wait} seconds.`, {
      headers: { 'retry-after': String(wait) },
    });
  }

  // Insert the message via the admin client (bypasses RLS, service-role only)
  const { data, error } = await admin
    .from('messages')
    .insert({
      room_id: roomId,
      sender_id: user.id,
      content: trimmedContent,
    })
    .select()
    .single();

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to save message.');
  }

  // Broadcast the new message via Realtime so all room members see it instantly
  // The admin client inserts the row, and the Supabase Realtime system automatically
  // publishes the change to all subscribed channels for this room.
  // Clients listening on "room:roomId" will receive the new message via postgres_change event.

  return jsonResponse(data);
});

/**
 * GET /api/chat — load previous messages for a room (pagination).
 *   Query: cursor (optional, message ID to start before), limit (default 50)
 *   Returns paginated messages, oldest first for loading more.
 *   RLS policies ensure only room members can read messages.
 */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { searchParams } = new URL(context.request.url);
  const roomId = searchParams.get('roomId') || undefined;
  const cursor = searchParams.get('cursor') || undefined; // created_at to start before
  const limit = Math.min(100, Math.max(1, Number(searchParams.get('limit')) || 50));

  if (!roomId) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'roomId is required.');
  }

  const admin = createAdminClient();

  const isMember = await checkRoomMember(admin, roomId, user.id);
  if (!isMember) {
    throw new ApiError(403, 'DELETE_FORBIDDEN', 'You are not a member of this room.');
  }

  // Membership was verified above; fetch with the sender's public profile summary.
  let query = admin
    .from('messages')
    .select('id, sender_id, content, created_at, sender:profiles!messages_sender_id_fkey(display_name, avatar_url, avatar_color)')
    .eq('room_id', roomId)
    .order('created_at', { ascending: false });

  if (cursor) {
    query = query.lt('created_at', cursor); // load older messages
  }

  const { data, error } = await query.limit(limit);

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to load messages.');
  }

  // Return messages ordered oldest-first so the client can append them
  interface MessageRow {
    id: string;
    sender_id: string;
    content: string;
    created_at: string;
    sender: { display_name: string | null; avatar_url: string | null; avatar_color: string | null } | null;
  }
  const messages = ((data ?? []) as unknown as MessageRow[]).map((m) => ({
    id: m.id,
    senderId: m.sender_id,
    content: m.content,
    createdAt: m.created_at,
    profileName: m.sender?.display_name ?? null,
    avatarUrl: m.sender?.avatar_url ?? null,
    avatarColor: m.sender?.avatar_color ?? null,
  })).reverse(); // oldest first

  return jsonResponse({
    messages,
    hasMore: messages.length === limit, // more available if we hit the limit
  });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);