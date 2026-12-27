import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Activity as ActivityIcon,
  ArrowLeft,
  Ban,
  Check,
  Clock3,
  Crown,
  Hash,
  Link2,
  Lock,
  LogOut,
  Mail,
  Pencil,
  Plus,
  QrCode as QrCodeIcon,
  RefreshCw,
  Share2,
  Trash2,
  UserPlus,
  Users,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/feedback';
import { Button, ButtonLink } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { CopyButton } from '@/components/ui/CopyButton';
import { Dialog } from '@/components/ui/Dialog';
import { ErrorState, Skeleton } from '@/components/ui/feedback';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { QrCode } from '@/components/ui/QrCode';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { FormBanner } from '@/components/auth/GoogleButton';
import { ActivityFeed } from './ActivityFeed';
import { ChatSection } from './ChatSection';
import { RoleBadge } from './RoomCard';
import { SharedFilesSection } from '@/components/files/SharedFilesSection';
import { ActivityTimeline } from './ActivityTimeline';
import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import { useRealtimeNotifications } from '@/lib/use-realtime-notifications';
import { setFlash } from '@/lib/flash';
import { formatCodeForDisplay, formatDate, relativeTime, timeUntil } from '@/lib/format';
import type { InvitationInfo, InvitationStatus, RoomMemberInfo, RoomDetail } from '@/lib/types';

// ---------------------------------------------------------------------------
// Small presentational helpers
// ---------------------------------------------------------------------------

const STATUS_META: Record<InvitationStatus, { label: string; tone: 'good' | 'neutral' | 'danger' }> = {
  active: { label: 'Active', tone: 'good' },
  expired: { label: 'Expired', tone: 'neutral' },
  exhausted: { label: 'Used up', tone: 'neutral' },
  revoked: { label: 'Revoked', tone: 'danger' },
};

function inviteUses(invitation: InvitationInfo): string {
  if (invitation.maxUses === null) {
    return invitation.useCount === 0 ? 'Unlimited uses' : `${invitation.useCount} ${invitation.useCount === 1 ? 'use' : 'uses'}`;
  }
  return `${invitation.useCount} of ${invitation.maxUses} ${invitation.maxUses === 1 ? 'use' : 'uses'}`;
}

function inviteAudience(invitation: InvitationInfo): string {
  return invitation.email ? `Sent to ${invitation.email}` : 'Anyone with the link';
}

function inviteExpiry(invitation: InvitationInfo): string {
  if (!invitation.expiresAt) return 'Never expires';
  if (invitation.status === 'expired') return `Expired ${relativeTime(invitation.expiresAt)}`;
  return `Expires ${timeUntil(invitation.expiresAt)}`;
}

function DetailSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true" aria-label="Loading room">
      <div>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-6 h-6 w-40 rounded-full" />
        <Skeleton className="mt-4 h-12 w-2/3" />
        <Skeleton className="mt-4 h-4 w-1/2" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.55fr_1fr]">
        <div className="flex flex-col gap-5">
          <div className="rounded-3xl border border-line bg-surface p-6">
            <Skeleton className="h-5 w-32" />
            <Skeleton className="mt-5 h-12 w-full rounded-2xl" />
            <Skeleton className="mt-4 h-16 w-full rounded-2xl" />
            <Skeleton className="mt-3 h-16 w-full rounded-2xl" />
          </div>
        </div>
        <div className="flex flex-col gap-5">
          <div className="rounded-3xl border border-line bg-surface p-6">
            <Skeleton className="h-5 w-24" />
            <Skeleton className="mt-5 h-12 w-48" />
            <Skeleton className="mt-4 h-9 w-full rounded-full" />
          </div>
          <div className="rounded-3xl border border-line bg-surface p-6">
            <Skeleton className="h-5 w-24" />
            <div className="mt-5 space-y-4">
              {[0, 1, 2].map((index) => (
                <div key={index} className="flex items-center gap-3">
                  <Skeleton className="size-8 rounded-full" />
                  <Skeleton className="h-4 flex-1" />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Edit room dialog (owner)
// ---------------------------------------------------------------------------

export function EditRoomDialog({
  room,
  open,
  onClose,
  onSaved,
}: {
  room: RoomDetail;
  open: boolean;
  onClose: () => void;
  onSaved: (patch: { name: string; description: string | null; storageQuotaBytes: number | null }) => void;
}) {
  const [name, setName] = useState(room.name);
  const [description, setDescription] = useState(room.description ?? '');
  const [quotaMb, setQuotaMb] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ name?: string; description?: string; quota?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(room.name);
    setDescription(room.description ?? '');
    setQuotaMb(
      room.storageQuotaBytes
        ? String(Math.round((room.storageQuotaBytes / (1024 * 1024)) * 100) / 100)
        : '',
    );
    setFieldErrors({});
    setFormError(null);
    setLoading(false);
  }, [open, room.name, room.description, room.storageQuotaBytes]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { name?: string; description?: string; quota?: string } = {};
    if (!name.trim()) errors.name = 'Give your room a name.';
    else if (name.trim().length > 80) errors.name = 'Room names can be up to 80 characters.';
    if (description.trim().length > 280) errors.description = 'Descriptions can be up to 280 characters.';
    let storageQuotaBytes: number | null = null;
    if (quotaMb.trim() !== '') {
      const mb = Number(quotaMb);
      if (!Number.isFinite(mb) || mb <= 0) {
        errors.quota = 'Enter a quota in megabytes greater than zero, or leave it empty for the default.';
      } else {
        storageQuotaBytes = Math.round(mb * 1024 * 1024);
        if (storageQuotaBytes < 1) errors.quota = 'That quota is too small.';
      }
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setLoading(true);
    try {
      const saved = await apiFetch<{
        id: string;
        name: string;
        description: string | null;
        storageQuotaBytes: number | null;
      }>(`/api/rooms/${room.id}`, {
        method: 'PATCH',
        body: { name: name.trim(), description: description.trim() || null, storageQuotaBytes },
      });
      onSaved({
        name: saved.name,
        description: saved.description,
        storageQuotaBytes: saved.storageQuotaBytes ?? null,
      });
      setLoading(false);
    } catch (error) {
      setFormError(errorMessage(error, 'We couldn’t save your changes. Please try again.'));
      setLoading(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Edit room details" description="Changes are visible to every member right away." dismissible={!loading}>
      {formError ? <FormBanner>{formError}</FormBanner> : null}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Room name" htmlFor="edit-room-name" error={fieldErrors.name}>
          <Input
            id="edit-room-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={90}
            invalid={Boolean(fieldErrors.name)}
            data-autofocus
            required
          />
        </Field>
        <Field label="Description" htmlFor="edit-room-description" optional error={fieldErrors.description}>
          <Textarea id="edit-room-description" value={description} onChange={(event) => setDescription(event.target.value)} rows={3} invalid={Boolean(fieldErrors.description)} />
        </Field>
        <Field
          label="Room storage quota (MB)"
          htmlFor="edit-room-quota"
          optional
          error={fieldErrors.quota}
          hint="Shared Files limit for this room, in megabytes. Leave empty to use the server default. Lowering it below current usage blocks new uploads but keeps existing files."
        >
          <Input
            id="edit-room-quota"
            type="number"
            inputMode="decimal"
            min="0.01"
            step="any"
            placeholder="Server default"
            value={quotaMb}
            onChange={(event) => setQuotaMb(event.target.value)}
            invalid={Boolean(fieldErrors.quota)}
          />
        </Field>
        <div className="mt-2 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button type="submit" loading={loading} icon={!loading ? <Check className="size-4" /> : undefined}>
            {loading ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// New invitation dialog (owner)
// ---------------------------------------------------------------------------

const EXPIRY_OPTIONS = [
  { value: '24', label: '24 hours' },
  { value: '168', label: '7 days' },
  { value: '720', label: '30 days' },
  { value: 'never', label: 'Never expires' },
] as const;

function NewInviteDialog({
  roomId,
  open,
  onClose,
  onCreated,
}: {
  roomId: string;
  open: boolean;
  onClose: () => void;
  onCreated: (invitation: InvitationInfo) => void;
}) {
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [expiry, setExpiry] = useState<string>('168');
  const [maxUses, setMaxUses] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ label?: string; email?: string; maxUses?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLabel('');
    setEmail('');
    setExpiry('168');
    setMaxUses('');
    setFieldErrors({});
    setFormError(null);
    setLoading(false);
  }, [open]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { label?: string; email?: string; maxUses?: string } = {};
    if (label.trim().length > 60) errors.label = 'Labels can be up to 60 characters.';
    const trimmedEmail = email.trim().toLowerCase();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) errors.email = 'Enter a valid email address.';
    let parsedMaxUses: number | null = null;
    if (maxUses.trim()) {
      const value = Number(maxUses.trim());
      if (!Number.isInteger(value) || value < 1 || value > 100) errors.maxUses = 'Enter a whole number between 1 and 100.';
      else parsedMaxUses = value;
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setLoading(true);
    try {
      const invitation = await apiFetch<InvitationInfo>(`/api/rooms/${roomId}/invitations`, {
        method: 'POST',
        body: {
          label: label.trim() || null,
          email: trimmedEmail || null,
          expiresInHours: expiry === 'never' ? null : Number(expiry),
          maxUses: parsedMaxUses,
        },
      });
      onCreated(invitation);
      setLoading(false);
    } catch (error) {
      setFormError(errorMessage(error, 'We couldn’t create the invitation. Please try again.'));
      setLoading(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New invitation link"
      description="Each link can have its own expiry, use limit and optional email lock."
      dismissible={!loading}
    >
      {formError ? <FormBanner>{formError}</FormBanner> : null}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Label" htmlFor="invite-label" optional error={fieldErrors.label} hint="Only you see this — e.g. “Design team”.">
          <Input
            id="invite-label"
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            maxLength={60}
            placeholder="e.g. Design team"
            invalid={Boolean(fieldErrors.label)}
            data-autofocus
            autoComplete="off"
          />
        </Field>

        <Field
          label="Lock to an email address"
          htmlFor="invite-email"
          optional
          error={fieldErrors.email}
          hint="Only this verified account can redeem the link. Leave empty to let anyone with the link join."
        >
          <Input
            id="invite-email"
            type="email"
            inputMode="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@example.com"
            invalid={Boolean(fieldErrors.email)}
            autoComplete="off"
          />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Expires" htmlFor="invite-expiry">
            <Select id="invite-expiry" value={expiry} onChange={(event) => setExpiry(event.target.value)}>
              {EXPIRY_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Maximum uses" htmlFor="invite-max-uses" optional error={fieldErrors.maxUses} hint="Leave empty for unlimited.">
            <Input
              id="invite-max-uses"
              type="number"
              inputMode="numeric"
              min={1}
              max={100}
              step={1}
              value={maxUses}
              onChange={(event) => setMaxUses(event.target.value)}
              placeholder="Unlimited"
              invalid={Boolean(fieldErrors.maxUses)}
            />
          </Field>
        </div>

        <div className="mt-2 flex flex-col-reverse gap-2.5 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={onClose} disabled={loading}>
            Cancel
          </Button>
          <Button type="submit" loading={loading} icon={!loading ? <Link2 className="size-4" /> : undefined}>
            {loading ? 'Creating link…' : 'Create invitation link'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Share dialog (link + QR)
// ---------------------------------------------------------------------------

function ShareInviteDialog({
  invitation,
  open,
  onClose,
  onCopyResult,
}: {
  invitation: InvitationInfo | null;
  open: boolean;
  onClose: () => void;
  onCopyResult?: (ok: boolean) => void;
}) {
  if (!invitation) return null;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={invitation.label ? invitation.label : 'Invitation link'}
      description="Share this link or let people scan the QR code. Treat it like a key to the room."
      size="md"
    >
      <div className="flex flex-col gap-5">
        <QrCode value={invitation.url} size={200} downloadName={`together-invite-${invitation.id.slice(0, 8)}`} className="pt-1" />

        <div>
          <label htmlFor="share-invite-url" className="mb-1.5 block text-[13px] font-medium text-ink">
            Invitation link
          </label>
          <div className="flex items-center gap-2">
            <input
              id="share-invite-url"
              readOnly
              value={invitation.url}
              onFocus={(event) => event.currentTarget.select()}
              className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3.5 font-mono text-[12px] text-ink-2 focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/12"
            />
            <CopyButton value={invitation.url} label="Copy link" copiedLabel="Copied" variant="primary" size="md" className="shrink-0" onResult={onCopyResult} />
          </div>
        </div>

        <ul className="grid gap-2 rounded-2xl bg-surface-2/70 px-4 py-3.5 text-[13px] text-ink-2 sm:grid-cols-3">
          <li className="flex items-center gap-2">
            <Mail className="size-3.5 shrink-0 text-ink-3" aria-hidden />
            <span className="truncate">{invitation.email ?? 'Anyone with the link'}</span>
          </li>
          <li className="flex items-center gap-2">
            <Clock3 className="size-3.5 shrink-0 text-ink-3" aria-hidden />
            <span>{inviteExpiry(invitation)}</span>
          </li>
          <li className="flex items-center gap-2">
            <Users className="size-3.5 shrink-0 text-ink-3" aria-hidden />
            <span>{inviteUses(invitation)}</span>
          </li>
        </ul>

        {invitation.email ? (
          <p className="text-[12.5px] leading-relaxed text-ink-3">
            TOGETHER doesn’t send emails in this phase — share the link with {invitation.email} yourself. Only that verified
            account will be able to redeem it.
          </p>
        ) : null}

        <div className="flex justify-end">
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Invitation row (owner)
// ---------------------------------------------------------------------------

function InvitationRow({
  invitation,
  onShare,
  onRevoke,
  onCopied,
}: {
  invitation: InvitationInfo;
  onShare: () => void;
  onRevoke: () => void;
  onCopied: (ok: boolean) => void;
}) {
  const status = STATUS_META[invitation.status];
  const active = invitation.status === 'active';
  return (
    <li className={`flex flex-col gap-3 rounded-2xl border border-line bg-bg/50 p-4 transition-colors sm:flex-row sm:items-center ${active ? '' : 'opacity-80'}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="truncate text-[14px] font-medium text-ink">{invitation.label?.trim() || 'Untitled link'}</p>
          <Badge tone={status.tone}>{status.label}</Badge>
          {invitation.email ? (
            <Badge tone="neutral" icon={<Lock className="size-3" aria-hidden />}>
              Email locked
            </Badge>
          ) : null}
        </div>
        <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-ink-2">
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <Mail className="size-3.5 shrink-0 text-ink-3" aria-hidden />
            <span className="truncate">{inviteAudience(invitation)}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="size-3.5 text-ink-3" aria-hidden />
            {inviteExpiry(invitation)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Users className="size-3.5 text-ink-3" aria-hidden />
            {inviteUses(invitation)}
          </span>
        </p>
        <p className="mt-1 text-[11.5px] text-ink-3">
          Created {formatDate(invitation.createdAt)}
          {invitation.lastUsedAt ? ` · last used ${relativeTime(invitation.lastUsedAt)}` : ' · not used yet'}
        </p>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        {active ? (
          <>
            <CopyButton
              value={invitation.url}
              label="Copy link"
              copiedLabel="Copied"
              variant="outline"
              size="sm"
              onResult={onCopied}
            />
            <Button variant="ghost" size="sm" icon={<QrCodeIcon className="size-3.5" />} onClick={onShare}>
              QR &amp; share
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<Ban className="size-3.5" />}
              className="text-danger hover:bg-danger-soft hover:text-danger"
              onClick={onRevoke}
            >
              Revoke
            </Button>
          </>
        ) : (
          <span className="pr-1 text-[12px] text-ink-3">No longer redeemable</span>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------
// Main view
// ---------------------------------------------------------------------------

function RoomDetailInner({ roomId, justCreated, justJoined }: { roomId: string; justCreated: boolean; justJoined: boolean }) {
  const { toast } = useToast();
  const [detail, setDetail] = useState<RoomDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status: number; code: string; message: string } | null>(null);
  const [retrying, setRetrying] = useState(false);

  const currentUserId = detail?.members.find((member) => member.isYou)?.id ?? '';
  useRealtimeNotifications(
    currentUserId,
    useCallback(
      (n) => {
        toast({ tone: 'info', title: n.title, description: n.description ?? undefined });
      },
      [toast]
    )
  );

  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [newInviteOpen, setNewInviteOpen] = useState(false);
  const [shareInvite, setShareInvite] = useState<InvitationInfo | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<InvitationInfo | null>(null);

  const load = useCallback(
    async (mode: 'initial' | 'retry' = 'initial') => {
      if (mode === 'retry') setRetrying(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const result = await apiFetch<RoomDetail>(`/api/rooms/${roomId}`);
        setDetail(result);
      } catch (err) {
        if (err instanceof ApiRequestError) {
          if (err.status === 401) {
            window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${roomId}`)}`);
            return;
          }
          setLoadError({ status: err.status, code: err.code, message: err.message });
        } else {
          setLoadError({ status: 0, code: 'NETWORK_ERROR', message: errorMessage(err, 'We couldn’t load this room. Please try again.') });
        }
      } finally {
        setLoading(false);
        setRetrying(false);
      }
    },
    [roomId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // One-off notices for someone who just created or joined the room.
  const announced = useRef(false);
  useEffect(() => {
    if (announced.current || loading) return;
    announced.current = true;
    if (justCreated && detail?.isOwner) {
      toast({
        tone: 'success',
        title: 'Your room is ready',
        description: 'Copy the room code or share an invitation link to bring people in.',
      });
    } else if (justJoined) {
      toast({ tone: 'success', title: `Welcome to ${detail?.name ?? 'the room'}`, description: 'You’re now a member. It will show up under My rooms.' });
    }
    if (justCreated || justJoined) window.history.replaceState(null, '', `/rooms/${roomId}`);
  }, [loading, detail, justCreated, justJoined, toast, roomId]);

  function openShare(invitation: InvitationInfo) {
    setShareInvite(invitation);
    setShareOpen(true);
  }

  function handleCopied(ok: boolean) {
    if (ok) toast({ tone: 'success', title: 'Link copied', description: 'Paste it wherever you’re inviting people.' });
    else toast({ tone: 'error', title: 'Couldn’t copy automatically', description: 'Select the link and copy it manually.' });
  }

  async function handleRevoke() {
    if (!revokeTarget) return;
    try {
      await apiFetch(`/api/invitations/${revokeTarget.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${roomId}`)}`);
        return;
      }
      if (!(err instanceof ApiRequestError && err.code === 'NOT_FOUND')) {
        throw new Error(errorMessage(err, 'We couldn’t revoke that link. Please try again.'));
      }
    }
    const revokedAt = new Date().toISOString();
    const revoked = { ...revokeTarget, status: 'revoked' as const, revokedAt };
    setDetail((current) =>
      current
        ? { ...current, invitations: (current.invitations ?? []).map((item) => (item.id === revoked.id ? revoked : item)) }
        : current,
    );
    setRevokeTarget(null);
    toast({ tone: 'success', title: 'Invitation revoked', description: 'The link stops working immediately. Existing members keep their access.' });
  }

  async function handleDelete() {
    if (!detail) return;
    try {
      await apiFetch(`/api/rooms/${detail.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${detail.id}`)}`);
          return;
        }
        if (!(err.code === 'ROOM_NOT_FOUND' || err.code === 'NOT_FOUND')) throw new Error(err.message);
      } else {
        throw err;
      }
    }
    setFlash({ tone: 'success', title: 'Room deleted', description: `“${detail.name}” and its invitations are gone for everyone.` });
    window.location.assign('/rooms');
  }

  async function handleLeave() {
    if (!detail) return;
    try {
      await apiFetch(`/api/rooms/${detail.id}/leave`, { method: 'POST' });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          window.location.assign(`/login?next=${encodeURIComponent(`/rooms/${detail.id}`)}`);
          return;
        }
        if (err.code === 'OWNER_CANNOT_LEAVE') throw new Error(err.message);
        if (err.code === 'ROOM_NOT_FOUND' || err.code === 'NOT_FOUND') {
          // Already not a member — nothing left to do.
        } else {
          throw new Error(err.message);
        }
      } else {
        throw err;
      }
    }
    setFlash({ tone: 'success', title: 'You left the room', description: `You’re no longer a member of “${detail.name}”.` });
    window.location.assign('/rooms');
  }

  if (loading) return <DetailSkeleton />;

  if (loadError || !detail) {
    const notFound = loadError?.status === 404 && (loadError.code === 'ROOM_NOT_FOUND' || loadError.code === 'NOT_FOUND');
    if (notFound) {
      return (
        <div className="mx-auto flex max-w-xl flex-col items-center px-2 py-10 text-center sm:py-16">
          <div className="flex size-16 items-center justify-center rounded-3xl border border-line bg-surface text-ink-2">
            <Lock className="size-7" aria-hidden />
          </div>
          <p className="eyebrow mt-7">Room unavailable</p>
          <h1 className="display mt-3 text-[clamp(2.3rem,5vw,3.4rem)] leading-[1.04] text-ink">
            This room isn’t <em className="italic text-accent">yours to open.</em>
          </h1>
          <p className="mt-4 max-w-md text-[15px] leading-relaxed text-ink-2">
            It may have been deleted, or you might not be a member. Rooms are private — only their members can see them.
          </p>
          <div className="mt-8 flex flex-col gap-2.5 sm:flex-row">
            <ButtonLink href="/join" size="lg" icon={<UserPlus className="size-4" />}>
              Join with a code or link
            </ButtonLink>
            <ButtonLink href="/rooms" size="lg" variant="outline" icon={<ArrowLeft className="size-4" />}>
              Back to My rooms
            </ButtonLink>
          </div>
          {loadError?.status === 403 ? (
            <p className="mt-6 text-[12.5px] text-ink-3">Your account doesn’t have access to this room.</p>
          ) : null}
        </div>
      );
    }
    return (
      <div className="pt-8">
        <ErrorState
          title="This room didn’t load"
          message={loadError?.message ?? 'Something went wrong. Please try again.'}
          onRetry={() => void load('retry')}
          retrying={retrying}
          className="mx-auto max-w-xl"
        />
      </div>
    );
  }

  const invitations = detail.invitations ?? [];
  const activeInvites = invitations.filter((invitation) => invitation.status === 'active');
  const primaryOpenInvite = activeInvites.find((invitation) => !invitation.email) ?? null;
  const others = invitations.filter((invitation) => invitation.id !== primaryOpenInvite?.id);

  return (
    <div className="flex flex-col gap-7 sm:gap-8">
      {/* Back link */}
      <div>
        <a
          href="/rooms"
          className="inline-flex items-center gap-1.5 rounded-full text-[13px] font-medium text-ink-2 transition-colors hover:text-ink"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          All rooms
        </a>
      </div>

      {/* Header */}
      <header className="flex animate-rise flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0 max-w-2xl">
          <div className="flex flex-wrap items-center gap-2">
            <RoleBadge isOwner={detail.isOwner} />
            <Badge tone="neutral" icon={<Lock className="size-3" aria-hidden />}>
              Private room
            </Badge>
          </div>
          <h1 className="display mt-4 break-words text-[clamp(2.4rem,5.4vw,3.8rem)] leading-[1.02] text-ink">{detail.name}</h1>
          {detail.description ? (
            <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{detail.description}</p>
          ) : (
            <p className="mt-3 text-[15px] italic leading-relaxed text-ink-3">
              {detail.isOwner ? 'No description yet — add one so people know what this room is for.' : 'No description was added to this room.'}
            </p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-[13px] text-ink-2">
            <span className="inline-flex items-center gap-2">
              <Avatar name={detail.owner.displayName} avatarUrl={detail.owner.avatarUrl} color={detail.owner.avatarColor} size="xs" />
              <span>
                Owned by <strong className="font-medium text-ink">{detail.isOwner ? 'you' : detail.owner.displayName}</strong>
              </span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Users className="size-3.5 text-ink-3" aria-hidden />
              {detail.memberCount} {detail.memberCount === 1 ? 'member' : 'members'}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="size-3.5 text-ink-3" aria-hidden />
              Created {formatDate(detail.createdAt)}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {detail.isOwner ? (
            <>
              <Button variant="outline" icon={<Pencil className="size-4" />} onClick={() => setEditOpen(true)}>
                Edit room
              </Button>
              <Button
                variant="ghost"
                icon={<Trash2 className="size-4" />}
                className="text-danger hover:bg-danger-soft hover:text-danger"
                onClick={() => setDeleteOpen(true)}
              >
                Delete
              </Button>
            </>
          ) : (
            <Button
              variant="danger-outline"
              icon={<LogOut className="size-4" />}
              onClick={() => setLeaveOpen(true)}
            >
              Leave room
            </Button>
          )}
        </div>
      </header>

      <div className="grid gap-5 lg:grid-cols-[1.55fr_1fr] lg:items-start">
        {/* ---------------- Left column ---------------- */}
        <div className="flex min-w-0 flex-col gap-5">
          {/* Shared Files */}
          <SharedFilesSection roomId={detail.id} onFilesChanged={() => void load('retry')} />

          {detail.isOwner ? (
            <section aria-labelledby="invite-heading" className="card-surface animate-rise p-5 [animation-delay:60ms] sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="invite-heading" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
                    <Share2 className="size-4 text-accent" aria-hidden />
                    Invite people
                  </h2>
                  <p className="mt-1 text-[13px] leading-relaxed text-ink-2">
                    Share your room link, or create links with their own expiry, use limit or email lock.
                  </p>
                </div>
                <Button size="sm" icon={<Plus className="size-3.5" />} onClick={() => setNewInviteOpen(true)}>
                  New link
                </Button>
              </div>

              {/* Primary open link */}
              {primaryOpenInvite ? (
                <div className="mt-5 rounded-2xl border border-line bg-bg/60 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="eyebrow text-[10px]">{primaryOpenInvite.label?.trim() || 'Room link'}</span>
                    <Badge tone="good">Active</Badge>
                    <span className="text-[12px] text-ink-3">{inviteExpiry(primaryOpenInvite)}</span>
                  </div>
                  <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
                    <input
                      readOnly
                      aria-label="Primary invitation link"
                      value={primaryOpenInvite.url}
                      onFocus={(event) => event.currentTarget.select()}
                      className="h-11 min-w-0 flex-1 rounded-xl border border-line bg-surface px-3.5 font-mono text-[12px] text-ink-2 focus:border-accent focus:outline-none focus:ring-4 focus:ring-accent/12"
                    />
                    <div className="flex shrink-0 items-center gap-1.5">
                      <CopyButton
                        value={primaryOpenInvite.url}
                        label="Copy link"
                        copiedLabel="Copied"
                        variant="primary"
                        size="md"
                        onResult={handleCopied}
                      />
                      <Button variant="outline" size="icon" aria-label="Show QR code" title="Show QR code" onClick={() => openShare(primaryOpenInvite)}>
                        <QrCodeIcon className="size-4" aria-hidden />
                      </Button>
                    </div>
                  </div>
                  <p className="mt-2.5 text-[12px] leading-relaxed text-ink-3">
                    Anyone signed in who opens this link can preview the room and join. {inviteUses(primaryOpenInvite)} so far.
                  </p>
                </div>
              ) : (
                <div className="mt-5 rounded-2xl border border-dashed border-line-strong bg-bg/40 px-4 py-4 text-[13px] leading-relaxed text-ink-2">
                  No open room link is active right now. Create a new link to invite people.
                </div>
              )}

              {/* All links */}
              <div className="mt-6">
                <div className="mb-2.5 flex items-center justify-between gap-3">
                  <h3 className="text-[12px] font-semibold uppercase tracking-[0.12em] text-ink-2">All invitation links</h3>
                  <span className="text-[12px] text-ink-3">
                    {activeInvites.length} active · {invitations.length} total
                  </span>
                </div>
                {others.length === 0 ? (
                  <p className="rounded-2xl bg-surface-2/60 px-4 py-3.5 text-[13px] leading-relaxed text-ink-2">
                    {primaryOpenInvite
                      ? 'Just the one link so far. Create another to target a specific person, set a use limit, or make a shorter-lived link.'
                      : 'No invitation links yet. Create one to get started.'}
                  </p>
                ) : (
                  <ul className="flex flex-col gap-2.5">
                    {others.map((invitation) => (
                      <InvitationRow
                        key={invitation.id}
                        invitation={invitation}
                        onShare={() => openShare(invitation)}
                        onRevoke={() => setRevokeTarget(invitation)}
                        onCopied={handleCopied}
                      />
                    ))}
                  </ul>
                )}
              </div>
            </section>
          ) : null}

          {/* Activity */}
          <section aria-labelledby="room-activity-heading" className="card-surface animate-rise p-5 [animation-delay:100ms] sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 id="room-activity-heading" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
                  <ActivityIcon className="size-4 text-accent" aria-hidden />
                  Room activity
                </h2>
                <p className="mt-1 text-[13px] text-ink-2">A quiet record of what’s happened in this room.</p>
              </div>
              <button
                type="button"
                onClick={() => void load('retry')}
                disabled={retrying}
                aria-label="Refresh room"
                title="Refresh"
                className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink disabled:opacity-50"
              >
                <RefreshCw className={retrying ? 'size-4 animate-spin' : 'size-4'} aria-hidden />
              </button>
            </div>
            <div className="mt-5">
              {detail.activity.length > 0 ? (
                <ActivityFeed items={detail.activity} />
              ) : (
                <p className="rounded-2xl bg-surface-2/60 px-4 py-4 text-[13px] leading-relaxed text-ink-2">
                  Nothing has happened here yet. New members and invitation changes will show up in this list.
                </p>
              )}
            </div>
          </section>
        </div>

        {/* ---------------- Right column ---------------- */}
        <div className="flex min-w-0 flex-col gap-5">
          {/* Room code */}
          <section aria-labelledby="code-heading" className="card-surface animate-rise overflow-hidden p-5 [animation-delay:80ms] sm:p-6">
            <h2 id="code-heading" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
              <Hash className="size-4 text-accent" aria-hidden />
              Room code
            </h2>
            <div className="mt-4 rounded-2xl border border-dashed border-line-strong bg-bg/60 px-4 py-4">
              <p className="font-mono text-[30px] font-medium leading-none tracking-[0.08em] text-ink sm:text-[34px]">
                {formatCodeForDisplay(detail.code)}
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <CopyButton
                  value={formatCodeForDisplay(detail.code)}
                  label="Copy code"
                  copiedLabel="Copied"
                  variant="outline"
                  size="sm"
                />
                <CopyButton
                  value={`Join my room “${detail.name}” on TOGETHER with code ${formatCodeForDisplay(detail.code)}`}
                  label="Copy invite message"
                  copiedLabel="Copied"
                  variant="ghost"
                  size="sm"
                />
              </div>
            </div>
            <p className="mt-3.5 text-[12.5px] leading-relaxed text-ink-2">
              {detail.isOwner
                ? 'Anyone with an account who enters this code can preview and join the room. Codes are meant to be shared only with people you trust.'
                : 'Anyone with an account who enters this code can preview and join. The owner can also send you a personal invitation link.'}
            </p>
          </section>

          {/* Members */}
          <section aria-labelledby="members-heading" className="card-surface animate-rise p-5 [animation-delay:120ms] sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 id="members-heading" className="flex items-center gap-2 text-[16px] font-semibold tracking-tight text-ink">
                <Users className="size-4 text-accent" aria-hidden />
                Members
              </h2>
              <span className="rounded-full bg-surface-2 px-2.5 py-1 text-[12px] font-medium text-ink-2">{detail.memberCount}</span>
            </div>
            <ul className="mt-4 flex flex-col divide-y divide-line">
              {detail.members.map((member) => (
                <li key={member.id} className="flex items-center gap-3 py-3 first:pt-0 last:pb-0">
                  <Avatar name={member.displayName} avatarUrl={member.avatarUrl} color={member.avatarColor} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] font-medium text-ink">
                      <span className="truncate">{member.displayName}</span>
                      {member.isYou ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10.5px] font-medium text-ink-2">You</span> : null}
                    </p>
                    <p className="mt-0.5 text-[12px] text-ink-3">Joined {formatDate(member.joinedAt)}</p>
                  </div>
                  {member.role === 'owner' ? (
                    <Badge tone="accent" icon={<Crown className="size-3" aria-hidden />}>
                      Owner
                    </Badge>
                  ) : (
                    <Badge tone="neutral">Member</Badge>
                  )}
                </li>
              ))}
            </ul>
            {!detail.isOwner ? (
              <p className="mt-4 rounded-2xl bg-surface-2/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-2">
                You’re a member of this room. Only <strong className="font-medium text-ink">{detail.owner.displayName}</strong> can
                edit the room, create invitation links or remove it.
              </p>
            ) : (
              <p className="mt-4 rounded-2xl bg-surface-2/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-2">
                Members can open the room, copy its code and leave on their own. They can’t edit details, invite people or delete
                it.
              </p>
            )}
            {/* Chat section — visible to all members */}
            <ChatSection
              roomId={detail.id}
              isMember
              currentUserId={detail.members.find((m) => m.isYou)?.id}
            />
          </section>
        </div>
      </div>

      {/* ---------------- Dialogs ---------------- */}
      {detail.isOwner ? (
        <>
          <EditRoomDialog
            room={detail}
            open={editOpen}
            onClose={() => setEditOpen(false)}
            onSaved={(patch) => {
              setDetail((current) =>
                current
                  ? {
                      ...current,
                      name: patch.name,
                      description: patch.description,
                      storageQuotaBytes: patch.storageQuotaBytes,
                      updatedAt: new Date().toISOString(),
                    }
                  : current,
              );
              setEditOpen(false);
              toast({ tone: 'success', title: 'Room updated', description: 'Your changes are live for every member.' });
            }}
          />

          <NewInviteDialog
            roomId={detail.id}
            open={newInviteOpen}
            onClose={() => setNewInviteOpen(false)}
            onCreated={(invitation) => {
              setDetail((current) =>
                current ? { ...current, invitations: [invitation, ...(current.invitations ?? [])] } : current,
              );
              setNewInviteOpen(false);
              openShare(invitation);
              toast({ tone: 'success', title: 'Invitation link created', description: 'Copy the link or let people scan the QR code.' });
            }}
          />

          <ShareInviteDialog invitation={shareInvite} open={shareOpen} onClose={() => setShareOpen(false)} onCopyResult={handleCopied} />

          <ConfirmDialog
            open={Boolean(revokeTarget)}
            onClose={() => setRevokeTarget(null)}
            onConfirm={handleRevoke}
            title="Revoke this invitation link?"
            description={
              revokeTarget
                ? `“${revokeTarget.label?.trim() || 'Untitled link'}” will stop working immediately. This can’t be undone.`
                : undefined
            }
            confirmLabel="Revoke link"
            confirmLabelBusy="Revoking…"
            icon={<Ban className="size-4" aria-hidden />}
          >
            <p>
              Anyone who already joined with this link stays in the room. Anyone who hasn’t joined yet will see that the
              invitation was revoked.
            </p>
          </ConfirmDialog>

          <ConfirmDialog
            open={deleteOpen}
            onClose={() => setDeleteOpen(false)}
            onConfirm={handleDelete}
            title="Delete this room?"
            description={`“${detail.name}” and everything in it will be permanently removed for you and every member.`}
            confirmLabel="Delete room for everyone"
            confirmLabelBusy="Deleting…"
            icon={<Trash2 className="size-4" aria-hidden />}
            requireText={detail.name}
            requireLabel={`Type “${detail.name}” to confirm`}
            requirePlaceholder={detail.name}
          >
            <ul className="space-y-1.5 rounded-2xl bg-surface-2 px-4 py-3 text-[13px]">
              <li>· {detail.memberCount} {detail.memberCount === 1 ? 'member' : 'members'} will lose access</li>
              <li>· {activeInvites.length} active invitation {activeInvites.length === 1 ? 'link stops' : 'links stop'} working immediately</li>
              <li>· Room code <span className="font-mono text-ink">{formatCodeForDisplay(detail.code)}</span> is retired</li>
            </ul>
          </ConfirmDialog>
        </>
      ) : (
        <ConfirmDialog
          open={leaveOpen}
          onClose={() => setLeaveOpen(false)}
          onConfirm={handleLeave}
          title="Leave this room?"
          description={`You’ll lose access to “${detail.name}” until someone invites you again.`}
          confirmLabel="Leave room"
          confirmLabelBusy="Leaving…"
          icon={<LogOut className="size-4" aria-hidden />}
        >
          <p>
            The room and its other members stay as they are. If you still have the room code or an active invitation link, you
            can join again later — unless the owner has revoked access.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

export function RoomDetailView({
  roomId,
  justCreated = false,
  justJoined = false,
}: {
  roomId: string;
  justCreated?: boolean;
  justJoined?: boolean;
}) {
  return (
    <ToastProvider>
      <RoomDetailInner roomId={roomId} justCreated={justCreated} justJoined={justJoined} />
    </ToastProvider>
  );
}
