import { Ban, DoorOpen, FileUp, Link2, LogOut, Trash2, UserPlus, type LucideIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { relativeTime } from '@/lib/format';
import { formatBytes } from '@/lib/files/shared';
import type { ActivityItem, ActivityType } from '@/lib/types';

interface ActivityMeta {
  icon: LucideIcon;
  tone: 'accent' | 'good' | 'neutral' | 'warn';
  phrase: (item: ActivityItem) => string;
}

const TONE_CLASSES: Record<ActivityMeta['tone'], string> = {
  accent: 'bg-accent-soft text-accent-strong dark:text-accent',
  good: 'bg-good-soft text-good',
  neutral: 'bg-surface-2 text-ink-2',
  warn: 'bg-warn-soft text-warn',
};

const META: Record<ActivityType, ActivityMeta> = {
  room_created: {
    icon: DoorOpen,
    tone: 'accent',
    phrase: () => 'created the room',
  },
  member_joined: {
    icon: UserPlus,
    tone: 'good',
    phrase: (item) => (item.detail?.via === 'invite' ? 'joined via an invitation link' : 'joined with the room code'),
  },
  member_left: {
    icon: LogOut,
    tone: 'neutral',
    phrase: () => 'left the room',
  },
  invite_created: {
    icon: Link2,
    tone: 'accent',
    phrase: (item) => {
      const label = typeof item.detail?.label === 'string' && item.detail.label.trim() ? ` “${item.detail.label.trim()}”` : '';
      return `created an invitation link${label}`;
    },
  },
  invite_revoked: {
    icon: Ban,
    tone: 'warn',
    phrase: (item) => {
      const label = typeof item.detail?.label === 'string' && item.detail.label.trim() ? ` “${item.detail.label.trim()}”` : '';
      return `revoked an invitation link${label}`;
    },
  },
  file_uploaded: {
    icon: FileUp,
    tone: 'good',
    phrase: (item) => {
      const name = typeof item.detail?.name === 'string' && item.detail.name ? item.detail.name : 'a file';
      const size = typeof item.detail?.sizeBytes === 'number' || typeof item.detail?.sizeBytes === 'string' ? Number(item.detail.sizeBytes) : 0;
      return `uploaded ${name}${size > 0 ? ` (${formatBytes(size)})` : ''}`;
    },
  },
  file_deleted: {
    icon: Trash2,
    tone: 'warn',
    phrase: (item) => {
      const name = typeof item.detail?.name === 'string' && item.detail.name ? item.detail.name : 'a file';
      return `deleted ${name}`;
    },
  },
};

const FALLBACK: ActivityMeta = { icon: DoorOpen, tone: 'neutral', phrase: () => 'updated the room' };

export function describeActivity(item: ActivityItem): string {
  const meta = META[item.type] ?? FALLBACK;
  return meta.phrase(item);
}

export function ActivityFeed({
  items,
  showRoom = false,
  className,
}: {
  items: ActivityItem[];
  showRoom?: boolean;
  className?: string;
}) {
  return (
    <ol className={cn('flex flex-col', className)}>
      {items.map((item, index) => {
        const meta = META[item.type] ?? FALLBACK;
        const Icon = meta.icon;
        return (
          <li key={item.id} className="relative flex gap-3.5 pb-5 last:pb-0">
            {index < items.length - 1 ? (
              <span aria-hidden className="absolute left-[17px] top-9 h-[calc(100%-28px)] w-px bg-line" />
            ) : null}
            <span
              className={cn(
                'relative z-10 flex size-9 shrink-0 items-center justify-center rounded-full ring-4 ring-surface',
                TONE_CLASSES[meta.tone],
              )}
            >
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="text-[13.5px] leading-snug text-ink-2">
                <strong className="font-medium text-ink">{item.actorName}</strong> {describeActivity(item)}
                {showRoom && item.roomName ? (
                  <>
                    {' '}
                    in{' '}
                    <a
                      href={`/rooms/${item.roomId}`}
                      className="font-medium text-ink underline decoration-line-strong underline-offset-2 transition-colors hover:text-accent"
                    >
                      {item.roomName}
                    </a>
                  </>
                ) : null}
              </p>
              <p className="mt-0.5 text-[12px] text-ink-3" title={new Date(item.createdAt).toLocaleString()}>
                {relativeTime(item.createdAt)}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
