import type { APIRoute } from 'astro';
import { apiHandler, jsonResponse, readJsonBody } from '@/lib/server/http';
import { requireUser } from '@/lib/server/auth';
import { createAdminClient } from '@/lib/server/supabase';
import { ApiError } from '@/lib/server/http';

export const prerender = false;

/** GET /api/user/preferences — get notification preferences for the authenticated user. */
export const GET: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const admin = createAdminClient();

  // Read the preferences from the profiles table
  const { data, error } = await admin
    .from('profiles')
    .select('notification_preferences')
    .eq('id', user.id)
    .single();

  if (error) {
    console.warn('[preferences] failed to read from profiles:', error.message);
    // Return defaults
    return jsonResponse({
      preferences: {
        room_invite: true,
        new_message: true,
        member_activity: true,
        file_activity: true,
      },
    });
  }

  const prefs = data?.notification_preferences
    ? (typeof data.notification_preferences === 'object'
        ? data.notification_preferences
        : JSON.parse(data.notification_preferences))
    : {
        room_invite: true,
        new_message: true,
        member_activity: true,
        file_activity: true,
      };

  return jsonResponse({ preferences: prefs });
});

/** POST /api/user/preferences — save notification preferences for the authenticated user. */
export const POST: APIRoute = apiHandler(async (context) => {
  const user = await requireUser(context);
  const { preferences } = await readJsonBody(context.request);

  if (!preferences || typeof preferences !== 'object') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Preferences are required.');
  }

  const admin = createAdminClient();

  // Validate preferences keys
  const validKeys = ['room_invite', 'new_message', 'member_activity', 'file_activity'];
  const validPrefs: Record<string, boolean> = {};
  for (const key of Object.keys(preferences)) {
    if (validKeys.includes(key)) {
      validPrefs[key] = preferences[key] === true;
    }
  }

  // Upsert the preferences into the profiles table
  const { error } = await admin
    .from('profiles')
    .upsert({
      id: user.id,
      notification_preferences: validPrefs,
    })
    .select()
    .single();

  if (error) {
    throw new ApiError(500, 'STORAGE_ERROR', 'Failed to save preferences.', { error: error.message });
  }

  return jsonResponse({ preferences: validPrefs });
});

export const ALL: APIRoute = () => methodNotAllowed(['GET', 'POST']);