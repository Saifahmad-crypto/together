import type { SupabaseClient, User } from '@supabase/supabase-js';
import type { AvatarColor, Profile, ProfileSummary, ThemePreference } from '../types';

export interface ProfileRow {
  id: string;
  display_name: string;
  avatar_url: string | null;
  avatar_color: AvatarColor;
  theme: ThemePreference;
  created_at: string;
  updated_at: string;
}

export const PROFILE_COLUMNS = 'id, display_name, avatar_url, avatar_color, theme, created_at, updated_at';

export function mapProfileSummary(row: {
  id: string;
  display_name: string;
  avatar_url: string | null;
  avatar_color: AvatarColor;
}): ProfileSummary {
  return {
    id: row.id,
    displayName: row.display_name || 'Member',
    avatarUrl: row.avatar_url,
    avatarColor: row.avatar_color,
  };
}

export function userProviders(user: User): string[] {
  const fromMetadata = (user.app_metadata as { providers?: unknown } | undefined)?.providers;
  if (Array.isArray(fromMetadata) && fromMetadata.length > 0) {
    return fromMetadata.map((provider) => String(provider));
  }
  const fromIdentities = (user.identities ?? []).map((identity) => identity.provider);
  if (fromIdentities.length > 0) return Array.from(new Set(fromIdentities));
  return ['email'];
}

export function isEmailVerified(user: User): boolean {
  const confirmedAt = user.email_confirmed_at ?? (user as { confirmed_at?: string }).confirmed_at;
  return Boolean(confirmedAt);
}

export function buildProfile(row: ProfileRow, user: User): Profile {
  return {
    id: row.id,
    displayName: row.display_name || 'Member',
    avatarUrl: row.avatar_url,
    avatarColor: row.avatar_color,
    theme: row.theme,
    email: user.email ?? '',
    emailVerified: isEmailVerified(user),
    providers: userProviders(user),
    createdAt: user.created_at ?? row.created_at,
    lastSignInAt: user.last_sign_in_at ?? null,
  };
}

/**
 * Returns the caller's profile row, self-healing if the signup trigger did not
 * run (for example, a user created before the migrations were applied).
 */
export async function getOrCreateProfileRow(admin: SupabaseClient, user: User): Promise<ProfileRow> {
  const { data, error } = await admin
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', user.id)
    .maybeSingle();
  if (error) throw new Error(`profile lookup failed: ${error.message}`);
  if (data) return data as ProfileRow;

  const meta = (user.user_metadata ?? {}) as Record<string, unknown>;
  const rawName = [meta.display_name, meta.full_name, meta.name, user.email?.split('@')[0]]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const displayName = (rawName ?? 'Member').trim().slice(0, 60) || 'Member';
  const rawAvatar = typeof meta.avatar_url === 'string' ? meta.avatar_url.trim() : '';
  const avatarUrl = rawAvatar.startsWith('https://') && rawAvatar.length <= 2048 ? rawAvatar : null;

  const { data: created, error: insertError } = await admin
    .from('profiles')
    .insert({ id: user.id, display_name: displayName, avatar_url: avatarUrl })
    .select(PROFILE_COLUMNS)
    .single();
  if (!insertError && created) return created as ProfileRow;

  // Another request may have created it concurrently — read it back.
  const { data: retry, error: retryError } = await admin
    .from('profiles')
    .select(PROFILE_COLUMNS)
    .eq('id', user.id)
    .single();
  if (retryError || !retry) throw new Error(`profile creation failed: ${retryError?.message ?? insertError?.message}`);
  return retry as ProfileRow;
}

export async function getActorName(admin: SupabaseClient, user: User): Promise<string> {
  const row = await getOrCreateProfileRow(admin, user);
  return row.display_name || 'Member';
}

export async function getProfile(admin: SupabaseClient, user: User): Promise<Profile> {
  const row = await getOrCreateProfileRow(admin, user);
  return buildProfile(row, user);
}
