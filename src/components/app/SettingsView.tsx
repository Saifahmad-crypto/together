import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  AlertTriangle,
  BadgeCheck,
  Check,
  KeyRound,
  Laptop,
  Mail,
  Monitor,
  Moon,
  Palette,
  Save,
  ShieldCheck,
  Sun,
  Trash2,
  UserRound,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ErrorState, Skeleton } from '@/components/ui/feedback';
import { Field, Input, PasswordInput } from '@/components/ui/form';
import { ToastProvider, useToast } from '@/components/ui/Toast';
import { FormBanner } from '@/components/auth/GoogleButton';
import { ApiRequestError, apiFetch, errorMessage } from '@/lib/api-client';
import { setFlash } from '@/lib/flash';
import { NotificationPreferences } from './NotificationPreferences';
import { AVATAR_PALETTE } from '@/lib/format';
import { setThemePreference } from '@/lib/theme';
import { AVATAR_COLORS, type AvatarColor, type Profile, type ThemePreference } from '@/lib/types';

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; description: string; icon: typeof Sun }> = [
  { value: 'light', label: 'Light', description: 'Warm paper', icon: Sun },
  { value: 'dark', label: 'Dark', description: 'Charcoal & ember', icon: Moon },
  { value: 'system', label: 'System', description: 'Match this device', icon: Monitor },
];

function SettingsSkeleton() {
  return (
    <div className="flex flex-col gap-8" aria-busy="true" aria-label="Loading settings">
      <div>
        <Skeleton className="h-4 w-24" />
        <Skeleton className="mt-4 h-12 w-64" />
        <Skeleton className="mt-3 h-4 w-80 max-w-full" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.5fr_1fr]">
        <div className="flex flex-col gap-5">
          {[0, 1].map((index) => (
            <div key={index} className="rounded-3xl border border-line bg-surface p-6">
              <Skeleton className="h-5 w-32" />
              <Skeleton className="mt-6 h-20 w-full rounded-2xl" />
              <Skeleton className="mt-4 h-11 w-full rounded-xl" />
              <Skeleton className="mt-4 h-11 w-40 rounded-full" />
            </div>
          ))}
        </div>
        <div className="flex flex-col gap-5">
          {[0, 1].map((index) => (
            <div key={index} className="rounded-3xl border border-line bg-surface p-6">
              <Skeleton className="h-5 w-28" />
              <Skeleton className="mt-5 h-4 w-full" />
              <Skeleton className="mt-2 h-4 w-3/4" />
              <Skeleton className="mt-5 h-10 w-44 rounded-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SectionTitle({ icon, title, description }: { icon: ReactNode; title: string; description?: string }) {
  return (
    <div className="flex items-start gap-3">
      <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-ink-2">{icon}</span>
      <div>
        <h2 className="text-[16px] font-semibold tracking-tight text-ink">{title}</h2>
        {description ? <p className="mt-1 text-[13px] leading-relaxed text-ink-2">{description}</p> : null}
      </div>
    </div>
  );
}

function SettingsInner() {
  const { toast } = useToast();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);

  const load = useCallback(async (mode: 'initial' | 'retry' = 'initial') => {
    if (mode === 'retry') setRetrying(true);
    else setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<Profile>('/api/profile');
      setProfile(result);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.assign('/login?next=%2Fsettings');
        return;
      }
      setError(errorMessage(err, 'We couldn’t load your settings. Please try again.'));
    } finally {
      setLoading(false);
      setRetrying(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Toast queued before a reload (profile save refreshes the shell via reload).
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.sessionStorage.getItem('together:flash');
      if (raw) window.sessionStorage.removeItem('together:flash');
    } catch {
      raw = null;
    }
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as { tone?: string; title?: string; description?: string };
      if (typeof parsed.title === 'string') {
        toast({
          tone: parsed.tone === 'error' ? 'error' : parsed.tone === 'info' ? 'info' : 'success',
          title: parsed.title,
          ...(typeof parsed.description === 'string' ? { description: parsed.description } : {}),
        });
      }
    } catch {
      /* ignore malformed flash */
    }
  }, [toast]);

  if (loading) return <SettingsSkeleton />;
  if (error || !profile) {
    return (
      <div className="pt-6">
        <ErrorState
          title="Settings didn’t load"
          message={error ?? 'Something went wrong. Please try again.'}
          onRetry={() => void load('retry')}
          retrying={retrying}
          className="mx-auto max-w-xl"
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-7 sm:gap-8">
      <header className="animate-rise">
        <p className="eyebrow">Your account</p>
        <h1 className="display mt-3 text-[clamp(2.5rem,5.4vw,3.9rem)] leading-[1.02] text-ink">
          Settings<em className="italic text-accent">.</em>
        </h1>
        <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-ink-2">
          How you appear in rooms, how TOGETHER looks on your devices, and the keys to your account.
        </p>
      </header>

      <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
        {/* ---------------- Left column ---------------- */}
        <div className="flex min-w-0 flex-col gap-5">
          <ProfileSection profile={profile} />
          <AppearanceSection
            theme={profile.theme}
            onChange={(theme) => {
              setThemePreference(theme, { persistProfile: true });
              setProfile((current) => (current ? { ...current, theme } : current));
              toast({ tone: 'success', title: 'Appearance updated', description: 'Saved to your profile and this device.' });
            }}
          />
          <PasswordSection hasPassword={profile.providers.includes('email')} />
        </div>

        {/* ---------------- Right column ---------------- */}
        <div className="flex min-w-0 flex-col gap-5">
          <AccountSection profile={profile} />
          <SessionSection />
          <DangerSection />
          <NotificationPreferences />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

function ProfileSection({ profile }: { profile: Profile }) {
  const { toast } = useToast();
  const [displayName, setDisplayName] = useState(profile.displayName);
  const [avatarColor, setAvatarColor] = useState<AvatarColor>(profile.avatarColor);
  const [avatarUrl, setAvatarUrl] = useState(profile.avatarUrl ?? '');
  const [fieldErrors, setFieldErrors] = useState<{ displayName?: string; avatarUrl?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const trimmedName = displayName.trim();
  const trimmedUrl = avatarUrl.trim();
  const dirty =
    trimmedName !== profile.displayName ||
    avatarColor !== profile.avatarColor ||
    trimmedUrl !== (profile.avatarUrl ?? '');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { displayName?: string; avatarUrl?: string } = {};
    if (!trimmedName) errors.displayName = 'Display name can’t be empty.';
    else if (trimmedName.length > 60) errors.displayName = 'Display names can be up to 60 characters.';
    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl);
        if (parsed.protocol !== 'https:') errors.avatarUrl = 'Image URLs must start with https://';
      } catch {
        errors.avatarUrl = 'Enter a valid image URL.';
      }
      if (trimmedUrl.length > 2048) errors.avatarUrl = 'That URL is too long.';
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSaving(true);
    try {
      await apiFetch<Profile>('/api/profile', {
        method: 'PATCH',
        body: {
          displayName: trimmedName,
          avatarColor,
          avatarUrl: trimmedUrl || null,
        },
      });
      setFlash({ tone: 'success', title: 'Profile saved', description: 'Your new look is live across your rooms.' });
      // Reload so the sidebar, avatar and server-rendered shell pick up the changes.
      window.location.reload();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        window.location.assign('/login?next=%2Fsettings');
        return;
      }
      setFormError(errorMessage(err, 'We couldn’t save your profile. Please try again.'));
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="profile-heading" className="card-surface animate-rise p-5 [animation-delay:60ms] sm:p-6">
      <SectionTitle
        icon={<UserRound className="size-4" aria-hidden />}
        title="Profile"
        description="This is how you appear to other members in rooms and in activity."
      />

      {formError ? (
        <div className="mt-5">
          <FormBanner>{formError}</FormBanner>
        </div>
      ) : null}

      <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-5">
        {/* Live preview */}
        <div className="flex items-center gap-4 rounded-2xl border border-line bg-bg/60 p-4">
          <Avatar name={trimmedName || 'Member'} avatarUrl={trimmedUrl || null} color={avatarColor} size="xl" />
          <div className="min-w-0">
            <p className="truncate text-[17px] font-semibold tracking-tight text-ink">{trimmedName || 'Your name'}</p>
            <p className="mt-0.5 truncate text-[13px] text-ink-2">{profile.email}</p>
            <p className="mt-2 inline-flex items-center gap-1.5 text-[11.5px] text-ink-3">
              <Palette className="size-3.5" aria-hidden />
              {AVATAR_PALETTE[avatarColor]?.label ?? 'Ember'} · live preview
            </p>
          </div>
        </div>

        <Field label="Display name" htmlFor="settings-name" error={fieldErrors.displayName} hint="First and last name, a nickname — whatever feels right.">
          <Input
            id="settings-name"
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            maxLength={60}
            autoComplete="name"
            invalid={Boolean(fieldErrors.displayName)}
          />
        </Field>

        <fieldset>
          <legend className="mb-2 text-[13px] font-medium text-ink">Avatar colour</legend>
          <div className="flex flex-wrap gap-2">
            {AVATAR_COLORS.map((color) => {
              const palette = AVATAR_PALETTE[color];
              const selected = avatarColor === color;
              return (
                <button
                  key={color}
                  type="button"
                  onClick={() => setAvatarColor(color)}
                  aria-label={`${palette.label} avatar colour`}
                  aria-pressed={selected}
                  title={palette.label}
                  className={`relative inline-flex size-9 items-center justify-center rounded-full transition-transform duration-150 hover:scale-110 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    selected ? 'ring-2 ring-ink ring-offset-2 ring-offset-surface' : ''
                  }`}
                  style={{ backgroundColor: palette.bg }}
                >
                  {selected ? <Check className="size-4" style={{ color: palette.fg }} aria-hidden /> : null}
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-[12.5px] text-ink-3">Used for your initials when you don’t have a photo.</p>
        </fieldset>

        <Field
          label="Avatar image URL"
          htmlFor="settings-avatar-url"
          optional
          error={fieldErrors.avatarUrl}
          hint="Paste an https:// link to a square photo (for example from your Google account or a Gravatar). File uploads aren’t part of Phase 1."
        >
          <Input
            id="settings-avatar-url"
            type="url"
            inputMode="url"
            value={avatarUrl}
            onChange={(event) => setAvatarUrl(event.target.value)}
            placeholder="https://…"
            invalid={Boolean(fieldErrors.avatarUrl)}
            autoComplete="off"
          />
        </Field>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <p className="text-[12.5px] text-ink-3">{dirty ? 'You have unsaved changes.' : 'Everything is saved.'}</p>
          <Button type="submit" loading={saving} disabled={!dirty} icon={!saving ? <Save className="size-4" /> : undefined}>
            {saving ? 'Saving…' : 'Save profile'}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Appearance
// ---------------------------------------------------------------------------

function AppearanceSection({ theme, onChange }: { theme: ThemePreference; onChange: (theme: ThemePreference) => void }) {
  return (
    <section aria-labelledby="appearance-heading" className="card-surface animate-rise p-5 [animation-delay:90ms] sm:p-6">
      <SectionTitle
        icon={<Sun className="size-4" aria-hidden />}
        title="Appearance"
        description="Saved to your profile so every device you sign in to looks the same."
      />
      <div id="appearance-heading" className="sr-only">
        Appearance
      </div>
      <div role="radiogroup" aria-label="Theme" className="mt-5 grid gap-2.5 sm:grid-cols-3">
        {THEME_OPTIONS.map((option) => {
          const Icon = option.icon;
          const selected = theme === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => {
                if (!selected) onChange(option.value);
              }}
              className={`flex items-center gap-3 rounded-2xl border p-3.5 text-left transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent sm:flex-col sm:items-start sm:gap-2 ${
                selected
                  ? 'border-accent bg-accent-soft/70 shadow-[0_10px_24px_-18px_var(--accent)]'
                  : 'border-line bg-bg/50 hover:border-line-strong hover:bg-surface-2'
              }`}
            >
              <span
                className={`flex size-9 items-center justify-center rounded-xl ${
                  selected ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-ink-2'
                }`}
              >
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block text-[13.5px] font-medium text-ink">{option.label}</span>
                <span className="block text-[12px] text-ink-2">{option.description}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-4 flex items-start gap-2 text-[12.5px] leading-relaxed text-ink-3">
        <Laptop className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        “System” follows your device’s light or dark setting and switches automatically when it changes.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Password
// ---------------------------------------------------------------------------

function PasswordSection({ hasPassword }: { hasPassword: boolean }) {
  const { toast } = useToast();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ current?: string; next?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { current?: string; next?: string; confirm?: string } = {};
    if (hasPassword && !currentPassword) errors.current = 'Enter your current password.';
    if (!newPassword) errors.next = 'Choose a new password.';
    else if (newPassword.length < 8) errors.next = 'Use at least 8 characters.';
    else if (newPassword.length > 72) errors.next = 'Use 72 characters or fewer.';
    else if (!/[A-Za-z]/.test(newPassword) || !/[0-9]/.test(newPassword)) errors.next = 'Mix at least one letter and one number.';
    if (!confirm) errors.confirm = 'Repeat your new password.';
    else if (confirm !== newPassword) errors.confirm = 'Those passwords don’t match.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setSaving(true);
    try {
      await apiFetch('/api/account/password', {
        method: 'POST',
        body: { currentPassword: hasPassword ? currentPassword : '', newPassword },
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirm('');
      setSaving(false);
      toast({
        tone: 'success',
        title: hasPassword ? 'Password changed' : 'Password set',
        description: 'Use your new password the next time you sign in on another device.',
      });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          window.location.assign('/login?next=%2Fsettings');
          return;
        }
        if (err.code === 'INVALID_CREDENTIALS') {
          setFieldErrors({ current: 'Your current password is incorrect.' });
        } else {
          setFormError(err.message);
        }
      } else {
        setFormError(errorMessage(err, 'We couldn’t update your password. Please try again.'));
      }
      setSaving(false);
    }
  }

  return (
    <section aria-labelledby="password-heading" className="card-surface animate-rise p-5 [animation-delay:120ms] sm:p-6">
      <SectionTitle
        icon={<KeyRound className="size-4" aria-hidden />}
        title={hasPassword ? 'Change password' : 'Set a password'}
        description={
          hasPassword
            ? 'Choose something new. You’ll stay signed in on this device.'
            : 'You signed up with Google. Add a password to also be able to sign in with your email.'
        }
      />
      <div id="password-heading" className="sr-only">
        {hasPassword ? 'Change password' : 'Set a password'}
      </div>

      {formError ? (
        <div className="mt-5">
          <FormBanner>{formError}</FormBanner>
        </div>
      ) : null}

      <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-4">
        {hasPassword ? (
          <Field label="Current password" htmlFor="settings-current-password" error={fieldErrors.current}>
            <PasswordInput
              id="settings-current-password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              invalid={Boolean(fieldErrors.current)}
            />
          </Field>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="New password" htmlFor="settings-new-password" error={fieldErrors.next} hint="8+ characters, with a letter and a number.">
            <PasswordInput
              id="settings-new-password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              invalid={Boolean(fieldErrors.next)}
            />
          </Field>
          <Field label="Confirm new password" htmlFor="settings-confirm-password" error={fieldErrors.confirm}>
            <PasswordInput
              id="settings-confirm-password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              invalid={Boolean(fieldErrors.confirm)}
            />
          </Field>
        </div>

        <div className="flex justify-end border-t border-line pt-4">
          <Button type="submit" variant="outline" loading={saving} icon={!saving ? <ShieldCheck className="size-4" /> : undefined}>
            {saving ? 'Updating…' : hasPassword ? 'Update password' : 'Set password'}
          </Button>
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Account summary
// ---------------------------------------------------------------------------

function AccountSection({ profile }: { profile: Profile }) {
  const providerLabel = profile.providers.includes('google')
    ? profile.providers.includes('email')
      ? 'Google & email'
      : 'Google'
    : 'Email & password';

  return (
    <section aria-labelledby="account-heading" className="card-surface animate-rise p-5 [animation-delay:100ms] sm:p-6">
      <SectionTitle icon={<Mail className="size-4" aria-hidden />} title="Account" />
      <div id="account-heading" className="sr-only">
        Account
      </div>
      <dl className="mt-5 flex flex-col gap-4 text-[13.5px]">
        <div>
          <dt className="text-[11.5px] uppercase tracking-[0.12em] text-ink-3">Email address</dt>
          <dd className="mt-1 flex flex-wrap items-center gap-2 font-medium text-ink">
            <span className="break-all">{profile.email}</span>
            {profile.emailVerified ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-good-soft px-2 py-0.5 text-[11px] font-medium text-good">
                <BadgeCheck className="size-3" aria-hidden />
                Verified
              </span>
            ) : (
              <a href="/verify-email" className="rounded-full bg-warn-soft px-2 py-0.5 text-[11px] font-medium text-warn hover:underline">
                Not verified — fix this
              </a>
            )}
          </dd>
        </div>
        <div>
          <dt className="text-[11.5px] uppercase tracking-[0.12em] text-ink-3">Sign-in method</dt>
          <dd className="mt-1 font-medium text-ink">{providerLabel}</dd>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <dt className="text-[11.5px] uppercase tracking-[0.12em] text-ink-3">Member since</dt>
            <dd className="mt-1 font-medium text-ink">{new Date(profile.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</dd>
          </div>
          <div>
            <dt className="text-[11.5px] uppercase tracking-[0.12em] text-ink-3">Last sign-in</dt>
            <dd className="mt-1 font-medium text-ink">
              {profile.lastSignInAt
                ? new Date(profile.lastSignInAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
                : '—'}
            </dd>
          </div>
        </div>
      </dl>
      <p className="mt-5 rounded-2xl bg-surface-2/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-ink-2">
        Your email address is never shown to other members — they only see your display name and avatar.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

function SessionSection() {
  const [open, setOpen] = useState(false);

  async function signOutEverywhere() {
    try {
      await apiFetch('/api/account/signout-all', { method: 'POST' });
    } catch (err) {
      if (!(err instanceof ApiRequestError && err.status === 401)) {
        throw new Error(errorMessage(err, 'We couldn’t sign you out everywhere. Please try again.'));
      }
    }
    window.location.assign('/login?notice=signed-out');
  }

  return (
    <section aria-labelledby="sessions-heading" className="card-surface animate-rise p-5 [animation-delay:140ms] sm:p-6">
      <SectionTitle
        icon={<Laptop className="size-4" aria-hidden />}
        title="Sessions"
        description="Signed in on a shared computer, or think someone else has your password?"
      />
      <div id="sessions-heading" className="sr-only">
        Sessions
      </div>
      <p className="mt-4 text-[13px] leading-relaxed text-ink-2">
        Signing out everywhere ends every active session for your account, including this one. You’ll need to sign in again
        on each device.
      </p>
      <Button variant="outline" className="mt-4" icon={<ShieldCheck className="size-4" />} onClick={() => setOpen(true)}>
        Sign out of all devices
      </Button>

      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        onConfirm={signOutEverywhere}
        title="Sign out of all devices?"
        description="Every session for your account will end, including the one you’re using right now."
        confirmLabel="Sign out everywhere"
        confirmLabelBusy="Signing out…"
        tone="primary"
        icon={<ShieldCheck className="size-4" aria-hidden />}
      />
    </section>
  );
}

// ---------------------------------------------------------------------------
// Danger zone
// ---------------------------------------------------------------------------

function DangerSection() {
  const [open, setOpen] = useState(false);

  async function deleteAccount() {
    try {
      await apiFetch('/api/account/delete', { method: 'POST', body: { confirmation: 'DELETE' } });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        if (err.status === 401) {
          window.location.assign('/login');
          return;
        }
        throw new Error(err.message);
      }
      throw err;
    }
    window.location.assign('/login?notice=account-deleted');
  }

  return (
    <section aria-labelledby="danger-heading" className="animate-rise rounded-3xl border border-danger/25 bg-danger-soft/40 p-5 [animation-delay:170ms] sm:p-6">
      <SectionTitle
        icon={<AlertTriangle className="size-4 text-danger" aria-hidden />}
        title="Delete account"
        description="Permanently remove your account and everything connected to it."
      />
      <div id="danger-heading" className="sr-only">
        Delete account
      </div>
      <ul className="mt-4 space-y-1.5 text-[13px] leading-relaxed text-ink-2">
        <li>· Every room you own is deleted for all of its members</li>
        <li>· Invitation links you created stop working</li>
        <li>· Your profile, memberships and activity are erased</li>
      </ul>
      <Button variant="danger-outline" className="mt-4" icon={<Trash2 className="size-4" />} onClick={() => setOpen(true)}>
        Delete my account
      </Button>

      <ConfirmDialog
        open={open}
        onClose={() => setOpen(false)}
        onConfirm={deleteAccount}
        title="Delete your account?"
        description="This is permanent. Your profile, memberships and every room you own will be deleted for everyone."
        confirmLabel="Permanently delete account"
        confirmLabelBusy="Deleting…"
        icon={<Trash2 className="size-4" aria-hidden />}
        requireText="DELETE"
        requireLabel="Type DELETE to confirm"
        requirePlaceholder="DELETE"
      />
    </section>
  );
}

export function SettingsView() {
  return (
    <ToastProvider>
      <SettingsInner />
    </ToastProvider>
  );
}
