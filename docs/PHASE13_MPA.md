# Phase 13 — MPA architecture

## Audit summary
Astro SSR (`output: 'server'`, Vercel adapter) with file-based routing already existed:
`/`, `/dashboard`, `/rooms`, `/rooms/[id]`, `/join`, `/settings`, auth pages, `404.astro`,
plus `src/middleware.ts` (session validation via Supabase `auth.getUser()`, protected-prefix
redirects to `/login?next=…`, security headers) and `AppLayout`/`BaseLayout`.
React islands were already page-scoped (`client:load`); the gap was missing section URLs
and several components that had never been in the build graph (broken imports).

## Routes added
- `/rooms/create` — page hosting the existing `CreateRoomDialog` island (same POST /api/rooms flow).
- `/rooms/join` — 302 redirect to the canonical existing `/join` (query preserved); no duplicate form.
- `/rooms/[id]/files`, `/chat`, `/members`, `/settings` — real pages reusing
  `SharedFilesSection`, `ChatSection`, `MembersView`, and the existing room-detail API +
  exported `EditRoomDialog`. Shared sub-navigation (`RoomSectionPages.tsx`) links
  Overview/Files/Chat/Members/Settings with `aria-current`.
- `/notifications` — page hosting the existing `NotificationCenter`; added to middleware
  protected prefixes and AppShell nav (+command palette entry).
- `/profile` — 302 redirect to existing `/settings` (profile editing lives there).

## Server-side authorization
New `src/lib/server/room-page.ts`: `loadRoomPageAccess()` checks `room_members` for the
middleware-verified user and returns null (→ page responds 404, no existence leak) when
the user is not a member. Sub-pages also set `Astro.response.status = 404` in that case.
Middleware protects `/rooms/*`, `/notifications`, `/profile`; unauthenticated users are
redirected to `/login?next=…` server-side. Note: guest sessions (Phase 11) are schema-only;
guests are not yet wired into middleware, so guest direct-URL access still lands on login —
listed as a remaining gap, not claimed as working.

## Fixes required to put existing components on pages
- `src/lib/api/chat.ts`: rewritten browser-safe. It previously used `require()` +
  service-role key in client code and the invalid `typeof import` syntax. Now uses
  `POST/GET /api/chat` (credentials same-origin) and `@supabase/ssr` browser client
  (anon key) for Realtime `postgres_changes` + typing broadcasts.
- `src/pages/api/chat/index.ts` GET: `roomId` was undefined — now read from query and
  membership-checked (403) like POST.
- Chat API client envelope handled (`{data}` from `jsonResponse`).
- Broken imports in previously-unbuilt components: `ChatSection` (`Input` from Button,
  missing `@/lib/hooks`), `MembersView` (`Toast`, missing `Toggle`), `NotificationCenter`
  (`BellAlert` not in installed lucide → `Bell`).
- Notifications API: removed non-route named exports (`GET_unread_count` etc. never
  worked in Astro); GET now also returns `unreadCount`; mark-read now updates by
  `recipient_id = user.id` instead of an RPC relying on `auth.uid()` under service role;
  added real routes `POST /api/notifications/[id]/read` and `/read-all` that
  `NotificationCenter` already called.

## SEO/metadata
`BaseLayout` now emits a canonical link on public (indexable) pages only; private pages
keep `noindex, nofollow` via `AppLayout`/`404`. Room sub-page titles include the room
name only inside authenticated, noindexed pages.

## Hydration
New section pages use `client:visible` for their single island; `/rooms/create` uses
`client:load` (dialog opens immediately). Page chrome (AppShell) remains `client:load`
as before — unchanged.

## Tests
- `npx astro build` — passes (22s).
- `node scripts/db-tests/run.mjs` — ALL RLS & INTEGRITY TESTS PASSED.
- Not run: browser E2E (direct URL/refresh/back-forward, realtime delivery, guest
  sessions) — requires a running dev server + seeded accounts; `astro check` still
  reports pre-existing errors from earlier phases (not introduced here).
- Not deployed.
