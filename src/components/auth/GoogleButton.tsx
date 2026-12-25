import { useState, type ReactNode } from 'react';
import { createBrowserSupabase } from '@/lib/supabase-browser';
import { callbackUrl, friendlyAuthError, nextFromLocation } from '@/lib/auth-redirect';

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-[18px]">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47a5.57 5.57 0 0 1-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A11.99 11.99 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.27 14.29A7.2 7.2 0 0 1 4.89 12c0-.8.14-1.57.38-2.29V6.62H1.29A11.99 11.99 0 0 0 0 12c0 1.94.46 3.77 1.29 5.38l3.98-3.09Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.69 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75Z"
      />
    </svg>
  );
}

export function GoogleButton({ label = 'Continue with Google' }: { label?: string }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setLoading(true);
    setError(null);
    try {
      const supabase = createBrowserSupabase();
      const next = nextFromLocation(window.location.pathname.startsWith('/signup') ? '/dashboard' : '/dashboard');
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: callbackUrl(next),
          queryParams: { prompt: 'select_account' },
        },
      });
      if (oauthError) {
        setError(friendlyAuthError(oauthError.message, 'We couldn’t start Google sign-in. Please try again.'));
        setLoading(false);
      }
      // On success the browser is redirected to Google.
    } catch (err) {
      setError(friendlyAuthError(err instanceof Error ? err.message : undefined, 'We couldn’t start Google sign-in. Please try again.'));
      setLoading(false);
    }
  }

  return (
    <div>
      <button
        type="button"
        onClick={handleClick}
        disabled={loading}
        className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-full border border-line-strong bg-surface px-5 text-sm font-medium text-ink transition-all duration-200 hover:border-ink-3 hover:bg-surface-2 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-60"
      >
        <GoogleIcon />
        {loading ? 'Opening Google…' : label}
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-[12.5px] leading-snug text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function AuthDivider({ label = 'or' }: { label?: string }) {
  return (
    <div className="my-5 flex items-center gap-3" aria-hidden>
      <span className="h-px flex-1 bg-line" />
      <span className="text-[11.5px] font-medium uppercase tracking-[0.14em] text-ink-3">{label}</span>
      <span className="h-px flex-1 bg-line" />
    </div>
  );
}

export function FormBanner({ tone = 'error', children }: { tone?: 'error' | 'info' | 'success'; children: ReactNode }) {
  const styles =
    tone === 'error'
      ? 'border-danger/25 bg-danger-soft text-danger'
      : tone === 'success'
        ? 'border-good/25 bg-good-soft text-good'
        : 'border-accent/25 bg-accent-soft text-accent-strong dark:text-accent';
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`mb-5 rounded-2xl border px-4 py-3 text-[13px] leading-relaxed ${styles}`}
    >
      {children}
    </div>
  );
}
