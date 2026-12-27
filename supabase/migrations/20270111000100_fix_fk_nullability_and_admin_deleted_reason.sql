-- ============================================================================
-- TOGETHER — Corrective: FK nullability + admin_deleted audit reason
--
-- 1. messages.sender_id and feedback_reports.user_id are NOT NULL while
--    their FKs declare ON DELETE SET NULL — deleting a profile that has
--    messages/feedback would fail instead of nulling. Drop NOT NULL so the
--    declared SET NULL behaviour can take effect. Application code already
--    tolerates null senders (profile fallbacks in chat mapping).
-- 2. Add 'admin_deleted' to both deletion-reason CHECK constraints so the
--    application can distinguish admin deletions in the audit trail.
--    Supersets only: every existing value remains valid.
-- ============================================================================

begin;
  alter table public.messages alter column sender_id drop not null;
  alter table public.feedback_reports alter column user_id drop not null;

  alter table public.files drop constraint if exists files_deletion_reason_valid;
  alter table public.files
    add constraint files_deletion_reason_valid check (
      deletion_reason is null or deletion_reason in (
        'user_deleted', 'owner_deleted', 'admin_deleted', 'room_deleted', 'account_deleted',
        'expired', 'upload_aborted', 'upload_expired', 'row_deleted'
      )
    );

  alter table public.file_deletion_jobs drop constraint if exists file_deletion_jobs_reason_valid;
  alter table public.file_deletion_jobs
    add constraint file_deletion_jobs_reason_valid check (
      reason in (
        'user_deleted', 'owner_deleted', 'admin_deleted', 'room_deleted', 'account_deleted',
        'expired', 'upload_aborted', 'upload_expired', 'row_deleted'
      )
    );
commit;
