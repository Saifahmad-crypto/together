# Phase 12 — UI/UX Overhaul (audit-first, targeted)

Existing design system ("warm paper & ember", Geist + Instrument Serif, light/dark via
`.dark`, Tailwind v4 `@theme` tokens in `src/styles/global.css`) was kept — it is already
coherent. This phase fixes confirmed defects and adds the missing command palette rather
than re-skinning working screens.

## Changes made
1. **Design tokens** (`global.css`): added `--radius-xs…2xl` and `--shadow-sm…xl`
   theme tokens; reduced `card-surface` radius 1.5rem → 1rem; added `touch-target`
   (44px) and `surface-raised` utilities; `overflow-x: hidden`, media `max-width:100%`,
   `:target` scroll margin. Existing `prefers-reduced-motion` block retained.
2. **Navigation / command palette**: new `src/components/ui/CommandPalette.tsx`
   (Ctrl/Cmd+K, ↑/↓, Enter, Esc, filter, autofocus; ignored while typing in inputs).
   Wired into `AppShell` with a sidebar "Jump to…" button showing the shortcut.
   Actions are real: Dashboard, My rooms, Join, Settings, Create room.
3. **Crash fix**: `AppShell` sidebar referenced undefined `unreadCount`/`setNavOpen`
   (would throw at runtime). Removed the dead, unwired `NotificationBell` usage.
4. **Member row fix** (`MemberRow.tsx`): class strings contained literal
   `{isYou ? …}` text and a `bg-avatar-color` class that does not exist; rewritten
   with real `cn()` classes, proper role pill, `guest` role, labelled controls.
5. **Landing hero**: excessive 32px/24px radii reduced to `rounded-2xl`/`rounded-xl`.

## Status of the 20 requested areas (audited, not assumed)
Existing & verified in code: landing (Hero/HowItWorks/Features/Security/Footer),
AppShell navigation w/ active state + skip link, dashboard, create-room dialog,
join view, room header/invites/QR in `RoomDetailView`, file manager + preview dialog
(`SharedFilesSection`, `FilePreviewDialog`, `FileTypeIcon`), chat section, members
view, invitation dialogs, activity feed/timeline, settings view, toasts/skeletons.
Improved this phase: #1 tokens, #3 navigation, #18 palette, #19/#20 motion/overflow/
focus basics, plus #13 member row and #2 hero radii.
Not completed / pre-existing gaps: global search UI (no component found), notification
center is not wired to a working bell (API route shape is also incompatible —
single-route file uses unsupported `GET_unread_count` exports), bulk file operations
and duplicate detection are partial/absent, guest creation/joining UI is not wired
(Phase 11 shipped schema only). `npx astro check` reports 145 pre-existing errors
in earlier phase files (members/customize inapplicable error codes, missing helpers) —
build (`astro build`) passes; these were not introduced by Phase 12.

## Tests
- `npx astro build` — passes.
- `node scripts/db-tests/run.mjs` — ALL RLS & INTEGRITY TESTS PASSED.
- `npx astro check` — fails with 145 errors (pre-existing, see above).
- No screenshots captured (no browser tooling run this session); no hosted-Supabase
  verification performed. Not deployed.
