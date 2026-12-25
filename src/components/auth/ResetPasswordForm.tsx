import { useState, type FormEvent } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, PasswordInput } from '@/components/ui/form';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { friendlyAuthError } from '@/lib/auth-redirect';
import { AuthDivider, FormBanner, GoogleButton } from './GoogleButton';

const MIN_LENGTH = 8;

export function ResetPasswordForm() {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ password?: string; confirm?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const errors: { password?: string; confirm?: string } = {};
    if (!password) errors.password = 'Choose a new password.';
    else if (password.length < MIN_LENGTH) errors.password = `Use at least ${MIN_LENGTH} characters.`;
    else if (password.length > 72) errors.password = 'Use 72 characters or fewer.';
    else if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) errors.password = 'Mix at least one letter and one number.';
    if (!confirm) errors.confirm = 'Repeat your new password.';
    else if (confirm !== password) errors.confirm = 'Those passwords don’t match.';
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return;

    setLoading(true);
    try {
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        const message = friendlyAuthError(error.message, 'We couldn’t update your password. Please request a new link and try again.');
        if (/expired|session|not logged in|auth session missing/i.test(error.message)) {
          setFormError('Your reset link has expired or was already used. Request a new one below.');
        } else {
          setFormError(message);
        }
        setLoading(false);
        return;
      }
      setDone(true);
      setLoading(false);
    } catch (err) {
      setFormError(
        friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t update your password. Check your connection and try again.'),
      );
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="animate-fade-up">
        <div className="card-surface p-6 sm:p-7">
          <div className="flex size-12 items-center justify-center rounded-2xl bg-good-soft text-good">
            <ShieldCheck className="size-6" aria-hidden />
          </div>
          <h2 className="mt-5 text-[19px] font-semibold tracking-tight text-ink">Password updated</h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-2">
            You’re signed in with your new password. Use it the next time you sign in on another device.
          </p>
          <Button
            className="mt-6"
            size="lg"
            fullWidth
            iconRight={<ArrowRight className="size-4" />}
            onClick={() => window.location.assign('/dashboard')}
          >
            Go to your dashboard
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {formError ? <FormBanner>{formError}</FormBanner> : null}

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field
          label="New password"
          htmlFor="reset-password"
          error={fieldErrors.password}
          hint={`At least ${MIN_LENGTH} characters, with a letter and a number.`}
        >
          <PasswordInput
            id="reset-password"
            name="new-password"
            autoComplete="new-password"
            placeholder="Choose a new password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            invalid={Boolean(fieldErrors.password)}
            data-autofocus
            required
          />
        </Field>

        <Field label="Confirm new password" htmlFor="reset-confirm" error={fieldErrors.confirm}>
          <PasswordInput
            id="reset-confirm"
            name="confirm-password"
            autoComplete="new-password"
            placeholder="Repeat your new password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            invalid={Boolean(fieldErrors.confirm)}
            required
          />
        </Field>

        <Button type="submit" size="lg" fullWidth loading={loading} iconRight={<ArrowRight className="size-4" />}>
          {loading ? 'Updating…' : 'Update password'}
        </Button>
      </form>

      <AuthDivider label="or" />
      <GoogleButton label="Continue with Google instead" />

      <p className="mt-6 text-center text-[13px] leading-relaxed text-ink-2">
        Link expired?{' '}
        <a href="/forgot-password" className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
          Request a new reset link
        </a>
      </p>
    </div>
  );
}
