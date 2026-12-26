import { useEffect, useState } from 'react';

/** Subscribe to real-time notifications for the given user ID.
 *  The callback receives new notifications as they are inserted by the server.
 *  Returns an unsubscribe function.
 */
export function useRealtimeNotifications(
  userId: string,
  onNotification: (notification: any) => void
): () => void {
  // Use the global Supabase client if available
  const supabase = (globalThis as any).__supabase;

  if (!supabase) {
    console.warn('[realtime] Supabase client not available for notifications');
    return () => {};
  }

  const channel = supabase
    .channel(`notifications:${userId}`)
    .on(
      'postgres_change',
      { event: 'INSERT', schema: 'public' },
      (payload: any) => {
        const newNotification = payload.new;
        // Only deliver notifications for this user
        if (newNotification?.recipient_id === userId) {
          onNotification(newNotification);
        }
      }
    )
    .subscribe();

  return () => {
    supabase.removeChannel(channel);
  };
}