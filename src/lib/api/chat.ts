import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface Message {
  id: string;
  senderId: string;
  content: string;
  createdAt: string;
  profileName?: string | null;
  avatarUrl?: string | null;
  avatarColor?: import('@/lib/types').AvatarColor;
}

export interface ChatTyping {
  userId: string;
  startedAt: string;
}

export interface ChatSendInput {
  roomId: string;
  content: string;
}

interface RawMessage {
  id: string;
  sender_id: string;
  senderId?: string;
  content: string;
  created_at: string;
  createdAt?: string;
  profileName?: string | null;
  avatarUrl?: string | null;
  avatarColor?: import('@/lib/types').AvatarColor;
  profile_name?: string | null;
  avatar_url?: string | null;
  avatar_color?: import('@/lib/types').AvatarColor;
  sender?: { display_name?: string | null; avatar_url?: string | null; avatar_color?: import('@/lib/types').AvatarColor } | null;
}

function mapMessage(m: RawMessage): Message {
  return {
    id: m.id,
    senderId: m.sender_id ?? m.senderId ?? '',
    content: m.content,
    createdAt: m.created_at ?? m.createdAt ?? '',
    profileName: m.profileName ?? m.profile_name ?? m.sender?.display_name ?? null,
    avatarUrl: m.avatarUrl ?? m.avatar_url ?? m.sender?.avatar_url ?? null,
    avatarColor: m.avatarColor ?? m.avatar_color ?? m.sender?.avatar_color,
  };
}

async function readData<T>(res: Response): Promise<T> {
  const payload = (await res.json().catch(() => ({}))) as { data?: T; error?: { message?: string } };
  if (!res.ok) {
    throw new Error(payload.error?.message ?? 'Chat request failed.');
  }
  return (payload.data ?? payload) as T;
}

/** Send a message via the server API (membership is verified server-side). */
export async function sendMessage(input: ChatSendInput): Promise<Message> {
  const res = await fetch('/api/chat', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = await readData<RawMessage>(res);
  return mapMessage(data);
}

/** Load previous messages for a room via the server API (oldest first). */
export async function loadMessages(
  roomId: string,
  before?: string,
  limit = 50
): Promise<{ messages: Message[]; hasMore: boolean }> {
  const params = new URLSearchParams({ roomId, limit: String(limit) });
  if (before) params.set('cursor', before);
  const res = await fetch(`/api/chat?${params.toString()}`, { credentials: 'same-origin' });
  const data = await readData<{ messages: RawMessage[]; hasMore: boolean }>(res);
  return { messages: (data.messages ?? []).map(mapMessage), hasMore: Boolean(data.hasMore) };
}

let browserClient: SupabaseClient | null = null;
function getBrowserSupabase(): SupabaseClient | null {
  if (browserClient) return browserClient;
  const url = import.meta.env.PUBLIC_SUPABASE_URL as string | undefined;
  const anon = import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !anon) return null;
  browserClient = createBrowserClient(url, anon) as unknown as SupabaseClient;
  return browserClient;
}

/** Subscribe to new messages in a room via Supabase Realtime (anon key only). */
export function subscribeMessages(
  roomId: string,
  onMessage: (message: Message) => void,
  onError?: (error: Error) => void
): () => void {
  const supabase = getBrowserSupabase();
  if (!supabase) {
    onError?.(new Error('Realtime is not configured.'));
    return () => {};
  }
  const channel = supabase
    .channel(`room:${roomId}`, { config: { private: true } })
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages', filter: `room_id=eq.${roomId}` },
      (payload: { new: RawMessage }) => {
        if (payload.new) onMessage(mapMessage(payload.new));
      }
    )
    .subscribe((status: string, err?: Error) => {
      if (err && onError) onError(err);
      void status;
    });
  return () => {
    void supabase.removeChannel(channel);
  };
}

/** Subscribe to typing broadcasts for a room. Returns an unsubscribe function. */
export function subscribeTyping(
  roomId: string,
  onTyping: (typing: { userId: string; startedAt: string; isTyping: boolean }) => void,
  onError?: (error: Error) => void
): () => void {
  const supabase = getBrowserSupabase();
  if (!supabase) {
    onError?.(new Error('Realtime is not configured.'));
    return () => {};
  }
  const channel = supabase
    .channel(`room:${roomId}:typing`, { config: { private: true } })
    .on('broadcast', { event: 'typing' }, ({ payload }: { payload: { userId?: string; isTyping?: boolean } }) => {
      if (payload?.userId) {
        onTyping({ userId: payload.userId, startedAt: new Date().toISOString(), isTyping: Boolean(payload.isTyping) });
      }
    })
    .subscribe();
  return () => {
    void supabase.removeChannel(channel);
  };
}

/** Broadcast typing state to the room (best-effort; never throws to callers that catch). */
export async function reportTyping(roomId: string, isTyping: boolean): Promise<void> {
  const supabase = getBrowserSupabase();
  if (!supabase) return;
  const { data } = await supabase.auth.getUser();
  const userId = data.user?.id;
  if (!userId) return;
  // Private channels are authorized by the caller's access token against
  // realtime.messages RLS policies (migration #19; requires Realtime
  // Authorization enabled in the dashboard). Identity always comes from
  // the verified session above, never from caller-supplied input.
  const { data: sessionData } = await supabase.auth.getSession();
  if (sessionData.session) {
    await supabase.realtime.setAuth(sessionData.session.access_token);
  }
  const channel = supabase.channel(`room:${roomId}:typing`, { config: { private: true } });
  await channel.send({ type: 'broadcast', event: 'typing', payload: { userId, isTyping } });
  void supabase.removeChannel(channel);
}
