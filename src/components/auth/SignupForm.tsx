import { useState, type FormEvent } from 'react';
import { ArrowRight, MailCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input, PasswordInput } from '@/components/ui/form';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { callbackUrl, friendlyAuthError, nextFromSearch } from '@/lib/auth-redirect';
import { useAuthParams } from '@/lib/auth-search';
import { AuthDivider, FormBanner, GoogleButton } from './GoogleButton';

const RESEND_COOLDOWN_SECONDS = 45;

export function SignupForm() {
  const { next: nextParam } = useAuthParams();
  const next = nextFromSearch(`?next=${encodeURIComponent(nextParam)}`, '/dashboard');

  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ displayName?: string; email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [awaitingEmail, setAwaitingEmail] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendNote, setResendNote] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  function validate(): boolean {
    const errors: { displayName?: string; email?: string; password?: string } = {};
    if (!displayName.trim()) errors.displayName = 'Tell us what to call you.';
    else if (displayName.trim().length > 60) errors.displayName = 'Display names can be up to 60 characters.';
    if (!email.trim()) errors.email = 'Enter your email address.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'That email address doesn’t look right.';
    if (!password) errors.password = 'Choose a password.';
    else if (password.length < 8) errors.password = 'Use at least 8 characters.';
    else if (password.length > 72) errors.password = 'Use 72 characters or fewer.';
    else if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) errors.password = 'Mix at least one letter and one number.';
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  function startCooldown() {
    setCooldown(RESEND_COOLDOWN_SECONDS);
    const timer = window.setInterval(() => {
      setCooldown((current) => {
        if (current <= 1) {
          window.clearInterval(timer);
          return 0;
        }
        return current - 1;
      });
    }, 1000);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!validate()) return;

    setLoading(true);
    try {
      const supabase = createBrowserSupabase();
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { display_name: displayName.trim(), full_name: displayName.trim() },
          emailRedirectTo: callbackUrl(next),
        },
      });
      if (error) {
        setFormError(friendlyAuthError(error.message, 'We couldn’t create your account. Please try again.'));
        setLoading(false);
        return;
      }
      if (data.session) {
        window.location.assign(next);
        return;
      }
      // Email confirmation is required before a session is issued.
      setAwaitingEmail(true);
      setLoading(false);
      startCooldown();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setFormError(
        friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t create your account. Check your connection and try again.'),
      );
      setLoading(false);
    }
  }

  async function resend() {
    if (cooldown > 0 || resending) return;
    setResending(true);
    setResendNote(null);
    try {
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email: email.trim(),
        options: { emailRedirectTo: callbackUrl(next) },
      });
      if (error) {
        setResendNote(friendlyAuthError(error.message, 'We couldn’t resend the email. Please try again in a moment.'));
      } else {
        setResendNote('Sent. Give it a minute to arrive, and check your spam folder too.');
        startCooldown();
      }
    } catch {
      setResendNote('We couldn’t resend the email. Check your connection and try again.');
    }
    setResending(false);
  }

  if (awaitingEmail) {
    return (
      <div className="animate-fade-up">
        <div className="card-surface p-6 sm:p-7">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong dark:text-accent">
            <MailCheck className="size-6" aria-hidden />
          </div>
          <h2 className="mt-5 text-[19px] font-semibold tracking-tight text-ink">Check your inbox</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-2">
            We sent a verification link to <strong className="font-medium text-ink">{email.trim()}</strong>. Click it to
            activate your account — the link brings you straight back here.
          </p>
          <ul className="mt-4 space-y-1.5 text-[13px] leading-relaxed text-ink-3">
            <li>· The link expires after a short while and works only once.</li>
            <li>· Can’t find it? Check spam or promotions.</li>
          </ul>

          {resendNote ? (
            <p role="status" className="mt-4 rounded-xl bg-surface-2 px-3.5 py-2.5 text-[13px] leading-relaxed text-ink-2">
              {resendNote}
            </p>
          ) : null}

          <div className="mt-6 flex flex-col gap-2.5">
            <Button variant="outline" onClick={resend} loading={resending} disabled={cooldown > 0} fullWidth>
              {cooldown > 0 ? `Resend available in ${cooldown}s` : 'Resend verification email'}
            </Button>
            <Button variant="ghost" onClick={() => setAwaitingEmail(false)} fullWidth>
              Use a different email
            </Button>
          </div>
        </div>

        <p className="mt-6 text-center text-sm text-ink-2">
          Already verified?{' '}
          <a
            href={`/login${next !== '/dashboard' ? `?next=${encodeURIComponent(next)}` : ''}`}
            className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent"
          >
            Sign in
          </a>
        </p>
      </div>
    );
  }

  return (
    <div>
      {formError ? <FormBanner>{formError}</FormBanner> : null}

      <GoogleButton label="Sign up with Google" />
      <AuthDivider label="or sign up with email" />

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Display name" htmlFor="signup-name" error={fieldErrors.displayName} hint="This is how you’ll appear to other members.">
          <Input
            id="signup-name"
            name="displayName"
            type="text"
            autoComplete="name"
            placeholder="e.g. Amara Okafor"
            maxLength={60}
            value={displayName}
            onChange={(event) => setDisplayName(event.target.value)}
            invalid={Boolean(fieldErrors.displayName)}
            data-autofocus
            required
          />
        </Field>

        <Field label="Email" htmlFor="signup-email" error={fieldErrors.email}>
          <Input
            id="signup-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            invalid={Boolean(fieldErrors.email)}
            required
          />
        </Field>

        <Field
          label="Password"
          htmlFor="signup-password"
          error={fieldErrors.password}
          hint="At least 8 characters, with a letter and a number."
        >
          <PasswordInput
            id="signup-password"
            name="password"
            autoComplete="new-password"
            placeholder="Choose a password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            invalid={Boolean(fieldErrors.password)}
            required
          />
        </Field>

        <Button type="submit" size="lg" fullWidth loading={loading} iconRight={<ArrowRight className="size-4" />}>
          {loading ? 'Creating your account…' : 'Create account'}
        </Button>

        <p className="text-center text-[12.5px] leading-relaxed text-ink-3">
          By creating an account you agree to keep the rooms you join kind and private.
        </p>
      </form>

      <p className="mt-6 text-center text-sm text-ink-2">
        Already have an account?{' '}
        <a
          href={`/login${next !== '/dashboard' ? `?next=${encodeURIComponent(next)}` : ''}`}
          className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent"
        >
          Sign in
        </a>
      </p>
    </div>
  );
}
