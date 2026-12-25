import { useEffect, useState, type FormEvent } from 'react';
import { ArrowRight, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Field, Input, PasswordInput } from '@/components/ui/form';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { friendlyAuthError, nextFromSearch } from '@/lib/auth-redirect';
import { errorParamMessage, noticeParamMessage, useAuthParams } from '@/lib/auth-search';
import { AuthDivider, FormBanner, GoogleButton } from './GoogleButton';

export function LoginForm() {
  const { next: nextParam, error: errorParam, notice } = useAuthParams();
  const next = nextFromSearch(`?next=${encodeURIComponent(nextParam)}`, '/dashboard');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // OAuth providers can redirect back with the error in the URL fragment.
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const hashError = hash.get('error_description') ?? hash.get('error');
    if (hashError) setFormError(errorParamMessage('oauth') ?? hashError);
  }, []);

  const paramError = errorParamMessage(errorParam);
  const paramNotice = noticeParamMessage(notice);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: { email?: string; password?: string } = {};
    if (!email.trim()) errors.email = 'Enter your email address.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errors.email = 'That email address doesn’t look right.';
    if (!password) errors.password = 'Enter your password.';
    setFieldErrors(errors);
    setFormError(null);
    if (Object.keys(errors).length > 0) return;

    setLoading(true);
    try {
      const supabase = createBrowserSupabase();
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        setFormError(friendlyAuthError(error.message, 'We couldn’t sign you in. Please try again.'));
        setLoading(false);
        return;
      }
      // Full navigation so the server sees the fresh session cookies.
      window.location.assign(next);
    } catch (err) {
      setFormError(friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t sign you in. Check your connection and try again.'));
      setLoading(false);
    }
  }

  const signupHref = nextParam ? `/signup?next=${encodeURIComponent(next)}` : '/signup';

  return (
    <div>
      {paramError && !formError ? <FormBanner>{paramError}</FormBanner> : null}
      {paramNotice && !formError ? <FormBanner tone="success">{paramNotice}</FormBanner> : null}
      {formError ? <FormBanner>{formError}</FormBanner> : null}

      <GoogleButton label="Continue with Google" />
      <AuthDivider label="or sign in with email" />

      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        <Field label="Email" htmlFor="login-email" error={fieldErrors.email}>
          <Input
            id="login-email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            invalid={Boolean(fieldErrors.email)}
            data-autofocus
            required
          />
        </Field>

        <Field
          label="Password"
          htmlFor="login-password"
          error={fieldErrors.password}
        >
          <PasswordInput
            id="login-password"
            name="password"
            autoComplete="current-password"
            placeholder="Your password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            invalid={Boolean(fieldErrors.password)}
            required
          />
        </Field>

        <div className="-mt-1 flex justify-end">
          <a
            href={`/forgot-password${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`}
            className="rounded text-[13px] font-medium text-ink-2 underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
          >
            Forgot password?
          </a>
        </div>

        <Button type="submit" size="lg" fullWidth loading={loading} iconRight={<ArrowRight className="size-4" />}>
          {loading ? 'Signing in…' : 'Sign in'}
        </Button>
      </form>

      <p className="mt-4 flex items-start gap-2 text-[12.5px] leading-relaxed text-ink-3">
        <LockKeyhole className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        Sessions are stored in secure, http-only cookies and re-checked on every page.
      </p>

      <p className="mt-7 text-center text-sm text-ink-2">
        New to TOGETHER?{' '}
        <a href={signupHref} className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:text-accent">
          Create an account
        </a>
      </p>
    </div>
  );
}
