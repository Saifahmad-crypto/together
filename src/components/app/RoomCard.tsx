import type { ReactNode } from 'react';
import { ArrowUpRight, Clock3, Crown, Users } from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/feedback';
import { CopyButton } from '@/components/ui/CopyButton';
import { cn } from '@/lib/cn';
import { formatCodeForDisplay, relativeTime } from '@/lib/format';
import type { RoomSummary } from '@/lib/types';

export function RoleBadge({ isOwner, className }: { isOwner: boolean; className?: string }) {
  return isOwner ? (
    <Badge tone="accent" icon={<Crown className="size-3" aria-hidden />} className={className}>
      Owner
    </Badge>
  ) : (
    <Badge tone="neutral" className={className}>
      Member
    </Badge>
  );
}

/** Compact card used in the dashboard's "Recent rooms" row. */
export function RecentRoomCard({ room }: { room: RoomSummary }) {
  return (
    <div className="group relative flex min-w-[248px] flex-1 flex-col rounded-2xl border border-line bg-surface p-4 transition-all duration-300 ease-soft hover:-translate-y-0.5 hover:border-line-strong hover:shadow-[0_18px_40px_-28px_rgba(28,20,10,0.4)]">
      <div className="flex items-center justify-between gap-3">
        <span className="rounded-lg bg-surface-2 px-2 py-1 font-mono text-[11.5px] tracking-[0.08em] text-ink-2">
          {formatCodeForDisplay(room.code)}
        </span>
        <span
          aria-hidden
          className="inline-flex size-7 items-center justify-center rounded-full text-ink-3 transition-all duration-300 group-hover:bg-accent group-hover:text-accent-ink"
        >
          <ArrowUpRight className="size-4" />
        </span>
      </div>
      <h3 className="mt-3.5 truncate text-[15px] font-semibold tracking-tight text-ink">
        <a
          href={`/rooms/${room.id}`}
          className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-accent"
        >
          {room.name}
        </a>
      </h3>
      <p className="mt-1 flex items-center gap-3 text-[12px] text-ink-3">
        <span className="inline-flex items-center gap-1.5">
          <Users className="size-3.5" aria-hidden />
          {room.memberCount} {room.memberCount === 1 ? 'member' : 'members'}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Clock3 className="size-3.5" aria-hidden />
          {relativeTime(room.lastAccessedAt)}
        </span>
      </p>
    </div>
  );
}

/** Full card used on My Rooms and in the dashboard's room lists. */
export function RoomCard({
  room,
  actions,
  footerNote,
}: {
  room: RoomSummary;
  actions?: ReactNode;
  footerNote?: ReactNode;
}) {
  return (
    <article className="group relative flex flex-col rounded-3xl border border-line bg-surface p-5 transition-all duration-300 ease-soft hover:border-line-strong hover:shadow-[0_24px_50px_-36px_rgba(28,20,10,0.4)] sm:p-6">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-2">
          <RoleBadge isOwner={room.isOwner} />
          <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-3">
            <Users className="size-3.5" aria-hidden />
            {room.memberCount}
          </span>
        </div>
        <div className="relative z-10">
          <CopyButton
            value={formatCodeForDisplay(room.code)}
            label={formatCodeForDisplay(room.code)}
            copiedLabel="Copied"
            variant="ghost"
            size="sm"
            className="h-8 bg-surface-2 px-3 font-mono text-[12px] tracking-[0.06em] text-ink-2 hover:bg-line hover:text-ink"
          />
        </div>
      </div>

      <h3 className="display mt-4 text-[27px] leading-[1.08] text-ink">
        <a
          href={`/rooms/${room.id}`}
          className="rounded-sm outline-none after:absolute after:inset-0 after:rounded-3xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-accent"
        >
          {room.name}
        </a>
      </h3>

      {room.description ? (
        <p className="mt-2 line-clamp-2 text-[13.5px] leading-relaxed text-ink-2">{room.description}</p>
      ) : (
        <p className="mt-2 text-[13.5px] italic leading-relaxed text-ink-3">No description yet.</p>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] text-ink-3">
        {room.isOwner ? (
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="size-3.5" aria-hidden />
            Created {relativeTime(room.createdAt)}
          </span>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5">
              <Avatar name={room.owner.displayName} avatarUrl={room.owner.avatarUrl} color={room.owner.avatarColor} size="xs" className="size-4! text-[7px]!" />
              {room.owner.displayName}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="size-3.5" aria-hidden />
              Joined {relativeTime(room.joinedAt)}
            </span>
          </>
        )}
      </div>

      {(actions || footerNote) && (
        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <div className="relative z-10 flex flex-wrap items-center gap-2">
            <a
              href={`/rooms/${room.id}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ink px-4 text-[13px] font-medium text-bg transition-all hover:opacity-90 active:scale-[0.97]"
            >
              Open room
              <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
            {actions}
          </div>
          {footerNote ? <div className="relative z-10 text-[12px] text-ink-3">{footerNote}</div> : null}
        </div>
      )}
    </article>
  );
}

export function RoomCardSkeleton({ className }: { className?: string }) {
  return (
    <div className={cn('rounded-3xl border border-line bg-surface p-5 sm:p-6', className)} aria-hidden>
      <div className="flex items-center justify-between">
        <div className="skeleton h-6 w-20 rounded-full" />
        <div className="skeleton h-8 w-24 rounded-full" />
      </div>
      <div className="skeleton mt-5 h-7 w-2/3" />
      <div className="skeleton mt-3 h-4 w-full" />
      <div className="skeleton mt-2 h-4 w-4/5" />
      <div className="mt-6 flex items-center gap-2 border-t border-line pt-4">
        <div className="skeleton h-9 w-28 rounded-full" />
        <div className="skeleton h-9 w-20 rounded-full" />
      </div>
    </div>
  );
}
