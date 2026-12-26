import { useState, type FormEvent } from 'react';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/form';
import { FormBanner } from './GoogleButton';
import { nextFromLocation } from '@/lib/auth-redirect';

export function GuestForm() {
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const expired =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('notice') === 'guest-expired';

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = displayName.trim();
    if (!name) {
      setError('Enter a display name so people in the room know it is you.');
      return;
    }
    if (name.length > 60) {
      setError('Display names can be up to 60 characters.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/guest/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ displayName: name }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        data?: { displayName?: string };
        error?: { message?: string };
        message?: string;
      };
      if (!res.ok) {
        throw new Error(payload.error?.message ?? payload.message ?? 'Could not start a guest session. Please try again.');
      }
      window.location.assign(nextFromLocation('/rooms'));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start a guest session. Please try again.');
      setLoading(false);
    }
  }

  return (
    <div>
      {expired ? (
        <FormBanner>
          Your guest session expired, so you were signed out. Pick a display name to continue — rooms you own stay
          available to rejoin with a new guest session only if the room owner re-invites you. Creating a free account
          keeps your rooms permanently.
        </FormBanner>
      ) : null}
      {error ? <FormBanner>{error}</FormBanner> : null}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Display name" htmlFor="guest-name" error={error ?? undefined} hint="This is how you will appear to other members.">
          <Input
            id="guest-name"
            name="displayName"
            type="text"
            autoComplete="off"
            placeholder="e.g. Alex"
            maxLength={60}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            invalid={Boolean(error)}
            data-autofocus
            required
          />
        </Field>
        <Button type="submit" size="lg" fullWidth loading={loading} iconRight={<ArrowRight className="size-4" />}>
          {loading ? 'Starting…' : 'Continue as guest'}
        </Button>
        <p className="text-center text-[12.5px] leading-relaxed text-ink-3">
          No email or password needed. Guest sessions expire after a day — create a free account any time to keep your
          rooms.
        </p>
      </form>
      <p className="mt-6 text-center text-sm text-ink-2">
        Prefer an account?{' '}
        <a href="/signup" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
          Create one
        </a>{' '}
        ·{' '}
        <a href="/login" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
          Sign in
        </a>
      </p>
    </div>
  );
}
