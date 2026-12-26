-- ============================================================================
-- TOGETHER — Notification preferences column on profiles
-- The preferences API and settings UI read/write this jsonb column; it was
-- referenced in code but never created by any migration.
-- ============================================================================

alter table public.profiles
  add column if not exists notification_preferences jsonb not null
    default '{"room_invite": true, "new_message": true, "member_activity": true, "file_activity": true}'::jsonb;

comment on column public.profiles.notification_preferences is
  'Per-user notification preferences: room_invite, new_message, member_activity, file_activity (booleans).';
