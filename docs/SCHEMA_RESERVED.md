# Reserved schema — favorites, recent files, shares, comments

The following `public` tables were created by migrations #9–#12 (Phases 6–7)
and currently have **no API routes or UI** referencing them (verified by
full-repo search). They are intentionally retained — not dead weight to drop —
for planned features:

| Table | Migration | Planned feature | Current access |
|---|---|---|---|
| `favorites` | `20270104000200` (#9) | Starred files per user | service_role only (RLS on, no client grants) |
| `recent_files` | `20270104000300` (#10) | Recently accessed files | service_role only |
| `file_shares` | `20270105000200` (#12) | Per-file sharing records | service_role only |
| `file_comments` | `20270105000200` (#12) | File discussions | service_role only |

Notes for implementers:
- All four tables have RLS enabled and policies defined, but no table
  privileges are granted to `authenticated` (deliberate deny-by-default,
  consistent with `notifications` after corrective #17). Any future UI must
  go through server APIs using the service-role client with explicit
  membership checks — do not grant direct client access without a fresh
  RLS review.
- `file_versions` columns on `public.files` (#8) are likewise reserved for
  the planned version-history feature; current upload flow always writes
  `version=1, is_current_version=true` defaults.
- Do not drop these tables in migrations without a product decision to
  abandon the features; deleting them would also break the migration chain
  for fresh installs.
