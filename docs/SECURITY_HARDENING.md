# Security Hardening — Dashboard Steps, Apply Order & Rollback

Companion to migration `20270112000100_security_hardening_guest_realtime_quota.sql`
(#19) and the hardening change set (H1 guest expiry, H2/M1 realtime+presence,
M3 guest quota, L1 headers, L2 previews, L5 atomic counter, L6 cron lock,
M2 files E2E harness).

**Nothing in this document has been executed against production.** Every step
below requires explicit human approval first.

## Required dashboard-only steps (manual, in order)

### 1. Enable Realtime Authorization — BEFORE deploying the app build
Supabase dashboard → Project `stegofzalskvadfhxrwf` → **Settings → API**
(or Realtime settings) → enable **Realtime Authorization**.

Why first: migration #19 installs `realtime.messages` RLS policies and the
app build subscribes to **private** channels (`room:<id>`,
`room:<id>:typing`, `notifications:<userId>`). Private channels are
authorized by those policies only when Realtime Authorization is on;
with it off, private-channel subscriptions are rejected and realtime
typing/notifications stop (chat still works: messages load via the JSON
API; typing indicators simply go quiet).

After enabling, smoke-test: two members in a room both see the other's
typing indicator; a non-member session cannot subscribe.

### 2. Auth password policy (recommended)
Supabase dashboard → **Authentication → Sign In / Providers → Email**
(or Auth settings): set minimum password length ≥ 8 (app-side validation
already requires 8: `src/lib/server/validation.ts`, `SignupForm.tsx`) and
enable leaked-password protection if on your plan. App-side checks remain
as the first layer; this closes the direct-API sign-up bypass.

### 3. Verify first cron execution
Cloudflare dashboard → Workers `together` → **Logs**, around
**03:00 UTC / 08:30 IST**, filter `[maintenance]`. Success = a
`scheduled run (cron=0 3 * * *) completed` line with the summary counts
(including `expiredGuestIdentities`). The trigger itself is declared in
`cloudflare.config.ts` (`triggers: [{ type: 'scheduled', schedule: '0 3 * * *' }]`)
and registered on deploy; `src/worker.ts` runs the pass in-process.

## Production apply order (when approved)

1. Take/verify a fresh Supabase backup.
2. Apply migration #19 to production (via the audited single-migration
   runner pattern used for #18 — never rerun #1–#18).
3. Enable Realtime Authorization (step 1 above).
4. Run the DB suite expectations against prod schema invariants
   (RLS enabled everywhere, policies present) — read-only checks only.
5. Deploy the Worker: `powershell -ExecutionPolicy Bypass -File scripts\deploy-cloudflare.ps1`
   (type `DEPLOY` only at the final gate).
6. Smoke test: sign-in, guest entry, room create/join, chat + typing,
   file upload/download, notifications; then watch the next 08:30 IST
   cron log line.

## Rollback

- **App build:** redeploy the previous Worker version (Cloudflare
  dashboard → Deployments → rollback) or redeploy commit `cefe9c0`.
  The previous build tolerates the #19 schema (additive column/table;
  `identity_revoked_at`/`maintenance_locks` unused by old code).
- **Migration #19:** re-apply the previous definitions of
  `is_room_member` (both arities), `is_room_owner`, and `reserve_upload`
  from migrations #2/#3/#4/#6; drop the `realtime.messages` policies
  (`together_room_topic_select/insert`,
  `together_notifications_topic_select`); drop
  `increment_file_download_count`, `guest_access_valid_for(uuid)`,
  `public.maintenance_locks`, and
  `guest_sessions.identity_revoked_at`. No data written by #19 needs
  unwinding (guest identities banned/deleted by cleanup stay revoked —
  that is the intended, safe direction).
- **Realtime Authorization:** can be toggled back off in the dashboard;
  do this only together with rolling back the private-channel app build,
  otherwise subscriptions fail.
