import { useState, type FormEvent } from 'react';
import { ArrowRight, MailCheck, Send } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/form';
import { FormBanner } from './GoogleButton';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { callbackUrl, friendlyAuthError } from '@/lib/auth-redirect';
import { nextFromSearch } from '@/lib/navigation';

export function VerifyEmailPanel({ initialEmail = '', isAuthed = false, verified = false }: { initialEmail?: string; isAuthed?: boolean; verified?: boolean }) {
  const [email, setEmail] = useState(initialEmail);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  async function resendEmail(target: string): Promise<boolean> {
    try {
      const next = nextFromSearch(window.location.search, '/dashboard');
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: target,
        options: { emailRedirectTo: callbackUrl(next) },
      });
      if (error) {
        setFormError(friendlyAuthError(error.message, 'We couldn’t resend the email. Please wait a moment and try again.'));
        return false;
      }
      return true;
    } catch (err) {
      setFormError(
        friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t resend the email. Check your connection and try again.'),
      );
      return false;
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const target = (isAuthed ? initialEmail : email).trim();
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      setFieldError('Enter the email address you signed up with.');
      return;
    }
    setFieldError(null);
    setLoading(true);
    const ok = await resendEmail(target);
    setLoading(false);
    if (ok) setSent(true);
  }

  return (
    <div className="animate-fade-up">
      <div className="card-surface p-6 sm:p-7">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong dark:text-accent">
          <MailCheck className="size-6" aria-hidden />
        </div>
        {verified ? (
          <>
            <h2 className="mt-5 text-[19px] font-semibold tracking-tight text-ink">Your email is verified</h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">
              You have full access to TOGETHER, including invitations that are locked to your email address.
            </p>
            <Button className="mt-6" size="lg" fullWidth iconRight={<ArrowRight className="size-4" />} onClick={() => window.location.assign('/dashboard')}>
              Go to your dashboard
            </Button>
          </>
        ) : (
          <>
            <h2 className="mt-5 text-[19px] font-semibold tracking-tight text-ink">Verify your email address</h2>
            <p className="mt-2 text-sm leading-relaxed text-ink-2">
              {isAuthed ? (
                <>
                  We sent a verification link to <strong className="font-medium text-ink">{initialEmail || 'your inbox'}</strong>. Click it to
                  verify your address. You can keep using TOGETHER in the meantime, but email-locked invitations need a verified inbox.
                </>
              ) : (
                <>
                  Enter the email address you signed up with and we’ll send a fresh verification link. Clicking it signs you in and
                  verifies your address.
                </>
              )}
            </p>

            {sent ? (
              <div className="mt-4">
                <FormBanner tone="success">
                  If that address is waiting for verification, a new link is on its way. It expires after a short while and works once.
                </FormBanner>
              </div>
            ) : null}
            {formError ? (
              <div className="mt-4">
                <FormBanner>{formError}</FormBanner>
              </div>
            ) : null}

            <form onSubmit={onSubmit} noValidate className="mt-5 flex flex-col gap-4">
              {!isAuthed ? (
                <Field label="Email" htmlFor="verify-email" error={fieldError}>
                  <Input
                    id="verify-email"
                    name="email"
                    type="email"
                    inputMode="email"
                    autoComplete="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    invalid={Boolean(fieldError)}
                    required
                  />
                </Field>
              ) : null}
              <Button type="submit" variant={isAuthed ? 'primary' : 'primary'} size="lg" fullWidth loading={loading} icon={<Send className="size-4" />}>
                {loading ? 'Sending…' : 'Send verification link'}
              </Button>
            </form>

            <div className="mt-6 flex flex-col gap-2 text-center text-sm text-ink-2">
              <a href="/dashboard" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
                {isAuthed ? 'Back to dashboard' : 'Go to sign in'}
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
