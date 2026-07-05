-- A2 Nexus — 003_shift_events
--
-- Server-side tables for the SQL side of docs/SYNC_PROTOCOL.md: the
-- outbox_events the device holds locally arrive here via `/sync/events`.
--
-- Design note: there's no scheduling system yet to pre-provision a shift
-- server-side, so the device mints `shift_client_uuid` ad hoc at clock-in
-- and the server first learns of a shift when that clock_in event lands —
-- `shifts.id` is literally that client-generated uuid, not a fresh one.
--
-- RLS does the ownership/assignment enforcement here, not application code
-- (per CLAUDE.md's "security lives in the database" principle): a cleaner
-- can only ever insert a shift row for a site they're assigned to, and can
-- only insert events onto a shift they own. The /sync/events function maps
-- an RLS-rejected insert to the appropriate EventRejectionReason — it does
-- not re-implement the ownership check itself.

create table shifts (
  -- = shift_client_uuid from the device. No default: the caller supplies it.
  id               uuid primary key,
  site_id          uuid not null references sites (id),
  -- Defaults to the calling session's own id so the function that inserts
  -- this row (core.ts, see supabase/functions/sync-events/) never has to
  -- pass it explicitly — one less place that could get it wrong.
  cleaner_id       uuid not null references profiles (user_id) default auth.uid(),
  clock_in_at      timestamptz,
  clock_out_at     timestamptz,
  clock_out_manual boolean,
  created_at       timestamptz not null default now(),
  deleted_at       timestamptz
);

create table shift_events (
  -- The idempotency key from docs/SYNC_PROTOCOL.md: a unique-violation on
  -- retry is treated as success by the caller (/sync/events), never as a
  -- new row.
  client_event_id uuid primary key,
  shift_id        uuid not null references shifts (id),
  event_type      text not null,
  payload         jsonb not null,
  occurred_at     timestamptz not null,
  created_at      timestamptz not null default now()
);

create index shift_events_shift_id_occurred_at on shift_events (shift_id, occurred_at);

alter table shifts enable row level security;
alter table shift_events enable row level security;

-- shifts: a cleaner may only create/see their own shifts, and only at a
-- site they're assigned to (the WITH CHECK is what makes an invalid
-- clock_in's site_id fail loudly instead of silently succeeding).
create policy shifts_select on shifts for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or cleaner_id = auth.uid()
      or (
        auth_role() = 'client_user'
        and site_id in (select id from sites where organization_id = auth_org_id())
        and clock_out_at is not null -- "completed shifts", per the brief's Client User role
      )
    )
  );

create policy shifts_insert on shifts for insert
  with check (
    cleaner_id = auth.uid()
    and is_assigned_to_site(site_id)
  );

create policy shifts_update on shifts for update
  using (
    auth_role() in ('a2_management', 'super_admin')
    or cleaner_id = auth.uid()
  );

-- shift_events: only the owning cleaner (or management) may read/write a
-- shift's events. This is the RLS check that makes a forged/foreign
-- shift_id fail — /sync/events maps that failure to 'shift_not_owned'.
create policy shift_events_select on shift_events for select
  using (
    auth_role() in ('a2_management', 'super_admin')
    or exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid())
  );

create policy shift_events_insert on shift_events for insert
  with check (
    exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid())
  );

create trigger shifts_log_activity
  after insert or update or delete on shifts
  for each row execute function log_activity();
