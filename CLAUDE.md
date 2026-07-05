# CLAUDE.md — A2 Nexus

Operational governance platform for A2 Commercial Cleaning. One Next.js web
app on one Supabase backend. Read `README.md` for setup and phase plan,
`docs/SYNC_PROTOCOL.md` for the event model (written for the original
offline-first mobile design; the event model itself is still authoritative,
the offline/queue parts are not — see below).

## Architecture

- `supabase/migrations/` — Postgres schema. RLS is the tenant-isolation layer;
  security lives in the database, not in app code.
- `packages/shared/` — `@a2nexus/shared`. THE single source of truth for audit
  scoring (`computeAuditScore`), weight redistribution (`redistributeWeights`),
  CA transitions, and sync contracts. Never reimplement this logic in an app.
- `apps/web/` — one Next.js app, three route groups: `/field/*` (cleaners),
  `/portal/*` (client users, read-only), `/console/*` (A2 staff). Real
  Supabase Auth gates each group by `profiles.role`.
- `apps/mobile/` — retired Expo prototype of the Field App (offline-first,
  SQLite outbox). Client decided everything should be a plain web app
  instead; `/field/*` in `apps/web` is the rebuild. Kept in the repo as
  reference only, not deployed or maintained — do not add features here.
- The Field App has **no offline queue**: a dropped connection mid-action can
  lose that action. This was an explicit, accepted trade-off for going
  browser-only — don't try to "fix" it by re-adding a client-side queue
  without checking with whoever made that call.

## Invariants — never break these

1. Audits reference `audit_template_versions`, never live templates. A
   submitted audit's score must be reproducible forever.
2. `finalize_audit()` (SQL) is the only path to submitting an audit. It creates
   one corrective action per failed question, atomically. Don't bypass it with
   direct updates to `audits`.
3. `activate_template_version()` is the only path to activation; it enforces
   Σ question points = exactly 100.
4. Client isolation is two layers: RLS policies AND `toClientSafeAction()`-style
   serializers in shared. Adding a client-facing query means checking both.
   Internal notes (`corrective_action_notes.internal = true`) must never have
   an RLS path to client_user sessions.
5. Nothing is hard-deleted — use `deleted_at`. `activity_log` is append-only
   (trigger-enforced); never write migration code that updates or deletes it.
6. Every device-originated write carries a client-generated UUID; retries must
   be idempotent. See SYNC_PROTOCOL.md before changing sync endpoints.
7. Evidence files are served only via signed, time-limited URLs. No public
   buckets, ever.

## Conventions

- TypeScript strict mode everywhere. DB row shapes stay snake_case; don't
  camelCase them at the boundary.
- New tables: add soft delete, add to the `log_activity()` trigger list if
  they hold auditable state, and write RLS policies in the same migration —
  a table without policies is invisible, which is the correct default.
- Migrations are forward-only and numbered (`00N_description.sql`). Never edit
  an applied migration; write a new one.
- Shared logic changes require updating BOTH the TS function and its SQL
  mirror (e.g. `computeAuditScore` ↔ `finalize_audit`) plus tests proving they
  agree.
- Field App UI: large touch targets (min 44px), minimal typing, works
  one-handed. No offline guarantee (see Architecture) — design for a flaky
  connection (clear errors, safe retries), not for zero connectivity.

## Testing priorities

1. RLS negative tests: for each role, assert what a session CANNOT see
   (other orgs' sites, internal notes, unassigned sites, draft audits).
2. Scoring parity: TS `computeAuditScore` vs SQL `finalize_audit` on the same
   fixtures, including NA-heavy and all-fail cases.
3. Sync idempotency: replaying a batch produces no duplicate rows.
4. `redistributeWeights` always sums to exactly 100 (rounding edge cases).

## Current state (update as phases complete)

- [x] Phase 0: migration 001, shared package, sync protocol doc
  - [x] `supabase/migrations/001_initial_schema.sql`: organizations,
        profiles/roles, sites, site_assignments, the full audit engine
        (templates → versions → areas → questions → audits → responses),
        corrective_actions/notes, append-only activity_log, RLS for all 5
        roles, `finalize_audit()`/`activate_template_version()`.
  - [x] `002_seed_default_audit_template.sql`: seeds the 33-question/
        100-point template (question wording/per-question weights are
        placeholder content pending real copy from A2 — the 6-area
        structure and point totals match the product brief exactly).
  - [x] `computeAuditScore`/`redistributeWeights` in `@a2nexus/shared`,
        with vitest fixtures (NA-heavy, all-fail, all-NA, rounding edge
        cases).
  - [x] `supabase/test/` — local Postgres verification harness (not part
        of the deploy path): RLS negative tests per role, Σ=100
        enforcement, finalize_audit atomicity/idempotency/authorization,
        activity_log immutability, and exact TS/SQL scoring parity. Run
        via `pnpm run db:verify` against a local Postgres (see that
        directory's comments for setup — requires `postgresql@16` and a
        running instance; not wired into CI yet).
  - [x] Shift/event ingestion tables intentionally live in
        `003_shift_events.sql` (Phase 1's `/sync/events` work), not 001 —
        Phase 0 is the audit engine only.
- [x] Phase 1: Field App happy path, rebuilt web-native on `apps/web`'s
      `/field/*` (originally prototyped in `apps/mobile` as an offline-first
      Expo app — see that section below for what's now retired).
  - [x] Monorepo tooling (pnpm workspaces, buildable `@a2nexus/shared`)
  - [x] `apps/web` scaffold: Next.js App Router, TypeScript strict,
        `@supabase/ssr` auth (`middleware.ts` refreshes the session cookie;
        `lib/supabase/{client,server}.ts` for Client/Server Components).
        Login at `/login` (email/password); `lib/auth.ts`'s
        `getCurrentProfile()` gates each route group's `layout.tsx` by
        `profiles.role`. No self-serve signup — cleaner/staff accounts are
        provisioned manually (README.md's setup steps).
  - [x] Happy-path UI (`app/field/`): site list (real `sites` query, RLS
        scopes it to assigned sites — `checklistData.ts`'s `CHECKLIST_TASKS`
        stays a hardcoded constant, no per-site checklist data model exists
        server-side yet) → clock in → checklist toggle → note → clock out.
        State is derived by folding `shift_events` (`state/shiftState.ts`,
        ported from the mobile app's `loadActiveShift`), same as the SQL
        side — no separate mutable "current shift" record on either end.
        Every action is a direct HTTP call, no local queue: `lib/sync/
        eventClient.ts` POSTs to the real `sync-events` function with a
        few bounded retries, then surfaces an error — this is the "no
        offline queue" trade-off in Architecture, not a bug.
  - [x] Photo evidence, now fully wired end-to-end (mobile never got this
        far — see Retired below): `<input type="file" capture="environment">`
        → `lib/sync/mediaClient.ts` gets a signed upload slot
        (`media-upload-url` function) → uploads via
        `supabase.storage.uploadToSignedUrl` → confirms
        (`media-confirm` function) → only then writes the `photo_captured`
        event. This ordering deliberately differs from
        SYNC_PROTOCOL.md's "events before media" (that rule exists for an
        offline queue that no longer exists here) — see
        `supabase/migrations/004_shift_event_media.sql`'s header comment
        for the full reasoning.
  - [x] `supabase/migrations/003_shift_events.sql`: `shifts`/`shift_events`
        tables; RLS (not application code) enforces shift
        ownership/site-assignment, which is what makes
        `unknown_shift`/`shift_not_owned` rejections fall out correctly.
  - [x] `supabase/migrations/004_shift_event_media.sql`: `shift_event_media`
        table (durable server-side upload-lifecycle tracking — the
        permanent counterpart to what used to be the mobile app's local
        `outbox_media`) plus the private `evidence` storage bucket and its
        object-level RLS, keyed off the `<shift_id>/...` path prefix. The
        storage half is wrapped in a runtime `information_schema` check so
        `supabase/test`'s bare-Postgres harness (no `storage` schema
        locally) can still apply this migration — that half is only
        provable against a real Supabase project.
  - [x] `supabase/functions/sync-events/core.ts`: runtime-agnostic
        implementation of the `/sync/events` contract (payload validation,
        idempotent insert, RLS-rejection mapping); imports its wire
        types from `@a2nexus/shared` by relative path instead of
        redeclaring them. Verified via `supabase/test/verify_sync_events.cjs`
        (13 checks: happy path, idempotent replay, malformed payload,
        unknown shift, wrong-site clock_in, cross-cleaner ownership, and
        payload-shape assertions — see the bug note just below for why
        those last two exist).
  - [x] `supabase/functions/media-upload-url/` and `media-confirm/`: same
        runtime-agnostic `core.ts` + thin Deno `index.ts` shape as
        sync-events. Verified via `supabase/test/verify_media.cjs` (12
        checks: happy path, idempotent replay, double-confirm no-op,
        unknown shift, malformed content_type, and RLS negative tests for
        both the upload-slot and confirm paths).
  - [x] CORS added to all three functions' `index.ts` (`_shared/cors.ts`) —
        `sync-events` never needed it for the mobile app (not a browser
        caller); a browser does.
  - [x] **Real Supabase project deployed and smoke-tested end-to-end**
        (`ap-southeast-1`, not `ap-southeast-2` — Supabase doesn't support
        region migration post-creation; revisit only if AU data residency
        becomes a hard requirement). All 4 migrations pushed, all 3
        functions deployed. `SUPABASE_URL`/`SUPABASE_ANON_KEY`/
        `SUPABASE_SERVICE_ROLE_KEY`/`SUPABASE_DB_URL` are auto-injected by
        the platform into every function — no manual `secrets set` needed
        (confirmed via `supabase secrets list`; the CLI refuses to let you
        set anything with a `SUPABASE_` prefix yourself).
        Proven live, with a real cleaner account, real JWT, real browser:
        login → site list (real RLS-scoped query) → clock in → checklist
        toggle → note → **photo actually uploaded to the private `evidence`
        bucket** (confirmed via direct `storage.objects` query — not just
        "the function returned 200") → clock out (`clock_out_at`/
        `clock_out_manual` both correctly recorded). All three
        `index.ts` Deno entrypoints have now had their first real
        execution — no longer "reviewed but unexecuted".
  - [x] **Bug found and fixed via this live test, not local testing**:
        `sync-events/core.ts` was calling `JSON.stringify(event.payload)`
        before inserting into the `jsonb` `payload` column. Locally (`pg`
        driver) this happened to be harmless, but the deployed Deno
        function (`postgres` npm driver) auto-serializes objects bound to
        jsonb columns itself — pre-stringifying caused *double* encoding,
        silently storing `payload` as a jsonb *string* scalar instead of an
        object (`jsonb_typeof` = `'string'`, not `'object'`). Every
        client-side fold of `shift_events` (`payload.task_id`,
        `payload.text`, etc.) silently no-opped as a result: checkboxes
        never showed checked, notes rendered as an empty bullet, photo
        counts never appeared — no error thrown anywhere, because
        `payload.text` on a string is just `undefined`, not a crash. The
        existing local harness never caught this because it only asserted
        row *counts*, never payload *shape* — now fixed by removing the
        manual stringify (pass the object straight through; the driver
        serializes it correctly on its own) and adding an explicit
        `typeof payload === "object"` + field-readback assertion to
        `verify_sync_events.cjs`. **Lesson for future functions touching a
        jsonb column: never pre-stringify a value the driver will also
        serialize — verify shape, not just row counts, against a real
        deployed function before trusting local-only test results.**
- [x] Retired: `apps/mobile` (Expo Field App prototype)
  - Built in an earlier pass: SQLite outbox (schema, event writer, sync
    worker with retry/backoff), camera capture via `expo-image-picker`, and
    the same happy-path UI, all offline-first. Kept in the repo as the
    reference this rebuild ported its interaction design from
    (`ShiftScreen.tsx`, `shiftState.ts`). Not deployed, not maintained — the
    real Field App is `apps/web`'s `/field/*` now.
- [x] Phase 2: Console audit flow + corrective actions board
  - [x] **CA transitions gap closed**: this section previously claimed
        `@a2nexus/shared` was already the source of truth for CA (corrective
        action) transitions — it wasn't; no such code existed anywhere.
        Added now, following the exact `computeAuditScore`/`finalize_audit`
        precedent: `packages/shared/src/audit/caTransitions.ts` exports
        `CORRECTIVE_ACTION_TRANSITIONS`/`isLegalCorrectiveActionTransition`/
        `canTransitionCorrectiveAction` (role-agnostic booleans in, boolean
        out), with vitest coverage in `caTransitions.test.ts`.
  - [x] `supabase/migrations/005_corrective_action_transitions.sql`:
        `transition_corrective_action()` — SECURITY DEFINER, the only path
        to changing `corrective_actions.status`/`closed_at`. Legal-transition
        table: `open→in_progress`, `in_progress→awaiting_verification`
        (requires `resolution_evidence_url` set, enforced uniformly
        regardless of role), `awaiting_verification→closed` (management
        only), `awaiting_verification→in_progress` (verification rejected,
        management only), `closed→open` (reopen, management only). Unlike
        `finalize_audit()`/`activate_template_version()` (documentation-only
        "only path" — a direct `UPDATE` via `corrective_actions_update` RLS
        still bypasses them, a known pre-existing soft spot not touched
        here), this migration also adds a guard trigger
        (`guard_corrective_action_status_change()`) that makes the RPC
        *mechanically* the only path: a direct `UPDATE` of `status`/
        `closed_at` is rejected even for `a2_management`/`super_admin`,
        confirmed live against the deployed project, not just locally.
  - [x] `apps/web/src/app/console/`: site list with last-audit score/pass
        badges and draft-resume links (`page.tsx`) → per-site audit history
        (`sites/[siteId]/page.tsx`) → conduct-audit form grouped by area
        with autosaving pass/fail/na + note + evidence_url per question
        (`audits/[auditId]/ConductAuditClient.tsx`, upserting into
        `audit_responses`) → Finalize button (enabled once every question
        is answered) calls `finalize_audit()` via `.rpc()` → read-only
        submitted view links each failed question to its corrective action.
        Corrective actions board (`corrective-actions/page.tsx`, filterable
        by status/site) → detail view (`[actionId]/CorrectiveActionClient.tsx`)
        with owner/due-date/root-cause/corrective-step fields (plain
        `.update()`, not RPC — these aren't part of the state machine),
        status-transition buttons driven by `canTransitionCorrectiveAction()`
        as a UX hint (the RPC is the real enforcement), and a notes thread
        with an "Internal note" checkbox shown only to
        `a2_management`/`super_admin` (matches `corrective_action_notes_insert`
        RLS exactly). No event-sourcing here — unlike the Field App's
        `shift_events` outbox, audits/corrective-actions are plain mutable
        entities (direct inserts/updates/RPC calls via supabase-js).
  - [x] `supabase/test/verify_corrective_actions.cjs`: 21 checks — every
        legal transition accepted for the right role and rejected for the
        wrong one, the evidence requirement enforced uniformly, illegal
        jumps rejected, the guard-trigger bypass proof, and a TS/SQL parity
        matrix (same discipline as `verify.cjs`'s scoring parity). Wired
        into `pnpm run db:verify`.
  - [x] **Bug found by the parity test, not by inspection**: the SQL
        function's first authorization draft computed
        `v_is_owner_or_assigned := v_action.owner_id = auth.uid() or (...)`.
        `owner_id` is `NULL` for most corrective actions (unassigned), and
        `NULL = auth.uid()` evaluates to `NULL`, not `false` — so
        `NULL or false` is `NULL`, and PL/pgSQL's `if NULL then` silently
        *skips* the branch instead of raising, meaning an unrelated cleaner
        could perform `open→in_progress` on any site's corrective action.
        Fixed by guarding the null case explicitly:
        `(v_action.owner_id is not null and v_action.owner_id = auth.uid())`.
        **Lesson: any `x = auth.uid()` (or any nullable-column equality) fed
        into an `or`/`and` chain that gates authorization needs an explicit
        null guard — three-valued SQL logic silently defeats boolean
        short-circuiting that PL/pgSQL's `if` relies on.**
  - [x] Known gaps, deliberately deferred:
        (1) `evidence_url`/`resolution_evidence_url` are plain-text inputs,
        not signed uploads — a real, temporary gap against invariant 7 (the
        Field App's `media-upload-url`/`media-confirm` functions already
        exist and could be reused here later); (2) `toClientSafeAction()`
        is still unwritten — `/console` is internal-staff-only, so it
        wasn't needed this phase, but Phase 3's `/portal` work will need it
        before any client-facing corrective-action data ships.
- [ ] Phase 3: Client portal dashboard + PDF report → pilot
- [ ] Phase 4: incidents UI, documents/expiry cron, Xero, inventory
