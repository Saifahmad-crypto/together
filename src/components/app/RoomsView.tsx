import { useCallback, useEffect, useRef, useState } from 'react';
import { Crown, FolderOpen, LogOut, Plus, Trash2, UserPlus, Users } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { EmptyState, ErrorState, Skeleton } from '@/components/ui/feedback';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { CreateRoomDialog } from './CreateRoomDialog';
import { RoomCard, RoomCardSkeleton } from './RoomCard';
import { apiFetch, ApiRequestError, errorMessage } from '@/lib/api-client';
import { consumeFlash } from '@/lib/flash';
import { formatCodeForDisplay } from '@/lib/format';
import type { MyRoomsData, RoomSummary } from '@/lib/types';

interface PendingAction {
  room: RoomSummary;
  action: 'delete' | 'leave';
}

function RoomsInner() {
  const { toast } = useToast();
  const [data, setData] = useState<MyRoomsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const autoOpened = useRef(false);

  const load = useCallback(async (mode: 'initial' | 'retry' = 'initial') => {
    if (mode === 'retry') setRetrying(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<MyRoomsData>('/api/rooms');
      setData(result);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.assign('/login?next=%2Frooms');
        return;
      }
      setError(errorMessage(err, 'We couldn’t load your rooms. Please try again.'));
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

  useEffect(() => {
    if (autoOpened.current || loading || error) return;
    if (new URLSearchParams(window.location.search).get('new') === '1') {
      autoOpened.current = true;
      setCreateOpen(true);
    }
  }, [loading, error]);

  function closeCreate() {
    setCreateOpen(false);
    if (window.location.search.includes('new=')) window.history.replaceState(null, '', '/rooms');
  }

  async function confirmPending() {
    if (!pending) return;
    const { room, action } = pending;
    try {
      if (action === 'delete') {
        await apiFetch(`/api/rooms/${room.id}`, { method: 'DELETE' });
      } else {
        await apiFetch(`/api/rooms/${room.id}/leave`, { method: 'POST' });
      }
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          window.location.assign('/login?next=%2Frooms');
          return;
        }
        if (err.code === 'ROOM_NOT_FOUND' || err.code === 'NOT_FOUND') {
          // The room is already gone (or was never accessible) — refresh quietly.
          setData((current) =>
            current
              ? {
                  owned: current.owned.filter((item) => item.id !== room.id),
                  joined: current.joined.filter((item) => item.id !== room.id),
                }
              : current,
          );
          setPending(null);
          toast({ tone: 'info', title: 'That room was already gone', description: 'Your list has been refreshed.' });
          return;
        }
        throw new Error(err.message);
      }
      throw err;
    }
    setData((current) =>
      current
        ? {
            owned: action === 'delete' ? current.owned.filter((item) => item.id !== room.id) : current.owned,
            joined: action === 'delete' ? current.joined.filter((item) => item.id !== room.id) : current.joined.filter((item) => item.id !== room.id),
          }
        : current,
    );
    setPending(null);
    toast(
      action === 'delete'
        ? { tone: 'success', title: 'Room deleted', description: `“${room.name}” and its invitations are gone for everyone.` }
        : { tone: 'success', title: 'You left the room', description: `You’re no longer a member of “${room.name}”.` },
    );
  }

  return (
    <div className="flex flex-col gap-8 sm:gap-10">
      <header className="flex animate-rise flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="eyebrow">Your rooms</p>
          <h1 className="display mt-3 text-[clamp(2.5rem,5.4vw,3.9rem)] leading-[1.02] text-ink">
            My rooms<em className="italic text-accent">.</em>
          </h1>
          <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-ink-2">
            Rooms you created, and rooms you joined with a code or an invitation. Owners manage invitations and details;
            members can open a room or leave it.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Button size="lg" icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
            New room
          </Button>
          <ButtonLink href="/join" size="lg" variant="outline" icon={<UserPlus className="size-4" />}>
            Join a room
          </ButtonLink>
        </div>
      </header>

      {loading ? (
        <div className="flex flex-col gap-8" aria-busy="true" aria-label="Loading your rooms">
          {[0, 1].map((section) => (
            <section key={section} className="flex flex-col gap-4">
              <Skeleton className="h-4 w-36" />
              <div className="grid gap-4 sm:grid-cols-2">
                <RoomCardSkeleton />
                <RoomCardSkeleton />
              </div>
            </section>
          ))}
        </div>
      ) : error || !data ? (
        <ErrorState
          title="Your rooms didn’t load"
          message={error ?? 'Something went wrong. Please try again.'}
          onRetry={() => void load('retry')}
          retrying={retrying}
          className="mx-auto w-full max-w-xl"
        />
      ) : (
        <>
          <section aria-labelledby="owned-rooms-heading" className="flex animate-rise flex-col gap-4 [animation-delay:60ms]">
            <div className="flex items-center justify-between gap-4">
              <h2 id="owned-rooms-heading" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                <Crown className="size-4 text-accent" aria-hidden />
                Rooms you own
              </h2>
              <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-ink-2">
                {data.owned.length}
              </span>
            </div>
            {data.owned.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-line-strong bg-surface/60">
                <EmptyState
                  icon={<FolderOpen className="size-5" aria-hidden />}
                  title="No rooms of your own yet"
                  description="Create a room and you’ll become its owner. You can invite people, edit the name and description, and delete it when it’s no longer needed."
                  action={
                    <Button icon={<Plus className="size-4" />} onClick={() => setCreateOpen(true)}>
                      Create your first room
                    </Button>
                  }
                />
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {data.owned.map((room) => (
                  <RoomCard
                    key={room.id}
                    room={room}
                    actions={
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Trash2 className="size-3.5" />}
                        className="text-danger hover:bg-danger-soft hover:text-danger"
                        onClick={() => setPending({ room, action: 'delete' })}
                      >
                        Delete
                      </Button>
                    }
                    footerNote="You manage invites & details"
                  />
                ))}
              </div>
            )}
          </section>

          <section aria-labelledby="joined-rooms-heading" className="flex animate-rise flex-col gap-4 [animation-delay:120ms]">
            <div className="flex items-center justify-between gap-4">
              <h2 id="joined-rooms-heading" className="flex items-center gap-2 text-[13px] font-semibold uppercase tracking-[0.12em] text-ink-2">
                <Users className="size-4 text-ink-3" aria-hidden />
                Rooms you’ve joined
              </h2>
              <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-ink-2">
                {data.joined.length}
              </span>
            </div>
            {data.joined.length === 0 ? (
              <div className="rounded-3xl border border-dashed border-line-strong bg-surface/60">
                <EmptyState
                  icon={<UserPlus className="size-5" aria-hidden />}
                  title="You haven’t joined any rooms yet"
                  description="Got a room code or an invitation link from someone? Use it to preview the room and join."
                  action={
                    <ButtonLink href="/join" variant="outline" icon={<UserPlus className="size-4" />}>
                      Join with a code or link
                    </ButtonLink>
                  }
                />
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                {data.joined.map((room) => (
                  <RoomCard
                    key={room.id}
                    room={room}
                    actions={
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<LogOut className="size-3.5" />}
                        className="text-danger hover:bg-danger-soft hover:text-danger"
                        onClick={() => setPending({ room, action: 'leave' })}
                      >
                        Leave
                      </Button>
                    }
                    footerNote="You’re a member"
                  />
                ))}
              </div>
            )}
          </section>
        </>
      )}

      <CreateRoomDialog open={createOpen} onClose={closeCreate} />

      <ConfirmDialog
        open={pending?.action === 'delete'}
        onClose={() => setPending(null)}
        onConfirm={confirmPending}
        title="Delete this room?"
        description={
          pending
            ? `“${pending.room.name}” and everything in it will be permanently removed for you and every member.`
            : undefined
        }
        confirmLabel="Delete room for everyone"
        confirmLabelBusy="Deleting…"
        icon={<Trash2 className="size-4" aria-hidden />}
        requireText={pending?.room.name ?? ''}
        requireLabel={pending ? `Type “${pending.room.name}” to confirm` : undefined}
        requirePlaceholder={pending?.room.name}
      >
        {pending ? (
          <ul className="space-y-1.5 rounded-2xl bg-surface-2 px-4 py-3 text-[13px]">
            <li>· {pending.room.memberCount} {pending.room.memberCount === 1 ? 'member' : 'members'} will lose access</li>
            <li>· All invitation links stop working immediately</li>
            <li>· Room code <span className="font-mono text-ink">{formatCodeForDisplay(pending.room.code)}</span> is retired</li>
          </ul>
        ) : null}
      </ConfirmDialog>

      <ConfirmDialog
        open={pending?.action === 'leave'}
        onClose={() => setPending(null)}
        onConfirm={confirmPending}
        title="Leave this room?"
        description={pending ? `You’ll lose access to “${pending.room.name}” until someone invites you again.` : undefined}
        confirmLabel="Leave room"
        confirmLabelBusy="Leaving…"
        icon={<LogOut className="size-4" aria-hidden />}
      >
        <p>
          The room’s owner keeps the room and its other members. If you have the room code or an active invitation link,
          you can rejoin later — unless the owner has revoked access.
        </p>
      </ConfirmDialog>
    </div>
  );
}

export function RoomsView() {
  return (
    <ToastProvider>
      <RoomsInner />
    </ToastProvider>
  );
}
