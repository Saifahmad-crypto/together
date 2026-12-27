-- ============================================================================
-- TOGETHER — Corrective: room role constraint + notifications RLS
--
-- Migrations #7 and #14 left two CHECK constraints on room_members.role that
-- must BOTH pass:
--   room_members_role_v5:    (owner, admin, member)   -- from #7
--   room_members_role_valid: (owner, member, guest)   -- replaced by #14
-- Their intersection (owner, member) makes 'admin' (and 'guest') roles
-- uninsertable, contradicting the application (admin promotion endpoints/UI).
--
-- This corrective replaces both with a single four-role constraint. Existing
-- rows (owner/member only) remain valid. It also enables RLS on
-- notifications without granting any client access: every current access
-- path uses the service_role server client (which bypasses RLS), and
-- notifications policies from #6 become enforceable if grants are ever added.
-- ============================================================================

begin;
  alter table public.room_members drop constraint if exists room_members_role_v5;
  alter table public.room_members drop constraint if exists room_members_role_valid;
  alter table public.room_members
    add constraint room_members_role_valid
    check (role in ('owner', 'admin', 'member', 'guest'));

  alter table public.notifications enable row level security;
commit;
