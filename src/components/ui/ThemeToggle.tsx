import { useEffect, useState } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  isThemePreference,
  readStoredTheme,
  resolveTheme,
  setThemePreference,
  subscribeToTheme,
} from '@/lib/theme';
import type { ThemePreference } from '@/lib/types';

/**
 * Compact theme switch for navigation bars: flips between light and dark.
 * The device preference is applied instantly; signed-in users get it synced to
 * their profile too (best effort). Full three-way choice lives in Settings.
 */
export function ThemeToggle({ persistProfile = false, className }: { persistProfile?: boolean; className?: string }) {
  const [preference, setPreference] = useState<ThemePreference>('system');
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const stored = readStoredTheme();
    const hinted = document.documentElement.dataset.theme;
    setPreference(stored ?? (isThemePreference(hinted) ? hinted : 'system'));
    return subscribeToTheme(setPreference);
  }, []);

  const resolved = mounted ? resolveTheme(preference) : 'light';
  const isSystem = preference === 'system';

  function toggle() {
    const current = resolveTheme(preference);
    const next: ThemePreference = current === 'dark' ? 'light' : 'dark';
    setThemePreference(next, { persistProfile });
    setPreference(next);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isSystem ? 'Following system theme — click to choose' : resolved === 'dark' ? 'Light theme' : 'Dark theme'}
      className={cn(
        'relative inline-flex size-10 items-center justify-center rounded-full border border-line bg-surface/70 text-ink-2 backdrop-blur transition-[color,background-color,border-color,transform] duration-200 hover:border-line-strong hover:text-ink active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className,
      )}
    >
      <Sun
        className={cn(
          'absolute size-[18px] transition-all duration-300 ease-soft',
          resolved === 'dark' ? 'rotate-90 scale-50 opacity-0' : 'rotate-0 scale-100 opacity-100',
        )}
        aria-hidden
      />
      <Moon
        className={cn(
          'absolute size-[17px] transition-all duration-300 ease-soft',
          resolved === 'dark' ? 'rotate-0 scale-100 opacity-100' : '-rotate-90 scale-50 opacity-0',
        )}
        aria-hidden
      />
      {isSystem && mounted ? (
        <span className="absolute -bottom-0.5 -right-0.5 inline-flex size-4 items-center justify-center rounded-full border border-line bg-surface text-ink-3">
          <Monitor className="size-2.5" aria-hidden />
        </span>
      ) : null}
    </button>
  );
}
