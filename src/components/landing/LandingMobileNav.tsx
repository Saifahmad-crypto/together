import { useEffect, useState } from 'react';
import { ArrowUpRight, LogIn, Menu, X } from 'lucide-react';
import { Logo } from '@/components/ui/Logo';
import { ThemeToggle } from '@/components/ui/ThemeToggle';

const LINKS = [
  { href: '#how-it-works', label: 'How it works' },
  { href: '#features', label: 'Features' },
  { href: '#security', label: 'Security' },
];

export function LandingMobileNav({ isAuthed }: { isAuthed: boolean }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label="Open menu"
        aria-expanded={open}
        className="inline-flex size-10 items-center justify-center rounded-full border border-line bg-surface/70 text-ink backdrop-blur transition-colors hover:bg-surface-2 md:hidden"
      >
        <Menu className="size-[18px]" aria-hidden />
      </button>

      {open ? (
        <div className="fixed inset-0 z-[80] md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 animate-fade bg-black/50 backdrop-blur-sm" onClick={() => setOpen(false)} aria-hidden />
          <div className="absolute inset-x-3 top-3 animate-scale-in overflow-hidden rounded-[28px] border border-line bg-surface p-5 shadow-2xl">
            <div className="flex items-center justify-between">
              <Logo onClick={() => setOpen(false)} />
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close menu"
                className="inline-flex size-10 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-surface-2 hover:text-ink"
              >
                <X className="size-5" aria-hidden />
              </button>
            </div>

            <nav className="mt-7 flex flex-col">
              {LINKS.map((link) => (
                <a
                  key={link.href}
                  href={link.href}
                  onClick={() => setOpen(false)}
                  className="flex items-center justify-between border-b border-line py-4 text-[17px] font-medium text-ink transition-colors hover:text-accent"
                >
                  {link.label}
                  <ArrowUpRight className="size-4 text-ink-3" aria-hidden />
                </a>
              ))}
            </nav>

            <div className="mt-6 flex flex-col gap-2.5">
              {isAuthed ? (
                <a
                  href="/dashboard"
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-accent px-5 text-[15px] font-medium text-accent-ink"
                >
                  Open dashboard
                  <ArrowUpRight className="size-4" aria-hidden />
                </a>
              ) : (
                <>
                  <a
                    href="/rooms/create"
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-full bg-accent px-5 text-[15px] font-medium text-accent-ink"
                  >
                    Create a room
                    <ArrowUpRight className="size-4" aria-hidden />
                  </a>
                  <a
                    href="/signup"
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-line-strong px-5 text-[15px] font-medium text-ink"
                  >
                    Create account
                  </a>
                  <a
                    href="/login"
                    className="inline-flex h-12 items-center justify-center gap-2 rounded-full border border-line-strong px-5 text-[15px] font-medium text-ink"
                  >
                    <LogIn className="size-4" aria-hidden />
                    Sign in
                  </a>
                </>
              )}
            </div>

            <div className="mt-5 flex items-center justify-between rounded-2xl bg-surface-2 px-4 py-3">
              <span className="text-[13px] text-ink-2">Appearance</span>
              <ThemeToggle className="border-line-strong bg-surface" />
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
