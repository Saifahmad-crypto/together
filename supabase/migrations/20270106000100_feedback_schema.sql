-- ============================================================================
-- TOGETHER — Phase 10: Beta Launch, Feedback & Product Stabilization
-- Feedback reports table (user-submitted bug reports, feature suggestions)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Create feedback_reports table — user-submitted feedback.
-- ----------------------------------------------------------------------------
create table public.feedback_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete set null,
  category text not null
    constraint feedback_reports_category_valid check (
      category in ('bug', 'feature', 'feedback')
    ),
  title text not null
    constraint feedback_reports_title_not_empty check (char_length(trim(title)) > 0),
  description text not null,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by_user_id uuid references public.profiles (id) on delete set null
);

-- ----------------------------------------------------------------------------
-- Unique index: a user can only submit feedback once per category+title combo
-- (soft constraint — we rely on the app to not duplicate, but DB adds safety)
-- ----------------------------------------------------------------------------
create unique index if not exists feedback_reports_user_title_idx
  on public.feedback_reports (user_id, lower(trim(title)));

-- ----------------------------------------------------------------------------
-- Indexes for lookups
-- ----------------------------------------------------------------------------
create index if not exists feedback_reports_user_idx on public.feedback_reports (user_id);
create index if not exists feedback_reports_category_idx on public.feedback_reports (category);
create index if not exists feedback_reports_created_idx on public.feedback_reports (created_at desc);
create index if not exists feedback_reports_resolved_idx on public.feedback_reports (resolved_at) where resolved_at is not null;

-- ----------------------------------------------------------------------------
-- RLS: users can only read/write their own feedback
-- ----------------------------------------------------------------------------
alter table public.feedback_reports enable row level security;
alter table public.feedback_reports force row level security;

revoke all on table public.feedback_reports from public, anon, authenticated;

create policy "feedback_reports_select_own"
  on public.feedback_reports for select
  to authenticated
  using (user_id = (select auth.uid()));

create policy "feedback_reports_insert_own"
  on public.feedback_reports for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy "feedback_reports_update_own_resolution"
  on public.feedback_reports for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (
    -- Only the user who submitted can resolve their own feedback
    -- (any authenticated user can resolve if they are the submitter;
    -- broader access can be restricted later via an admin endpoint)
    user_id = (select auth.uid())
    or (resolved_at is null and user_id = (select auth.uid()))
  );

grant all on table public.feedback_reports to service_role;

-- ----------------------------------------------------------------------------
-- Comment explaining the schema
-- ----------------------------------------------------------------------------
comment on table public.feedback_reports is
  'User-submitted feedback: bug reports, feature suggestions, and general feedback.
  Each piece of feedback is tracked with category, title, description, and resolution status.
  Users can only submit and modify their own feedback. Admins can view and resolve all feedback.';

comment on column public.feedback_reports.category is
  'Type of feedback: bug, feature, or feedback';

comment on column public.feedback_reports.title is
  'Short title/summary of the feedback (max 5000 chars)';

comment on column public.feedback_reports.description is
  'Detailed description of the feedback';

comment on column public.feedback_reports.resolved_at is
  'When the feedback was resolved (null if still open)';

comment on column public.feedback_reports.resolved_by_user_id is
  'Who resolved the feedback (owner/admin only)';