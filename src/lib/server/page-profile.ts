import type { User } from '@supabase/supabase-js';
import type { Profile } from '../types';
import { createAdminClient } from './supabase';
import { getProfile, isEmailVerified, userProviders } from './profiles';

/** Fallback profile built from the auth user when the DB is briefly unreachable. */
function fallbackProfile(user: User): Profile {
  return {
    id: user.id,
    displayName: ((user.user_metadata as { display_name?: string } | undefined)?.display_name ?? user.email?.split('@')[0] ?? 'Member').slice(0, 60),
    avatarUrl: null,
    avatarColor: 'ember',
    theme: 'system',
    email: user.email ?? '',
    emailVerified: isEmailVerified(user),
    providers: userProviders(user),
    createdAt: user.created_at ?? new Date().toISOString(),
    lastSignInAt: user.last_sign_in_at ?? null,
  };
}

/**
 * Loads the signed-in visitor's profile for server-rendered page chrome (shell
 * name, avatar, theme). Falls back to auth-user data so a transient database
 * hiccup never takes down the whole page.
 */
export async function loadPageProfile(locals: App.Locals): Promise<Profile> {
  const user = locals.user;
  if (!user) throw new Error('loadPageProfile called without an authenticated user');
  try {
    return await getProfile(createAdminClient(), user);
  } catch (error) {
    console.error('[page-profile] falling back to auth user:', error instanceof Error ? error.message : error);
    return fallbackProfile(user);
  }
}
