import { useCallback, useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { apiFetch } from '@/lib/api-client';
import { Bell, Loader2, X } from 'lucide-react';
import { useToast } from '@/components/ui/Toast';

interface Notification {
  id: string;
  type: string;
  title: string;
  description: string;
  room_id: string | null;
  user_id: string | null;
  related_id: string | null;
  created_at: string;
  read: boolean;
}

interface NotificationCenterProps {
  roomId: string | null;
  isMember: boolean;
}

/** Notification center dropdown panel. */
export function NotificationCenter({ roomId, isMember }: NotificationCenterProps) {
  const { toast } = useToast();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [refreshKey, setRefreshKey] = useState(0);

  // Load notifications from API
  useEffect(() => {
    loadNotifications();
  }, [refreshKey]);

  const loadNotifications = async () => {
    setLoading(true);
    try {
      const response = await fetch(`/api/notifications?limit=20`, {
        credentials: 'same-origin',
      });

      if (!response.ok) throw new Error('Failed to load notifications');

      const data = await response.json();
      setNotifications(data.notifications || []);
      setUnreadCount(data.unreadCount ?? 0);
    } catch (err) {
      console.error('[notification] failed to load:', err);
      toast({
        tone: 'error',
        title: 'Failed to load notifications',
        description: 'Please try again.',
      });
    } finally {
      setLoading(false);
    }
  };

  // Mark one notification as read
  const markAsRead = async (id: string) => {
    try {
      await fetch(`/api/notifications/${id}/read`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      setNotifications(
        notifications.map((n) => (n.id === id ? { ...n, read: true } : n))
      );
      setUnreadCount(prev => Math.max(0, prev - 1));
    } catch (err) {
      console.error('[notification] failed to mark as read:', err);
    }
  };

  // Mark all as read
  const markAllAsRead = async () => {
    try {
      await fetch('/api/notifications/read-all', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
      });
      setNotifications(
        notifications.map((n) => ({ ...n, read: true }))
      );
      setUnreadCount(0);
    } catch (err) {
      console.error('[notification] failed to mark all as read:', err);
    }
  };

  return (
    <div className="space-y-4">
      {/* Empty state */}
      {notifications.length === 0 && !loading ? (
        <div className="text-center py-8">
          <Bell className="size-6 mx-auto mb-2 text-ink-2 opacity-50" aria-hidden />
          <p className="text-[12px] text-ink-2">No notifications yet</p>
        </div>
      ) : null}

      {/* Notifications list */}
      {loading ? (
        <div className="text-center py-8">
          <Loader2 className="size-4 mx-auto mb-2 animate-spin" aria-hidden />
          <p className="text-[12px] text-ink-2">Loading notifications…</p>
        </div>
      ) : (
        <div className="max-h-[400px] overflow-y-auto space-y-1">
          {notifications.map((notif) => {
            const isRead = notif.read;
            const type = notif.type;
            const title = notif.title;
            const desc = notif.description;
            const time = formatRelativeTime(new Date(notif.created_at));
            const iconMap: Record<string, string> = {
              room_invite: 'MessageCircle',
              member_joined: 'Users',
              message: 'MessageSquare',
              file_uploaded: 'Upload',
              file_deleted: 'Trash2',
              room_activity: 'Activity',
              system: 'Info',
            };
            const toneMap: Record<string, 'neutral' | 'accent' | 'good' | 'warn'> = {
              room_invite: 'neutral',
              member_joined: 'good',
              message: 'accent',
              file_uploaded: 'good',
              file_deleted: 'warn',
              room_activity: 'neutral',
              system: 'neutral',
            };

            return (
              <div
                key={notif.id}
                className={`flex items-start gap-3 rounded-lg padding px-3 py-2 ${
                  isRead ? 'bg-surface-2/50' : 'bg-primary-soft text-primary'
                } ${isRead ? 'opacity-50' : 'opacity-100'}`}
              >
                <div className="size-3 rounded bg-primary-soft text-primary flex items-center justify-center shrink-0">
                  {type in iconMap ? (
                    <X
                      className={cn('size-3', !isRead ? 'text-primary' : 'text-primary-soft')}
                      aria-hidden
                    />
                  ) : (
                    <span className="size-3 rounded bg-surface text-ink-2">{type?.charAt(0)}</span>
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-1">
                    <span className={cn(
                      'text-[11px] font-medium',
                      !isRead ? 'text-primary' : 'text-ink-2'
                    )}>
                      {title}
                    </span>
                    <span className="text-[10px] text-ink-2">{time}</span>
                  </div>
                  {desc && (
                    <p className="mt-0.5 text-[10px] text-ink-2 leading-relaxed">{desc}</p>
                  )}
                </div>
              </div>
            );
          })}
          {notifications.length === 0 ? (
            <p className="text-[10px] text-ink-2 opacity-50 text-center pt-4">
              No new notifications
            </p>
          ) : null}
        </div>
      )}

      {/* Footer actions */}
      {notifications.length > 0 && (
        <div className="flex gap-2 mt-3 px-2 py-1 rounded-lg bg-surface-2/70 text-[10px] text-ink-2">
          <button
            onClick={markAllAsRead}
            className="flex-1 rounded-md py-1.5 text-[10px] font-medium transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary-600"
          >
            Mark all as read
          </button>
        </div>
      )}
    </div>
  );
}

/** Format relative time from a Date object. */
function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMin = Math.floor(diffMs / 60000);
  const diffHour = Math.floor(diffMs / 3600000);
  const diffDay = Math.floor(diffMs / 86400000);

  if (diffDay > 0) return `${diffDay} day${diffDay > 1 ? 's' : ''} ago`;
  if (diffHour > 0) return `${diffHour} hour${diffHour > 1 ? 's' : ''} ago`;
  if (diffMin > 0) return `${diffMin} minute${diffMin > 1 ? 's' : ''} ago`;
  return 'just now';
}
