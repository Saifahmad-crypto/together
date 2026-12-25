import type { ThemePreference } from '../types';

/**
 * Resolves the theme to apply before first paint for a signed-in visitor.
 * The profile preference wins across devices; guests fall back to the
 * device-local preference handled by the inline script in BaseLayout.
 */
export async function getUserTheme(locals: App.Locals): Promise<ThemePreference | null> {
  if (!locals.user) return null;
  try {
    const { data } = await locals.supabase
      .from('profiles')
      .select('theme')
      .eq('id', locals.user.id)
      .maybeSingle();
    const theme = (data as { theme?: string } | null)?.theme;
    if (theme === 'light' || theme === 'dark' || theme === 'system') return theme;
  } catch {
    /* fall back to the device preference */
  }
  return null;
}
