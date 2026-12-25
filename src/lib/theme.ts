import type { ThemePreference } from './types';

export const THEME_STORAGE_KEY = 'together-theme';
export const THEME_EVENT = 'together:theme-change';

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function readStoredTheme(): ThemePreference | null {
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveTheme(preference: ThemePreference): 'light' | 'dark' {
  if (preference === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return preference;
}

/** Applies a preference to <html> (class + color-scheme + data attribute). */
export function applyTheme(preference: ThemePreference): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const resolved = resolveTheme(preference);
  root.classList.toggle('dark', resolved === 'dark');
  root.style.colorScheme = resolved;
  root.dataset.theme = preference;
}

/**
 * Persists the preference on this device, applies it immediately, and — for
 * signed-in visitors — syncs it to the profile in the background. The local
 * value is the source of truth so the UI never waits on the network.
 */
export function setThemePreference(preference: ThemePreference, options: { persistProfile?: boolean } = {}): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    /* storage may be unavailable (private mode) — theming still works for this page */
  }
  applyTheme(preference);
  window.dispatchEvent(new CustomEvent<ThemePreference>(THEME_EVENT, { detail: preference }));

  if (options.persistProfile) {
    fetch('/api/profile', {
      method: 'PATCH',
      credentials: 'same-origin',
      keepalive: true,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ theme: preference }),
    }).catch(() => {
      /* best-effort sync — the device preference already applied */
    });
  }
}

export function subscribeToTheme(callback: (preference: ThemePreference) => void): () => void {
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<ThemePreference>).detail;
    if (isThemePreference(detail)) callback(detail);
  };
  window.addEventListener(THEME_EVENT, handler);
  return () => window.removeEventListener(THEME_EVENT, handler);
}
