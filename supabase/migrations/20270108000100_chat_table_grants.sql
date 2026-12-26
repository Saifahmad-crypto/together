-- ============================================================================
-- TOGETHER — Chat table privileges (corrective)
-- Phase 3 created messages/chat_typing/online_status with RLS policies but
-- never enabled RLS or granted privileges, so every insert/select failed
-- with "permission denied for table messages" (42501).
-- ============================================================================

alter table public.messages enable row level security;
alter table public.chat_typing enable row level security;
alter table public.online_status enable row level security;

grant select on public.messages to authenticated;
grant select on public.chat_typing to authenticated;
grant select on public.online_status to authenticated;

grant all on public.messages to service_role;
grant all on public.chat_typing to service_role;
grant all on public.online_status to service_role;

comment on table public.messages is
  'Persistent chat messages per room. Inserted server-side only (service role); read by authenticated room members.';
