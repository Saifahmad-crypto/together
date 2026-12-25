import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Clock3,
  DoorOpen,
  Plus,
  QrCode,
  RefreshCw,
  Sparkles,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/feedback';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { ActivityFeed } from './ActivityFeed';
import { RoomCard, RoomCardSkeleton, RecentRoomCard } from './RoomCard';
import { CreateRoomDialog } from './CreateRoomDialog';
import { apiFetch, ApiRequestError, errorMessage } from '@/lib/api-client';
import { consumeFlash } from '@/lib/flash';
import type { DashboardData } from '@/lib/types';

function greetingFor(date: Date): string {
  const hour = date.getHours();
  if (hour < 5) return 'Still up';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function longDate(date: Date): string {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(date);
}

function DashboardSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true" aria-label="Loading your dashboard">
      <div>
        <Skeleton className="h-4 w-44" />
        <Skeleton className="mt-4 h-12 w-80 max-w-full" />
        <Skeleton className="mt-3 h-4 w-96 max-w-full" />
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {[0, 1, 2].map((index) => (
          <div key={index} className="rounded-3xl border border-line bg-surface p-5">
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="mt-4 h-9 w-16" />
            <Skeleton className="mt-3 h-3 w-32" />
          </div>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.55fr_1fr]">
        <RoomCardSkeleton />
        <div className="rounded-3xl border border-line bg-surface p-6">
          <Skeleton className="h-4 w-32" />
          <div className="mt-6 space-y-5">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="flex gap-3.5">
                <Skeleton className="size-9 rounded-full" />
                <div className="flex-1">
                  <Skeleton className="h-3.5 w-4/5" />
                  <Skeleton className="mt-2 h-3 w-16" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function DashboardInner() {
  const { toast } = useToast();
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [now] = useState(() => new Date());
  const autoOpened = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'retry' = 'initial') => {
    if (mode === 'retry') setRetrying(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<DashboardData>('/api/dashboard');
      setData(result);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.assign('/login?next=%2Fdashboard');
        return;
      }
      setError(errorMessage(err, 'We couldn’t load your dashboard. Please try again.'));
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const flash = consumeFlash();
    if (flash) toast(flash);
  }, [load, toast]);

  // `/dashboard?new=1` (from the landing page and nav links) opens the create dialog.
  useEffect(() => {
    if (autoOpened.current || loading || error) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('new') === '1') {
      autoOpened.current = true;
      setCreateOpen(true);
    }
  }, [loading, error]);

  function closeCreate() {
    setCreateOpen(false);
    if (window.location.search.includes('new=1')) {
      window.history.replaceState(null, '', '/dashboard');
    }
  }

  if (loading) return <DashboardSkeleton />;

  if (error || !data) {
    return (
      <div className="pt-6">
        <ErrorState
          title="Your dashboard didn’t load"
          message={error ?? 'Something went wrong. Please try again.'}
          onRetry={() => void load('retry')}
          retrying={retrying}
          className="mx-auto max-w-xl"
        />
      </div>
    );
  }

  const { profile, rooms, activity, stats } = data;
  const firstName = profile.displayName.trim().split(/\s+/)[0] || profile.displayName;
  const isEmpty = stats.total === 0;

  return (
    <div className="flex flex-col gap-8 sm:gap-10">
      {/* Greeting */}
      <header className="flex animate-rise flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="eyebrow">{longDate(now)}</p>
          <h1 className="display mt-3 text-[clamp(2.5rem,5.4vw,3.9rem)] leading-[1.02] text-ink">
            {greetingFor(now)}, <em className="italic text-accent">{firstName}.</em>
          </h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-ink-2">
            {isEmpty
              ? 'Your rooms will live here. Create your first one and invite the people who belong in it.'
              : stats.owned > 0
                ? 'Here’s what’s happening across your rooms. Open one to pick up where you left off.'
                : 'Here’s what’s happening in the rooms you’ve joined.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button size="lg" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
            New room
          </Button>
          <ButtonLink href="/join" size="lg" variant="outline" icon={<UserPlus className="size-4" />}>
            Join with a code
          </ButtonLink>
        </div>
      </header>

      {/* Stats */}
      <section aria-label="Room summary" className="grid animate-rise gap-3 [animation-delay:80ms] sm:grid-cols-3">
        {[
          { label: 'Rooms in total', value: stats.total, hint: 'Everything you belong to', icon: DoorOpen },
          { label: 'Rooms you own', value: stats.owned, hint: 'You control invites and details', icon: Sparkles },
          { label: 'Rooms joined', value: stats.shared, hint: 'Rooms others invited you to', icon: Users },
        ].map((tile) => {
          const Icon = tile.icon;
          return (
            <div key={tile.label} className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3">
                <p className="text-[13px] font-medium text-ink-2">{tile.label}</p>
                <span className="flex size-8 items-center justify-center rounded-xl bg-surface-2 text-ink-2">
                  <Icon className="size-4" aria-hidden />
                </span>
              </div>
              <p className="display mt-3 text-[42px] leading-none text-ink">{tile.value}</p>
              <p className="mt-2 text-[12px] text-ink-3">{tile.hint}</p>
            </div>
          );
        })}
      </section>

      {isEmpty ? (
        /* First-run onboarding */
        <section className="animate-rise [animation-delay:140ms]">
          <div className="paper-grain relative overflow-hidden rounded-[32px] border border-line bg-surface p-6 sm:p-10">
            <div
              aria-hidden
              className="pointer-events-none absolute -right-24 -top-24 size-[340px] rounded-full bg-[radial-gradient(circle,var(--accent-soft),transparent_68%)]"
            />
            <div className="relative grid gap-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-center">
              <div>
                <span className="inline-flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong dark:text-accent">
                  <DoorOpen className="size-6" aria-hidden />
                </span>
                <h2 className="display mt-5 text-[clamp(2rem,3.6vw,2.8rem)] leading-[1.05] text-ink">
                  Start with your <em className="italic text-accent">first room.</em>
                </h2>
                <p className="mt-4 max-w-md text-[14.5px] leading-relaxed text-ink-2">
                  A room is a private space with its own code and invitation link. Name it, share it, and everyone you
                  invite lands in the same place.
                </p>
                <div className="mt-7 flex flex-col gap-2.5 sm:flex-row">
                  <Button size="lg" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
                    Create a room
                  </Button>
                  <ButtonLink href="/join" size="lg" variant="outline" icon={<UserPlus className="size-4" />}>
                    I have an invitation
                  </ButtonLink>
                </div>
              </div>

              <ol className="flex flex-col gap-3">
                {[
                  { icon: DoorOpen, title: 'Name your room', body: 'A name and an optional line of context.' },
                  { icon: QrCode, title: 'Get a code and a link', body: 'Generated securely on the server, instantly.' },
                  { icon: Users, title: 'Invite your people', body: 'Share the code, the link or the QR. You stay in control.' },
                ].map((step, index) => {
                  const Icon = step.icon;
                  return (
                    <li key={step.title} className="flex items-center gap-4 rounded-2xl border border-line bg-bg/60 px-4 py-3.5">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface text-ink-2">
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-medium text-ink">
                          <span className="mr-1.5 font-mono text-[11px] text-ink-3">0{index + 1}</span>
                          {step.title}
                        </p>
                        <p className="text-[12.5px] text-ink-2">{step.body}</p>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </section>
      ) : (
        <>
          {/* Recent rooms */}
          {rooms.recent.length > 0 ? (
            <section aria-labelledby="recent-heading" className="animate-rise [animation-delay:110ms]">
              <div className="mb-3.5 flex items-center justify-between gap-4">
                <h2 id="recent-heading" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                  <Clock3 className="size-4 text-ink-3" aria-hidden />
                  Recent rooms
                </h2>
                <a href="/rooms" className="inline-flex items-center gap-1 text-[13px] font-medium text-ink-2 transition-colors hover:text-ink">
                  All rooms
                  <ArrowRight className="size-3.5" aria-hidden />
                </a>
              </div>
              <div className="no-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0 lg:grid-cols-4">
                {rooms.recent.map((room) => (
                  <RecentRoomCard key={room.id} room={room} />
                ))}
              </div>
            </section>
          ) : null}

          <div className="grid gap-5 lg:grid-cols-[1.55fr_1fr] lg:items-start">
            {/* Owned rooms */}
            <section aria-labelledby="owned-heading" className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-4">
                <h2 id="owned-heading" className="text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                  Rooms you own
                </h2>
                <span className="text-[12.5px] text-ink-3">{stats.owned} total</span>
              </div>
              {rooms.owned.length === 0 ? (
                <div className="rounded-3xl border border-dashed border-line-strong bg-surface/60">
                  <EmptyState
                    icon={<Sparkles className="size-5" aria-hidden />}
                    title="You haven’t created a room yet"
                    description="Rooms you create appear here. You’ll be able to invite people, edit the details and manage links."
                    action={
                      <Button icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
                        Create a room
                      </Button>
                    }
                  />
                </div>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  {rooms.owned.map((room) => (
                    <RoomCard key={room.id} room={room} />
                  ))}
                </div>
              )}
            </section>

            {/* Activity */}
            <section aria-labelledby="activity-heading" className="flex flex-col gap-4 lg:sticky lg:top-8">
              <div className="flex items-center justify-between gap-4">
                <h2 id="activity-heading" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                  <Activity className="size-4 text-ink-3" aria-hidden />
                  Recent activity
                </h2>
                {activity.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => void load('retry')}
                    disabled={retrying}
                    aria-label="Refresh activity"
                    title="Refresh"
                    className="inline-flex size-8 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw className={retrying ? 'size-3.5 animate-spin' : 'size-3.5'} aria-hidden />
                  </button>
                ) : null}
              </div>
              <div className="rounded-3xl border border-line bg-surface p-5 sm:p-6">
                {activity.length > 0 ? (
                  <ActivityFeed items={activity} showRoom />
                ) : (
                  <EmptyState
                    className="py-8"
                    icon={<Activity className="size-5" aria-hidden />}
                    title="Nothing has happened yet"
                    description="When people join, leave or invite others, it shows up here."
                  />
                )}
              </div>
            </section>
          </div>

          {/* Joined rooms */}
          {rooms.joined.length > 0 ? (
            <section aria-labelledby="joined-heading" className="flex flex-col gap-4">
              <div className="flex items-center justify-between gap-4">
                <h2 id="joined-heading" className="text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                  Rooms you’ve joined
                </h2>
                <span className="text-[12.5px] text-ink-3">{stats.shared} total</span>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                {rooms.joined.map((room) => (
                  <RoomCard key={room.id} room={room} />
                ))}
              </div>
              <p className="text-[12.5px] text-ink-3">
                Want to leave a room or manage the ones you own?{' '}
                <a href="/rooms" className="font-medium text-ink underline decoration-line-strong underline-offset-2 hover:text-accent">
                  Open My rooms
                </a>
                .
              </p>
            </section>
          ) : null}
        </>
      )}

      <CreateRoomDialog open={createOpen} onClose={closeCreate} />
    </div>
  );
}

export function DashboardView() {
  return (
    <ToastProvider>
      <DashboardInner />
    </ToastProvider>
  );
}
