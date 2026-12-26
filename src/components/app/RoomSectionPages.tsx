import { useEffect, useState } from 'react';
import { ArrowLeft, FolderOpen, MessageSquare, Pencil, Settings, Users } from 'lucide-react';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { Button } from '@/components/ui/Button';
import { Badge, ErrorState, Skeleton } from '@/components/ui/feedback';
import { SharedFilesSection } from '@/components/files/SharedFilesSection';
import { ChatSection } from './ChatSection';
import { MembersView } from './MembersView';
import { NotificationCenter } from '@/components/ui/NotificationCenter';
import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import { formatCodeForDisplay, formatDate } from '@/lib/format';
import { cn } from '@/lib/cn';
import type { RoomDetail } from '@/lib/types';

export type RoomSection = 'overview' | 'files' | 'chat' | 'members' | 'settings';

const SECTIONS: Array<{ id: RoomSection; label: string; href: (roomId: string) => string; icon: typeof FolderOpen }> = [
  { id: 'overview', label: 'Overview', href: (id) => `/rooms/${id}`, icon: ArrowLeft },
  { id: 'files', label: 'Files', href: (id) => `/rooms/${id}/files`, icon: FolderOpen },
  { id: 'chat', label: 'Chat', href: (id) => `/rooms/${id}/chat`, icon: MessageSquare },
  { id: 'members', label: 'Members', href: (id) => `/rooms/${id}/members`, icon: Users },
  { id: 'settings', label: 'Settings', href: (id) => `/rooms/${id}/settings`, icon: Settings },
];

function RoomSubNav({ roomId, active }: { roomId: string; active: RoomSection }) {
  return (
    <nav aria-label="Room sections" className="no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1">
      {SECTIONS.map((section) => {
        const Icon = section.icon;
        const isActive = section.id === active;
        return (
          <a
            key={section.id}
            href={section.href(roomId)}
            aria-current={isActive ? 'page' : undefined}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-accent',
              isActive ? 'bg-ink text-bg' : 'border border-line bg-surface text-ink-2 hover:border-line-strong hover:text-ink'
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {section.label}
          </a>
        );
      })}
    </nav>
  );
}

function PageShell({ roomId, roomName, section, children }: { roomId: string; roomName: string; section: RoomSection; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5">
      <header>
        <a href="/rooms" className="inline-flex items-center gap-1.5 rounded-full text-[13px] font-medium text-ink-2 transition-colors hover:text-ink">
          <ArrowLeft className="size-3.5" aria-hidden /> All rooms
        </a>
        <h1 className="display mt-3 break-words text-[clamp(1.9rem,4.5vw,3rem)] leading-[1.05] text-ink">{roomName}</h1>
      </header>
      <RoomSubNav roomId={roomId} active={section} />
      {children}
    </div>
  );
}

export function NotificationsPage() {
  return (
    <ToastProvider>
      <div className="mx-auto max-w-2xl">
        <NotificationCenter roomId={null} isMember={false} />
      </div>
    </ToastProvider>
  );
}

export function RoomFilesPage({ roomId, roomName }: { roomId: string; roomName: string }) {
  return (
    <ToastProvider>
      <PageShell roomId={roomId} roomName={roomName} section="files">
        <SharedFilesSection roomId={roomId} />
      </PageShell>
    </ToastProvider>
  );
}

export function RoomChatPage({ roomId, roomName }: { roomId: string; roomName: string }) {
  return (
    <ToastProvider>
      <PageShell roomId={roomId} roomName={roomName} section="chat">
        <section aria-label="Room chat" className="card-surface p-4 sm:p-6">
          <ChatSection roomId={roomId} isMember />
        </section>
      </PageShell>
    </ToastProvider>
  );
}

export function RoomMembersPage({ roomId, roomName }: { roomId: string; roomName: string }) {
  return (
    <ToastProvider>
      <PageShell roomId={roomId} roomName={roomName} section="members">
        <section aria-label="Room members" className="card-surface p-4 sm:p-6">
          <MembersView roomId={roomId} />
        </section>
      </PageShell>
    </ToastProvider>
  );
}

function RoomSettingsInner({ roomId, roomName }: { roomId: string; roomName: string }) {
  const { toast } = useToast();
  const [detail, setDetail] = useState<RoomDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editOpen, setEditOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await apiFetch<RoomDetail>(`/api/rooms/${roomId}`);
        if (!cancelled) setDetail(result);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof ApiRequestError && err.status === 401) {
          window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${roomId}/settings`)}`);
          return;
        }
        setError(errorMessage(err, 'We could not load these room settings.'));
      }
    })();
    return () => { cancelled = true; };
  }, [roomId]);

  if (error) return <ErrorState title="Room settings did not load" message={error} onRetry={() => window.location.reload()} />;
  if (!detail) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true" aria-label="Loading room settings">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  }

  return (
    <PageShell roomId={roomId} roomName={detail.name || roomName} section="settings">
      <section aria-label="Room details" className="card-surface p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-ink">
              <Settings className="size-4 text-accent" aria-hidden /> Room details
            </h2>
            <p className="mt-1 text-[13px] text-ink-2">Code, membership and storage for this room.</p>
          </div>
          <Badge tone="neutral">Private room</Badge>
        </div>
        <dl className="mt-5 grid gap-4 text-[13px] sm:grid-cols-3">
          <div>
            <dt className="text-ink-3">Room code</dt>
            <dd className="mt-1 font-mono text-[15px] text-ink">{formatCodeForDisplay(detail.code)}</dd>
          </div>
          <div>
            <dt className="text-ink-3">Members</dt>
            <dd className="mt-1 text-ink">{detail.memberCount}</dd>
          </div>
          <div>
            <dt className="text-ink-3">Created</dt>
            <dd className="mt-1 text-ink">{formatDate(detail.createdAt)}</dd>
          </div>
          <div className="sm:col-span-3">
            <dt className="text-ink-3">Description</dt>
            <dd className="mt-1 text-ink">{detail.description || 'No description yet.'}</dd>
          </div>
        </dl>
        {detail.isOwner ? (
          <div className="mt-6">
            <Button variant="outline" icon={<Pencil className="size-4" />} onClick={() => setEditOpen(true)}>
              Edit room details
            </Button>
          </div>
        ) : (
          <p className="mt-6 rounded-xl bg-surface-2/60 px-4 py-3 text-[13px] text-ink-2">
            Only the room owner can change these details.
          </p>
        )}
      </section>
      {detail.isOwner ? (
        <RoomSettingsDialog detail={detail} open={editOpen} onClose={() => setEditOpen(false)} onSaved={(patch) => {
          setDetail((cur) => (cur ? { ...cur, ...patch, updatedAt: new Date().toISOString() } : cur));
          setEditOpen(false);
          toast({ tone: 'success', title: 'Room updated', description: 'Your changes are live for every member.' });
        }} />
      ) : null}
    </PageShell>
  );
}

// Lazy-loaded to avoid pulling the whole room-detail monolith into other pages'
// bundles at module scope via a static import cycle; resolved dynamically.
function RoomSettingsDialog(props: { detail: RoomDetail; open: boolean; onClose: () => void; onSaved: (patch: { name: string; description: string | null; storageQuotaBytes: number | null }) => void }) {
  const [DialogImpl, setDialogImpl] = useState<React.ComponentType<typeof props> | null>(null);
  useEffect(() => {
    let cancelled = false;
    import('./RoomDetailView').then((mod) => {
      if (!cancelled) setDialogImpl(() => mod.EditRoomDialog as React.ComponentType<typeof props>);
    });
    return () => { cancelled = true; };
  }, []);
  if (!DialogImpl) return null;
  return <DialogImpl {...props} />;
}

export function CreateRoomPage() {
  return (
    <ToastProvider>
      <CreateRoomDialogLazy />
    </ToastProvider>
  );
}

function CreateRoomDialogLazy() {
  const [open, setOpen] = useState(true);
  return (
    <CreateRoomDialogImport
      open={open}
      onClose={() => {
        setOpen(false);
        window.location.assign('/rooms');
      }}
    />
  );
}

function CreateRoomDialogImport(props: { open: boolean; onClose: () => void }) {
  const [Comp, setComp] = useState<React.ComponentType<typeof props> | null>(null);
  useEffect(() => {
    let cancelled = false;
    import('./CreateRoomDialog').then((mod) => {
      if (!cancelled) setComp(() => mod.CreateRoomDialog as React.ComponentType<typeof props>);
    });
    return () => { cancelled = true; };
  }, []);
  if (!Comp) return null;
  return <Comp {...props} />;
}

export function RoomSettingsPage({ roomId, roomName }: { roomId: string; roomName: string }) {
  return (
    <ToastProvider>
      <RoomSettingsInner roomId={roomId} roomName={roomName} />
    </ToastProvider>
  );
}
