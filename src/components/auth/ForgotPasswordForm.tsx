import { useEffect, useState, type FormEvent } from 'react';
import { ArrowLeft, MailCheck, Send } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/form';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { callbackUrl, friendlyAuthError } from '@/lib/auth-redirect';
import { errorParamMessage, noticeParamMessage, useAuthParams } from '@/lib/auth-search';
import { FormBanner } from './GoogleButton';

export function ForgotPasswordForm() {
  const { error: errorParam, notice } = useAuthParams();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);

  const paramError = errorParamMessage(errorParam);
  const paramNotice = noticeParamMessage(notice);

  // Pre-fill from ?email= after mount (avoids an SSR/client hydration mismatch).
  useEffect(() => {
    const preset = new URLSearchParams(window.location.search).get('email');
    if (preset) setEmail((current) => current || preset);
  }, []);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const trimmed = email.trim();
    if (!trimmed) {
      setFieldError('Enter the email address for your account.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setFieldError('That email address doesn’t look right.');
      return;
    }
    setFieldError(null);
    setLoading(true);
    try {
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.resetPasswordForEmail(trimmed, {
        redirectTo: callbackUrl('/reset-password'),
      });
      if (error) {
        setFormError(friendlyAuthError(error.message, 'We couldn’t send the reset email. Please try again.'));
        setLoading(false);
        return;
      }
      setSent(true);
      setLoading(false);
    } catch (err) {
      setFormError(
        friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t send the reset email. Check your connection and try again.'),
      );
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <div className="animate-fade-up">
        <div className="card-surface p-6 sm:p-7">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-accent-soft text-accent-strong dark:text-accent">
            <MailCheck className="size-6" aria-hidden />
          </div>
          <h2 className="mt-5 text-[19px] font-semibold tracking-tight text-ink">Check your inbox</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-2">
            If an account exists for <strong className="font-medium text-ink">{email.trim()}</strong>, a password reset
            link is on its way. For your security we don’t say whether an account exists.
          </p>
          <p className="mt-3 text-[13px] leading-relaxed text-ink-3">
            The link can only be used once and expires shortly. If it doesn’t arrive, check spam or try again in a
            minute.
          </p>
          <div className="mt-6 flex flex-col gap-2.5">
            <Button variant="outline" onClick={() => setSent(false)} fullWidth>
              Use a different email
            </Button>
            <ButtonLink href="/login" variant="ghost" fullWidth icon={<ArrowLeft className="size-4" />}>
              Back to sign in
            </ButtonLink>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {paramNotice ? <FormBanner tone="info">{paramNotice}</FormBanner> : null}
      {paramError ? <FormBanner>{paramError}</FormBanner> : null}
      {formError ? <FormBanner>{formError}</FormBanner> : null}

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field
          label="Email"
          htmlFor="forgot-email"
          error={fieldError}
          hint="Enter the address you signed up with and we’ll send a reset link."
        >
          <Input
            id="forgot-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            invalid={Boolean(fieldError)}
            data-autofocus
            required
          />
        </Field>

        <Button type="submit" size="lg" fullWidth loading={loading} icon={<Send className="size-4" />}>
          {loading ? 'Sending…' : 'Send reset link'}
        </Button>
      </form>

      <p className="mt-7 text-center text-sm text-ink-2">
        Remembered it?{' '}
        <a href="/login" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
          Back to sign in
        </a>
      </p>
    </div>
  );
}
