import { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/api-client';
import { Loader2, X } from 'lucide-react';
import { relativeTime, formatDate } from '@/lib/format';

interface ActivityEvent {
  id: string;
  type: string;
  actor_name: string | null;
  room_id: string;
  created_at: string;
  detail?: any;
}

interface ActivityTimelineProps {
  roomId: string;
  isMember: boolean;
}

/** Room activity timeline showing member joins, file uploads, etc. */
export function ActivityTimeline({ roomId, isMember }: ActivityTimelineProps) {
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Load activity events from the API
  useEffect(() => {
    loadEvents();
  }, []);

  const loadEvents = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/rooms/${roomId}/activity?limit=30`, {
        credentials: 'same-origin',
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error ?? 'Failed to load activity');
      }

      const payload = (await res.json()) as { data?: { events?: ActivityEvent[] }; events?: ActivityEvent[] };
      setEvents(payload.data?.events ?? payload.events ?? []);
    } catch (err) {
      console.error('[activity] failed to load:', err);
      setError(err instanceof Error ? err.message : 'Failed to load activity');
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="py-8 text-center">
        <Loader2 className="size-4 mx-auto mb-2 animate-spin" aria-hidden />
        <p className="text-[12px] text-ink-2">Loading activity…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="py-8 text-center text-danger">
        <X className="size-4 mx-auto mb-2" aria-hidden />
        <p className="text-[12px] text-danger">{error}</p>
      </div>
    );
  }

  if (events.length === 0) {
    return (
      <div className="py-8 text-center text-ink-2">
        <X className="size-4 mx-auto mb-2" aria-hidden />
        <p>No activity yet</p>
      </div>
    );
  }

  return (
    <div className="space-y-1 max-h-[500px] overflow-y-auto">
      {events.map((event) => {
        const type = event.type;
        const actor = event.actor_name ?? 'Someone';
        const time = relativeTime(event.created_at);
        const title = getActivityTitle(type, actor);
        const description = getActivityDescription(type, event.detail);
        const icon = getActivityIcon(type);

        return (
          <div
            key={event.id}
            className={`flex items-start gap-3 rounded-lg padding px-3 py-2 ${type === 'file_uploaded' || type === 'file_deleted' ? 'bg-surface-2/50' : 'bg-surface-2'}`}
          >
            <div className="size-3 rounded bg-primary-soft text-primary flex items-center justify-center shrink-0">
              {icon}
            </div>

            <div className="flex-1 min-w-0">
              <div className="text-[11px] font-medium text-primary">
                {title}
              </div>
              <div className="text-[10px] text-ink-2">{time}</div>
              {description && (
                <p className="mt-0.5 text-[10px] text-ink-2 leading-relaxed">{description}</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function getActivityTitle(type: string, actor: string): string {
  const titles: Record<string, string> = {
    member_joined: `${actor} joined`,
    room_created: 'Room created',
    file_uploaded: 'File uploaded',
    file_deleted: 'File deleted',
    room_activity: 'Room activity',
    system: 'System',
  };
  return titles[type] ?? type;
}

function getActivityDescription(detail: any | undefined, type: string): string {
  if (!detail) return '';

  const descs: Record<string, (d: any) => string> = {
    member_joined: (d) => d.via ? `via ${d.via}` : '',
    file_uploaded: (d) => `${d.name} (${formatBytes(d.sizeBytes)})`,
    file_deleted: (d) => `deleted ${d.name}`,
    room_activity: (d) => d.detail ?? '',
    system: (d) => d.message ?? '',
  };

  const handler = descs[type];
  return handler ? handler(detail) : JSON.stringify(detail);
}

function formatBytes(bytes: number | undefined | null): string {
  if (bytes === undefined || bytes === null) return 'unknown size';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getActivityIcon(type: string): string {
  const icons: Record<string, string> = {
    member_joined: 'Users',
    room_created: 'Folder',
    file_uploaded: 'Upload',
    file_deleted: 'Trash2',
    room_activity: 'Activity',
    system: 'Info',
  };
  return icons[type] ?? 'Info';
}