import { useEffect } from 'react';
import { createBrowserClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';

export interface RealtimeNotification {
  id: string;
  recipient_id: string;
  type: string;
  title: string;
  description: string | null;
  room_id: string | null;
  user_id: string | null;
  related_id: string | null;
  created_at: string;
  read: boolean;
}

let browserClient: SupabaseClient | null = null;

/**
 * Shared browser Supabase client (anon key only — never service role).
 * Created lazily so SSR/prerendering never touches browser storage.
 */
function getBrowserSupabase(): SupabaseClient | null {
  if (browserClient) return browserClient;
  const url = import.meta.env.PUBLIC_SUPABASE_URL as string | undefined;
  const anonKey = import.meta.env.PUBLIC_SUPABASE_ANON_KEY as string | undefined;
  if (!url || !anonKey) return null;
  browserClient = createBrowserClient(url, anonKey) as unknown as SupabaseClient;
  return browserClient;
}

/**
 * Subscribe to realtime INSERTs on the current user's notifications.
 * Delivery is also gated by RLS on public.notifications (service-role
 * inserts are broadcast to the recipient's channel filter). The channel is
 * removed on unmount. No-op when userId is empty or realtime is unconfigured.
 */
export function useRealtimeNotifications(
  userId: string,
  onNotification: (notification: RealtimeNotification) => void
): void {
  useEffect(() => {
    if (!userId) return;
    const supabase = getBrowserSupabase();
    if (!supabase) return;

    const channel = supabase
      .channel(`notifications:${userId}`, { config: { private: true } })
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notifications',
          filter: `recipient_id=eq.${userId}`,
        },
        (payload: { new: RealtimeNotification }) => {
          if (payload.new?.id) {
            onNotification(payload.new);
          }
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [userId, onNotification]);
}
