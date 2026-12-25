import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CircleAlert,
  Clock3,
  DoorOpen,
  Hourglass,
  Link2,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Input } from '@/components/ui/form';
import { Avatar } from '@/components/ui/Avatar';
import { Badge, Spinner } from '@/components/ui/feedback';
import { FormBanner } from '@/components/auth/GoogleButton';
import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import { formatDate, relativeTime } from '@/lib/format';
import { parseJoinInput } from '@/lib/rooms/join-input';
import type { JoinResult, RoomPreview } from '@/lib/types';

type Target = { kind: 'code'; code: string } | { kind: 'invite'; token: string };

type Phase = 'idle' | 'checking' | 'preview' | 'error';

interface PreviewError {
  code: string;
  message: string;
  emailHint?: string;
}

const ERROR_TITLES: Record<string, string> = {
  INVITE_INVALID: 'This invitation link doesn’t work',
  INVITE_EXPIRED: 'This invitation has expired',
  INVITE_REVOKED: 'This invitation was revoked',
  INVITE_EXHAUSTED: 'This link has reached its limit',
  INVITE_UNAVAILABLE: 'This invitation is no longer available',
  INVITE_EMAIL_MISMATCH: 'This invitation is for a different account',
  EMAIL_NOT_VERIFIED: 'Verify your email first',
  ROOM_NOT_FOUND: 'We couldn’t find that room',
  INVALID_CODE: 'That doesn’t look like a room code',
  RATE_LIMITED: 'Too many attempts',
};

function inviteUrl(target: Target): string {
  return target.kind === 'invite' ? `/join?invite=${target.token}` : '/join';
}

function LoginRedirect({ next }: { next: string }) {
  useEffect(() => {
    window.location.assign(`/login?next=${encodeURIComponent(next)}`);
  }, [next]);
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-ink-3" role="status">
      <Spinner className="size-5 text-accent" />
      <p className="text-sm">Your session expired. Taking you to sign in…</p>
    </div>
  );
}

function JoinInner({ initialTarget, initialInput }: { initialTarget: Target | null; initialInput: string }) {
  const [phase, setPhase] = useState<Phase>(initialTarget ? 'checking' : 'idle');
  const [input, setInput] = useState(initialInput);
  const [inputError, setInputError] = useState<string | null>(null);
  const [preview, setPreview] = useState<RoomPreview | null>(null);
  const [previewError, setPreviewError] = useState<PreviewError | null>(null);
  const [activeTarget, setActiveTarget] = useState<Target | null>(initialTarget);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [redirectToLogin, setRedirectToLogin] = useState<string | null>(null);
  const started = useRef(false);

  const runPreview = useCallback(async (target: Target) => {
    setPhase('checking');
    setPreview(null);
    setPreviewError(null);
    setJoinError(null);
    setActiveTarget(target);
    try {
      const body = target.kind === 'code' ? { code: target.code } : { token: target.token };
      const result = await apiFetch<RoomPreview>('/api/rooms/preview', { method: 'POST', body });
      setPreview(result);
      setPhase('preview');
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          setRedirectToLogin(inviteUrl(target));
          return;
        }
        const hint = typeof err.details?.emailHint === 'string' ? err.details.emailHint : undefined;
        setPreviewError({ code: err.code, message: err.message, emailHint: hint });
        setPhase('error');
        return;
      }
      setPreviewError({ code: 'NETWORK_ERROR', message: errorMessage(err, 'We couldn’t check that right now. Please try again.') });
      setPhase('error');
    }
  }, []);

  // Auto-validate an invitation link (or ?code=) as soon as the page loads.
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (initialTarget) void runPreview(initialTarget);
  }, [initialTarget, runPreview]);

  function reset() {
    setPhase('idle');
    setPreview(null);
    setPreviewError(null);
    setJoinError(null);
    setActiveTarget(null);
    setInputError(null);
    if (window.location.search) window.history.replaceState(null, '', '/join');
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseJoinInput(input);
    if (parsed.kind === 'empty') {
      setInputError('Enter a room code or paste an invitation link.');
      return;
    }
    if (parsed.kind === 'invalid') {
      setInputError('That doesn’t look like a room code or invitation link. Codes are 8 characters, like K7M4-P2QX.');
      return;
    }
    setInputError(null);
    void runPreview(parsed.kind === 'invite' ? { kind: 'invite', token: parsed.token } : { kind: 'code', code: parsed.code });
  }

  async function join() {
    if (!activeTarget || joining) return;
    setJoining(true);
    setJoinError(null);
    try {
      const body = activeTarget.kind === 'code' ? { code: activeTarget.code } : { token: activeTarget.token };
      const result = await apiFetch<JoinResult>('/api/rooms/join', { method: 'POST', body });
      window.location.assign(`/rooms/${result.roomId}${result.alreadyMember ? '' : '?joined=1'}`);
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          setRedirectToLogin(inviteUrl(activeTarget));
          return;
        }
        if (['INVITE_EXPIRED', 'INVITE_REVOKED', 'INVITE_EXHAUSTED', 'INVITE_INVALID', 'INVITE_UNAVAILABLE', 'ROOM_NOT_FOUND', 'INVITE_EMAIL_MISMATCH', 'EMAIL_NOT_VERIFIED'].includes(err.code)) {
          const hint = typeof err.details?.emailHint === 'string' ? err.details.emailHint : undefined;
          setPreviewError({ code: err.code, message: err.message, emailHint: hint });
          setPhase('error');
          setJoining(false);
          return;
        }
        setJoinError(err.message);
      } else {
        setJoinError(errorMessage(err, 'We couldn’t join the room. Please try again.'));
      }
      setJoining(false);
    }
  }

  if (redirectToLogin) return <LoginRedirect next={redirectToLogin} />;

  return (
    <div className="mx-auto w-full max-w-2xl">
      <header className="animate-rise text-center">
        <p className="eyebrow">Join a room</p>
        <h1 className="display mt-3 text-[clamp(2.5rem,5.6vw,3.9rem)] leading-[1.02] text-ink">
          {phase === 'preview' || phase === 'checking' ? 'You’ve been ' : 'Step into '}
          <em className="italic text-accent">{phase === 'preview' || phase === 'checking' ? 'invited.' : 'the room.'}</em>
        </h1>
        <p className="mx-auto mt-4 max-w-lg text-[15px] leading-relaxed text-ink-2">
          {phase === 'preview' || phase === 'checking'
            ? 'We’re checking the invitation on the server. You’ll see the room before you join.'
            : 'Type the 8-character room code, or paste an invitation link or code you were sent.'}
        </p>
      </header>

      <div className="mt-8 animate-rise [animation-delay:80ms] sm:mt-10">
        {/* ---------------- Idle: enter a code or link ---------------- */}
        {phase === 'idle' ? (
          <div className="card-surface p-5 sm:p-8">
            <form onSubmit={onSubmit} noValidate>
              <label htmlFor="join-target" className="mb-2 block text-[13px] font-medium text-ink">
                Room code or invitation link
              </label>
              <Input
                id="join-target"
                name="target"
                type="text"
                inputMode="text"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="K7M4-P2QX  or  https://…/join?invite=…"
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  if (inputError) setInputError(null);
                }}
                invalid={Boolean(inputError)}
                className="h-13 rounded-2xl px-4 text-[15px] sm:text-base"
                data-autofocus
              />
              {inputError ? (
                <p role="alert" className="mt-2 text-[12.5px] leading-snug text-danger">
                  {inputError}
                </p>
              ) : (
                <p className="mt-2 text-[12.5px] leading-relaxed text-ink-3">
                  Codes are 8 letters and numbers, like <span className="font-mono text-ink-2">K7M4-P2QX</span>. Dashes and
                  spaces don’t matter.
                </p>
              )}
              <Button type="submit" size="lg" fullWidth className="mt-5" iconRight={<ArrowRight className="size-4" />}>
                Continue
              </Button>
            </form>

            <div className="mt-7 grid gap-3 border-t border-line pt-6 sm:grid-cols-3">
              {[
                { icon: ShieldCheck, title: 'Checked on the server', body: 'Codes and links are validated and rate-limited before anything happens.' },
                { icon: DoorOpen, title: 'Preview first', body: 'See the room’s name, host and members before you commit.' },
                { icon: UserPlus, title: 'Join in one click', body: 'You’re added as a member and can open the room on any device.' },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.title} className="rounded-2xl bg-surface-2/70 p-4">
                    <Icon className="size-[18px] text-accent" aria-hidden />
                    <p className="mt-2.5 text-[13px] font-medium text-ink">{item.title}</p>
                    <p className="mt-1 text-[12px] leading-relaxed text-ink-2">{item.body}</p>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* ---------------- Checking ---------------- */}
        {phase === 'checking' ? (
          <div className="card-surface flex flex-col items-center px-6 py-14 text-center" role="status" aria-live="polite">
            <div className="relative flex size-16 items-center justify-center">
              <span className="absolute inset-0 animate-pulse-soft rounded-full bg-accent-soft" />
              <Spinner className="relative size-6 text-accent" />
            </div>
            <p className="mt-5 text-[15px] font-medium text-ink">Checking your {activeTarget?.kind === 'invite' ? 'invitation' : 'room code'}…</p>
            <p className="mt-1.5 text-[13px] text-ink-2">This only takes a moment.</p>
          </div>
        ) : null}

        {/* ---------------- Preview ---------------- */}
        {phase === 'preview' && preview ? (
          <div className="card-surface animate-fade-up overflow-hidden">
            <div className="paper-grain relative border-b border-line bg-bg/60 px-5 py-6 sm:px-8 sm:py-7">
              <div
                aria-hidden
                className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full bg-[radial-gradient(circle,var(--accent-soft),transparent_68%)]"
              />
              <div className="relative flex flex-wrap items-center gap-2">
                {preview.invitation ? (
                  <Badge tone="accent" icon={<Link2 className="size-3" aria-hidden />}>
                    Invitation link
                  </Badge>
                ) : (
                  <Badge tone="accent" icon={<Lock className="size-3" aria-hidden />}>
                    Room code
                  </Badge>
                )}
                {preview.isMember ? (
                  <Badge tone="good">You’re already a member</Badge>
                ) : (
                  <Badge tone="neutral">Not joined yet</Badge>
                )}
              </div>

              <h2 className="display relative mt-4 text-[clamp(2rem,5vw,2.9rem)] leading-[1.04] text-ink">{preview.room.name}</h2>
              {preview.room.description ? (
                <p className="relative mt-3 max-w-xl text-[14.5px] leading-relaxed text-ink-2">{preview.room.description}</p>
              ) : (
                <p className="relative mt-3 text-[14.5px] italic text-ink-3">No description was added to this room.</p>
              )}

              <div className="relative mt-6 flex flex-wrap items-center gap-x-6 gap-y-3">
                <div className="flex items-center gap-2.5">
                  <Avatar
                    name={preview.room.owner.displayName}
                    avatarUrl={preview.room.owner.avatarUrl}
                    color={preview.room.owner.avatarColor}
                    size="sm"
                  />
                  <div className="leading-tight">
                    <p className="text-[11px] uppercase tracking-[0.12em] text-ink-3">Room owner</p>
                    <p className="text-[13.5px] font-medium text-ink">{preview.room.owner.displayName}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="flex size-8 items-center justify-center rounded-full bg-surface-2 text-ink-2">
                    <Users className="size-4" aria-hidden />
                  </span>
                  <div className="leading-tight">
                    <p className="text-[11px] uppercase tracking-[0.12em] text-ink-3">Members</p>
                    <p className="text-[13.5px] font-medium text-ink">
                      {preview.room.memberCount} {preview.room.memberCount === 1 ? 'person' : 'people'}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  <span className="flex size-8 items-center justify-center rounded-full bg-surface-2 text-ink-2">
                    <Clock3 className="size-4" aria-hidden />
                  </span>
                  <div className="leading-tight">
                    <p className="text-[11px] uppercase tracking-[0.12em] text-ink-3">Created</p>
                    <p className="text-[13.5px] font-medium text-ink">{formatDate(preview.room.createdAt)}</p>
                  </div>
                </div>
              </div>
            </div>

            {preview.invitation ? (
              <div className="flex flex-wrap gap-2 border-b border-line bg-surface-2/50 px-5 py-3.5 sm:px-8">
                {preview.invitation.emailRestricted && preview.invitation.emailHint ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2">
                    <Mail className="size-3.5" aria-hidden />
                    Sent to <span className="font-medium text-ink">{preview.invitation.emailHint}</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2">
                    <Link2 className="size-3.5" aria-hidden />
                    Anyone with the link can join
                  </span>
                )}
                {preview.invitation.expiresAt ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2">
                    <Hourglass className="size-3.5" aria-hidden />
                    Expires {relativeTime(preview.invitation.expiresAt)}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-[12px] text-ink-2">
                    <Hourglass className="size-3.5" aria-hidden />
                    No expiry
                  </span>
                )}
              </div>
            ) : null}

            <div className="px-5 py-6 sm:px-8 sm:py-7">
              {joinError ? <FormBanner>{joinError}</FormBanner> : null}

              {preview.isMember ? (
                <>
                  <p className="text-sm leading-relaxed text-ink-2">
                    You’re already a member of this room, so there’s nothing to join — open it and pick up where you left
                    off.
                  </p>
                  <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
                    <ButtonLink href={`/rooms/${preview.room.id}`} size="lg" icon={<DoorOpen className="size-4" />} className="sm:flex-1">
                      Open room
                    </ButtonLink>
                    <Button variant="ghost" size="lg" onClick={reset}>
                      Use a different code
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm leading-relaxed text-ink-2">
                    When you join, you become a <strong className="font-medium text-ink">member</strong>: you can open the room
                    on any device and leave whenever you like. Only the owner can edit the room or manage invitations.
                  </p>
                  <div className="mt-5 flex flex-col gap-2.5 sm:flex-row">
                    <Button
                      size="lg"
                      onClick={() => void join()}
                      loading={joining}
                      icon={joining ? undefined : <UserPlus className="size-4" />}
                      className="sm:flex-1"
                    >
                      {joining ? 'Joining…' : `Join “${preview.room.name}”`}
                    </Button>
                    <Button variant="outline" size="lg" onClick={reset} disabled={joining}>
                      Not this one
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        ) : null}

        {/* ---------------- Preview failed ---------------- */}
        {phase === 'error' && previewError ? (
          <div className="card-surface animate-fade-up p-6 text-center sm:p-9" role="alert">
            <div className="mx-auto flex size-13 items-center justify-center rounded-2xl bg-danger-soft text-danger">
              {previewError.code === 'RATE_LIMITED' ? (
                <Hourglass className="size-6" aria-hidden />
              ) : previewError.code === 'EMAIL_NOT_VERIFIED' ? (
                <Mail className="size-6" aria-hidden />
              ) : (
                <CircleAlert className="size-6" aria-hidden />
              )}
            </div>
            <h2 className="display mt-5 text-[30px] leading-tight text-ink sm:text-[34px]">
              {ERROR_TITLES[previewError.code] ?? 'We couldn’t open that invitation'}
            </h2>
            <p className="mx-auto mt-3 max-w-md text-[14.5px] leading-relaxed text-ink-2">{previewError.message}</p>

            {previewError.code === 'INVITE_EMAIL_MISMATCH' && previewError.emailHint ? (
              <p className="mx-auto mt-4 inline-flex items-center gap-2 rounded-full border border-line bg-surface-2 px-3.5 py-1.5 text-[12.5px] text-ink-2">
                <Mail className="size-3.5" aria-hidden />
                Invitation reserved for <span className="font-medium text-ink">{previewError.emailHint}</span>
              </p>
            ) : null}

            <div className="mx-auto mt-7 flex max-w-sm flex-col gap-2.5">
              {previewError.code === 'EMAIL_NOT_VERIFIED' ? (
                <ButtonLink href="/verify-email" size="lg" icon={<Mail className="size-4" />}>
                  Verify my email
                </ButtonLink>
              ) : null}

              {['INVITE_EMAIL_MISMATCH', 'EMAIL_NOT_VERIFIED'].includes(previewError.code) ? (
                <>
                  <form method="post" action="/auth/signout">
                    <input type="hidden" name="next" value={`/login?next=${encodeURIComponent(activeTarget ? inviteUrl(activeTarget) : '/join')}`} />
                    <Button type="submit" variant="outline" size="lg" fullWidth>
                      Sign in with a different account
                    </Button>
                  </form>
                  <Button variant="ghost" size="lg" fullWidth onClick={reset}>
                    Use a different code
                  </Button>
                </>
              ) : previewError.code === 'RATE_LIMITED' ? (
                <>
                  <Button
                    size="lg"
                    icon={<RefreshCw className="size-4" />}
                    onClick={() => activeTarget && void runPreview(activeTarget)}
                  >
                    Try again
                  </Button>
                  <Button variant="ghost" size="lg" onClick={reset}>
                    Use a different code
                  </Button>
                </>
              ) : (
                <>
                  <Button size="lg" icon={<ArrowLeft className="size-4" />} onClick={reset}>
                    Try another code or link
                  </Button>
                  <ButtonLink href="/dashboard" variant="ghost" size="lg">
                    Back to dashboard
                  </ButtonLink>
                </>
              )}
            </div>

            {activeTarget ? (
              <p className="mt-6 text-[12px] text-ink-3">
                Checked at {new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {phase !== 'idle' ? (
        <p className="mt-6 text-center text-[12.5px] text-ink-3">
          <a href="/dashboard" className="underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink">
            Back to dashboard
          </a>
        </p>
      ) : null}
    </div>
  );
}

export function JoinView({ initialToken = null, initialCode = null }: { initialToken?: string | null; initialCode?: string | null }) {
  let initialTarget: Target | null = null;
  let initialInput = '';
  if (initialToken) initialTarget = { kind: 'invite', token: initialToken };
  else if (initialCode) {
    const parsed = parseJoinInput(initialCode);
    if (parsed.kind === 'invite') initialTarget = { kind: 'invite', token: parsed.token };
    else if (parsed.kind === 'code') initialTarget = { kind: 'code', code: parsed.code };
    else initialInput = initialCode;
  }
  return <JoinInner initialTarget={initialTarget} initialInput={initialInput} />;
}
