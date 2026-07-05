# A2 Nexus

Operational governance platform for A2 Commercial Cleaning. One Next.js web
app with three route groups — Field App (`/field/*`), Client Portal
(`/portal/*`), Management Console (`/console/*`) — on one Supabase backend
(Postgres + RLS + Auth + Storage).

The Field App was originally built as a native Expo app (`apps/mobile`) with
an offline-first SQLite outbox. The client decided everything should be a
browser-based web app instead, so it's been rebuilt as `apps/web`'s
`/field/*` route group — no offline queue; a dropped connection mid-action
can lose that action, an accepted trade-off. `apps/mobile` stays in the repo
as reference until `/field/*` is fully verified, then gets retired.

## Repo layout

```
a2-nexus/
├── apps/
│   ├── web/             # ✅ Next.js — /field/* (built), /portal/* + /console/* (stubs)
│   └── mobile/          # Expo — retired Field App prototype, kept as reference only
├── packages/
│   └── shared/          # ✅ types + scoring + sync contracts
├── supabase/
│   ├── migrations/
│   │   ├── 001_initial_schema.sql        # ✅ schema, RLS, audit engine, seed
│   │   ├── 003_shift_events.sql          # ✅ shifts/shift_events + RLS
│   │   ├── 004_shift_event_media.sql     # ✅ photo evidence table + evidence bucket/RLS
│   │   └── 005_corrective_action_transitions.sql  # ✅ CA state machine + guard trigger
│   └── functions/
│       ├── sync-events/                  # ✅ POST /sync/events
│       ├── media-upload-url/             # ✅ POST /media-upload-url
│       └── media-confirm/                # ✅ POST /media-confirm
└── docs/
    └── SYNC_PROTOCOL.md             # ✅ event model + sync worker design (written for the offline mobile case; the event model itself is transport-agnostic and still what apps/web/field uses)
```

## Getting started

1. **Supabase project** — `ap-southeast-2` (Sydney) would be preferred for
   Australian data residency, but Supabase doesn't offer region migration
   after creation; the live project for this repo is `ap-southeast-1`
   (Singapore) — revisit only if data residency becomes a hard compliance
   requirement (would mean a new project + redoing the steps below).
   Enable MFA in Auth settings for staff accounts.
2. **Apply the migrations and deploy the functions**
   ```bash
   supabase init
   supabase link --project-ref <ref>
   supabase db push        # applies all of supabase/migrations/*.sql, including
                            # the 'evidence' storage bucket + its RLS (004)
   supabase functions deploy sync-events media-upload-url media-confirm
   ```
   `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and
   `SUPABASE_DB_URL` are all auto-injected by the platform into every Edge
   Function already (confirmed via `supabase secrets list` — names starting
   with `SUPABASE_` are reserved, the CLI refuses to let you set them
   yourself). No manual secrets step needed.
3. **Create the first super_admin** — sign up a user via the dashboard, then:
   ```sql
   insert into profiles (user_id, role, full_name)
   values ('<auth-user-uuid>', 'super_admin', 'Your Name');
   ```
   Create test cleaner accounts the same way (`role = 'cleaner'`), plus a
   `sites` row and a `site_assignments` row for each — there's no self-serve
   signup or invite UI yet.
4. **Verify the seed** — `select count(*), sum(points) from audit_questions;`
   must return `33, 100`.
5. **`apps/web` env vars** — copy `apps/web/.env.local.example` to
   `apps/web/.env.local` and fill in the project URL + anon key from
   Settings → API. Run with `pnpm --filter @a2nexus/web dev`, or
   `pnpm --filter @a2nexus/web dev:lan` (plus `NEXT_DEV_LAN_ORIGIN` set to
   your machine's LAN IP) to reach it from another device on the network.
6. **`documents` storage bucket** — still needs manual creation (private,
   never public) for Phase 4's documents/expiry work; `evidence` (Field App
   photo uploads) is created by migration 004 above.

## Invariants the code must never break

- Audits reference `audit_template_versions`, never live templates. A
  submitted audit's score is reproducible forever from its version.
- `activate_template_version()` is the only path to activating a version; it
  enforces Σ points = 100.
- `finalize_audit()` is the only path to submitting an audit; it creates one
  corrective action per failed question atomically.
- Internal notes live in `corrective_action_notes(internal=true)` — a table
  clients have no RLS path to. Client-facing serialisation additionally goes
  through `toClientSafeAction()` in `@a2nexus/shared`. Two layers, always.
- Nothing is hard-deleted. `activity_log` is append-only (trigger-enforced).
- Retrying any sync request is safe (idempotency via client-generated UUIDs).

## Build order

| Phase | Weeks | Deliverable |
|-------|-------|-------------|
| 0 ✅  | 1–2   | Schema + RLS + shared package + **sync spike** (checklist in docs/SYNC_PROTOCOL.md) |
| 1 ✅  | 3–6   | Field App happy path: sites → shift → checklist → camera → clock out → sync, rebuilt as `apps/web`'s `/field/*` (originally prototyped as a native Expo app in `apps/mobile`, now reference-only). Deployed to a real Supabase project and proven end-to-end in a real browser — login, real RLS-scoped site list, clock in/out, checklist, notes, and photo evidence actually landing in the private `evidence` bucket. See CLAUDE.md's Current State for the double-encoding bug this live test caught (and fixed) that local-only testing had missed. |
| 2 ✅  | 7–9   | Console: conduct audit against seeded template, finalize, corrective actions board. Includes a new `@a2nexus/shared` CA (corrective action) transition state machine and its SQL mirror (`transition_corrective_action()`, migration 005), guard-trigger-enforced so it's the *only* way to change a corrective action's status — verified live against the deployed project, not just locally. Evidence fields are still plain-text URLs (not signed uploads) and `toClientSafeAction()` is still unwritten — both deferred to Phase 3, see CLAUDE.md's Current State. |
| 3     | 10–12 | Client Portal dashboard (read-only), PDF report. **Pilot two real sites.** |
| 4     | post-pilot | Incidents/WHS UI (tables exist), documents + expiry cron, Xero, inventory. |

## RLS testing (don't skip)

Add a pgTAP or Vitest suite that, for each role, asserts what a session
**cannot** see: a client_user selecting another org's sites gets zero rows,
internal notes return zero rows, a cleaner can't read unassigned sites.
Tenant isolation is the product's core promise — test it like one.
