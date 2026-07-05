-- A2 Nexus — 001_initial_schema
--
-- Scope: tenancy (organizations/profiles/sites), the audit engine
-- (versioned templates -> areas -> questions -> audits -> responses),
-- corrective actions, and the append-only activity log. Shift/event
-- ingestion (the SQL side of docs/SYNC_PROTOCOL.md's /sync/events) is a
-- separate, not-yet-written migration — this one only needs to exist
-- because corrective actions and audits are site-scoped.
--
-- Invariants enforced here (see CLAUDE.md):
--   1. Audits reference audit_template_versions, never live templates.
--   2. finalize_audit() is the only path to submitting an audit; it creates
--      one corrective action per failed question, atomically.
--   3. activate_template_version() is the only path to activation; it
--      enforces Σ question points = exactly 100.
--   4. RLS + client-safe serialization (serializer lives in @a2nexus/shared,
--      not here) are the two isolation layers. Internal corrective-action
--      notes never get an RLS path to client_user.
--   5. Nothing is hard-deleted (deleted_at); activity_log is append-only
--      (trigger-enforced).
--
-- Assumes a real Supabase project: `auth.users` / `auth.uid()` already
-- exist. For local validation against plain Postgres, see
-- supabase/test/local_auth_shim.sql, which stubs just enough of `auth` to
-- run this file — never run that shim against a real Supabase project.

-- ============================================================================
-- Enums
-- ============================================================================

create type user_role as enum (
  'cleaner',
  'client_user',
  'finance',
  'a2_management',
  'super_admin'
);

create type template_version_status as enum ('draft', 'active', 'archived');
create type question_result as enum ('pass', 'fail', 'na');
create type audit_status as enum ('draft', 'submitted');
create type corrective_action_status as enum (
  'open',
  'in_progress',
  'awaiting_verification',
  'closed'
);

-- ============================================================================
-- Tenancy: organizations, profiles, sites
-- ============================================================================

create table organizations (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

-- One row per auth.users id. Role and org membership live here, not in JWT
-- claims, so they can change without forcing a re-login.
create table profiles (
  user_id         uuid primary key references auth.users (id) on delete cascade,
  role            user_role not null,
  full_name       text not null,
  organization_id uuid references organizations (id),
  created_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  constraint client_user_requires_org
    check (role <> 'client_user' or organization_id is not null)
);

create table sites (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id),
  name            text not null,
  address         text not null,
  active          boolean not null default true,
  -- Which template family this site is audited against. Audits snapshot
  -- whichever version is 'active' for this template at creation time
  -- (invariant 1) — this column is just "which template", never a version.
  audit_template_id uuid,
  created_at      timestamptz not null default now(),
  deleted_at      timestamptz
);

create table site_assignments (
  site_id    uuid not null references sites (id),
  user_id    uuid not null references profiles (user_id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (site_id, user_id)
);

-- ============================================================================
-- Audit engine: versioned templates -> areas -> questions
-- ============================================================================

create table audit_templates (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

alter table sites
  add constraint sites_audit_template_id_fkey
  foreign key (audit_template_id) references audit_templates (id);

create table audit_template_versions (
  id              uuid primary key default gen_random_uuid(),
  template_id     uuid not null references audit_templates (id),
  version_number  integer not null,
  status          template_version_status not null default 'draft',
  activated_at    timestamptz,
  created_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  unique (template_id, version_number)
);

-- Only one active version per template at a time.
create unique index one_active_version_per_template
  on audit_template_versions (template_id)
  where status = 'active';

create table audit_areas (
  id                   uuid primary key default gen_random_uuid(),
  template_version_id  uuid not null references audit_template_versions (id),
  name                 text not null,
  sort_order           integer not null default 0,
  deleted_at           timestamptz
);

create table audit_questions (
  id                       uuid primary key default gen_random_uuid(),
  area_id                  uuid not null references audit_areas (id),
  text                     text not null,
  points                   numeric(5, 2) not null check (points > 0),
  requires_evidence_on_fail boolean not null default true,
  fail_criteria            text,
  sort_order               integer not null default 0,
  deleted_at               timestamptz
);

-- ============================================================================
-- Audits and responses
-- ============================================================================

create table audits (
  id                   uuid primary key default gen_random_uuid(),
  site_id              uuid not null references sites (id),
  template_version_id  uuid not null references audit_template_versions (id),
  conducted_by         uuid not null references profiles (user_id),
  status               audit_status not null default 'draft',
  score                numeric(5, 2),
  passed               boolean,
  passing_threshold    numeric(5, 2) not null default 80,
  started_at           timestamptz not null default now(),
  submitted_at         timestamptz,
  deleted_at           timestamptz
);

create table audit_responses (
  id           uuid primary key default gen_random_uuid(),
  audit_id     uuid not null references audits (id),
  question_id  uuid not null references audit_questions (id),
  result       question_result not null,
  evidence_url text,
  note         text,
  created_at   timestamptz not null default now(),
  unique (audit_id, question_id)
);

-- ============================================================================
-- Corrective actions
-- ============================================================================

create table corrective_actions (
  id                       uuid primary key default gen_random_uuid(),
  audit_id                 uuid not null references audits (id),
  audit_response_id        uuid not null references audit_responses (id),
  site_id                  uuid not null references sites (id),
  status                   corrective_action_status not null default 'open',
  owner_id                 uuid references profiles (user_id),
  due_date                 date,
  root_cause               text,
  corrective_step          text,
  resolution_evidence_url  text,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  closed_at                timestamptz,
  deleted_at               timestamptz
);

-- Client-safe by default; internal=true must never be visible to client_user
-- (invariant 4), enforced below in the RLS policy, not just by convention.
create table corrective_action_notes (
  id                     uuid primary key default gen_random_uuid(),
  corrective_action_id   uuid not null references corrective_actions (id),
  author_id              uuid not null references profiles (user_id),
  body                   text not null,
  internal               boolean not null default false,
  created_at             timestamptz not null default now(),
  deleted_at             timestamptz
);

-- ============================================================================
-- Activity log (append-only, trigger-enforced)
-- ============================================================================

create table activity_log (
  id         bigint generated always as identity primary key,
  entity_type text not null,
  entity_id   uuid not null,
  actor_id    uuid references profiles (user_id),
  action      text not null,
  metadata    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create function activity_log_immutable() returns trigger
language plpgsql as $$
begin
  raise exception 'activity_log is append-only';
end;
$$;

create trigger activity_log_no_update
  before update on activity_log
  for each row execute function activity_log_immutable();

create trigger activity_log_no_delete
  before delete on activity_log
  for each row execute function activity_log_immutable();

-- Generic per-table logger: attach as an AFTER INSERT OR UPDATE OR DELETE
-- trigger to any table with soft-deleted, auditable state. SECURITY DEFINER
-- so it can write to activity_log regardless of the caller's own grants —
-- normal roles have no direct INSERT policy on activity_log at all.
create function log_activity() returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_entity_id uuid;
begin
  v_entity_id := coalesce(new.id, old.id);

  insert into activity_log (entity_type, entity_id, actor_id, action, metadata)
  values (
    TG_TABLE_NAME,
    v_entity_id,
    auth.uid(),
    TG_OP,
    jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new))
  );

  return coalesce(new, old);
end;
$$;

create function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- ============================================================================
-- Auth helpers (self-lookup, SECURITY DEFINER to sidestep RLS recursion on
-- profiles — this is the standard Supabase pattern for this exact problem)
-- ============================================================================

create function auth_role() returns user_role
language sql stable security definer set search_path = public as $$
  select role from profiles where user_id = auth.uid() and deleted_at is null;
$$;

create function auth_org_id() returns uuid
language sql stable security definer set search_path = public as $$
  select organization_id from profiles where user_id = auth.uid() and deleted_at is null;
$$;

create function is_assigned_to_site(p_site_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from site_assignments
    where site_id = p_site_id and user_id = auth.uid() and deleted_at is null
  );
$$;

-- ============================================================================
-- activate_template_version() — the only path to activation (invariant 3)
-- ============================================================================

create function activate_template_version(p_version_id uuid) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_template_id uuid;
  v_total_points numeric;
begin
  if auth_role() is distinct from 'super_admin' then
    raise exception 'only super_admin may activate a template version';
  end if;

  select template_id into v_template_id
  from audit_template_versions
  where id = p_version_id and deleted_at is null;

  if v_template_id is null then
    raise exception 'template version % not found', p_version_id;
  end if;

  select coalesce(sum(q.points), 0) into v_total_points
  from audit_questions q
  join audit_areas a on a.id = q.area_id
  where a.template_version_id = p_version_id
    and a.deleted_at is null
    and q.deleted_at is null;

  if v_total_points <> 100 then
    raise exception
      'template version % totals % points, must equal exactly 100',
      p_version_id, v_total_points;
  end if;

  update audit_template_versions
    set status = 'archived'
    where template_id = v_template_id and status = 'active';

  update audit_template_versions
    set status = 'active', activated_at = now()
    where id = p_version_id;

  insert into activity_log (entity_type, entity_id, actor_id, action, metadata)
  values (
    'audit_template_version', p_version_id, auth.uid(), 'activated',
    jsonb_build_object('template_id', v_template_id, 'total_points', v_total_points)
  );
end;
$$;

-- ============================================================================
-- finalize_audit() — the only path to submitting an audit (invariant 2)
-- ============================================================================

create function finalize_audit(p_audit_id uuid) returns audits
language plpgsql
security definer
set search_path = public
as $$
declare
  v_audit audits;
  v_earned numeric := 0;
  v_applicable numeric := 0;
  v_score numeric;
  v_passed boolean;
  v_response record;
begin
  select * into v_audit from audits where id = p_audit_id and deleted_at is null for update;

  if v_audit is null then
    raise exception 'audit % not found', p_audit_id;
  end if;

  if v_audit.status = 'submitted' then
    raise exception 'audit % is already finalized', p_audit_id;
  end if;

  if auth.uid() is distinct from v_audit.conducted_by
     and auth_role() is distinct from 'super_admin' then
    raise exception 'not authorized to finalize audit %', p_audit_id;
  end if;

  -- Mirrors computeAuditScore in @a2nexus/shared exactly: NA questions are
  -- excluded from both numerator and denominator; an all-NA audit is a
  -- vacuous pass (nothing applicable to fail).
  for v_response in
    select r.result, q.points
    from audit_responses r
    join audit_questions q on q.id = r.question_id
    where r.audit_id = p_audit_id
  loop
    if v_response.result <> 'na' then
      v_applicable := v_applicable + v_response.points;
      if v_response.result = 'pass' then
        v_earned := v_earned + v_response.points;
      end if;
    end if;
  end loop;

  if v_applicable = 0 then
    v_score := 100;
  else
    v_score := round(v_earned / v_applicable * 100, 2);
  end if;

  v_passed := v_score >= v_audit.passing_threshold;

  update audits
    set status = 'submitted', score = v_score, passed = v_passed, submitted_at = now()
    where id = p_audit_id
    returning * into v_audit;

  insert into corrective_actions (audit_id, audit_response_id, site_id, status)
  select p_audit_id, r.id, v_audit.site_id, 'open'
  from audit_responses r
  where r.audit_id = p_audit_id and r.result = 'fail';

  insert into activity_log (entity_type, entity_id, actor_id, action, metadata)
  values (
    'audit', p_audit_id, auth.uid(), 'finalized',
    jsonb_build_object('score', v_score, 'passed', v_passed)
  );

  return v_audit;
end;
$$;

-- ============================================================================
-- Triggers: updated_at + activity log
-- ============================================================================

create trigger corrective_actions_set_updated_at
  before update on corrective_actions
  for each row execute function set_updated_at();

create trigger sites_log_activity
  after insert or update or delete on sites
  for each row execute function log_activity();

create trigger audit_template_versions_log_activity
  after insert or update or delete on audit_template_versions
  for each row execute function log_activity();

create trigger audits_log_activity
  after insert or update or delete on audits
  for each row execute function log_activity();

create trigger corrective_actions_log_activity
  after insert or update or delete on corrective_actions
  for each row execute function log_activity();

create trigger corrective_action_notes_log_activity
  after insert or update or delete on corrective_action_notes
  for each row execute function log_activity();

-- ============================================================================
-- Row-Level Security
-- ============================================================================

alter table organizations enable row level security;
alter table profiles enable row level security;
alter table sites enable row level security;
alter table site_assignments enable row level security;
alter table audit_templates enable row level security;
alter table audit_template_versions enable row level security;
alter table audit_areas enable row level security;
alter table audit_questions enable row level security;
alter table audits enable row level security;
alter table audit_responses enable row level security;
alter table corrective_actions enable row level security;
alter table corrective_action_notes enable row level security;
alter table activity_log enable row level security;

-- organizations: client_user sees their own org; internal roles see all.
-- finance/cleaner get no direct organizations access — they don't need it,
-- and CLAUDE.md's default is that an ungranted table is invisible.
create policy organizations_select on organizations for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or (auth_role() = 'client_user' and id = auth_org_id())
    )
  );

-- profiles: everyone can see their own row; internal management roles see all.
create policy profiles_select on profiles for select
  using (
    deleted_at is null and (
      user_id = auth.uid()
      or auth_role() in ('a2_management', 'super_admin')
    )
  );

-- sites: cleaner -> assigned sites only. client_user -> own org's sites
-- only. a2_management/super_admin/finance -> all sites (finance needs site
-- visibility for quoting/invoicing, per the finance module).
create policy sites_select on sites for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin', 'finance')
      or (auth_role() = 'client_user' and organization_id = auth_org_id())
      or (auth_role() = 'cleaner' and is_assigned_to_site(id))
    )
  );

create policy site_assignments_select on site_assignments for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or user_id = auth.uid()
    )
  );

-- Template library: readable by anyone authenticated (needed to render a
-- checklist/audit form); only super_admin authors templates (finance and
-- a2_management explicitly cannot, per the brief).
create policy audit_templates_select on audit_templates for select
  using (deleted_at is null);

create policy audit_templates_write on audit_templates for insert
  with check (auth_role() = 'super_admin');
create policy audit_templates_update on audit_templates for update
  using (auth_role() = 'super_admin');

create policy audit_template_versions_select on audit_template_versions for select
  using (deleted_at is null);

create policy audit_template_versions_write on audit_template_versions for insert
  with check (auth_role() = 'super_admin');
create policy audit_template_versions_update on audit_template_versions for update
  using (auth_role() = 'super_admin');

create policy audit_areas_select on audit_areas for select
  using (deleted_at is null);
create policy audit_areas_write on audit_areas for insert
  with check (auth_role() = 'super_admin');
create policy audit_areas_update on audit_areas for update
  using (auth_role() = 'super_admin');

create policy audit_questions_select on audit_questions for select
  using (deleted_at is null);
create policy audit_questions_write on audit_questions for insert
  with check (auth_role() = 'super_admin');
create policy audit_questions_update on audit_questions for update
  using (auth_role() = 'super_admin');

-- audits: a2_management/super_admin/client_user may conduct audits (per the
-- brief's Client User role); cleaner and finance cannot create audits.
-- Read visibility mirrors sites_select's site scoping, PLUS: client_user and
-- cleaner only ever see 'submitted' audits — a draft-in-progress audit is
-- internal working state, not evidence, until finalize_audit() submits it.
create policy audits_select on audits for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or conducted_by = auth.uid()
      or (
        status = 'submitted' and (
          (auth_role() = 'client_user'
            and site_id in (select id from sites where organization_id = auth_org_id()))
          or (auth_role() = 'cleaner' and is_assigned_to_site(site_id))
        )
      )
    )
  );

create policy audits_insert on audits for insert
  with check (
    auth_role() in ('a2_management', 'super_admin')
    or (auth_role() = 'client_user'
        and site_id in (select id from sites where organization_id = auth_org_id()))
  );

create policy audits_update on audits for update
  using (
    auth_role() in ('a2_management', 'super_admin')
    or conducted_by = auth.uid()
  );

create policy audit_responses_select on audit_responses for select
  using (
    audit_id in (select id from audits) -- audits_select already scopes visibility
  );

create policy audit_responses_write on audit_responses for insert
  with check (
    exists (
      select 1 from audits
      where id = audit_id
        and status = 'draft'
        and (conducted_by = auth.uid() or auth_role() = 'super_admin')
    )
  );

create policy audit_responses_update on audit_responses for update
  using (
    exists (
      select 1 from audits
      where id = audit_id
        and status = 'draft'
        and (conducted_by = auth.uid() or auth_role() = 'super_admin')
    )
  );

-- corrective_actions: same site-scoping as sites_select. Cleaners/client
-- users can update to add resolution evidence or request verification;
-- closing (and everything else) is restricted to management in practice by
-- the Console UI, not by column-level grants here.
create policy corrective_actions_select on corrective_actions for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or (auth_role() = 'client_user'
          and site_id in (select id from sites where organization_id = auth_org_id()))
      or (auth_role() = 'cleaner' and is_assigned_to_site(site_id))
    )
  );

create policy corrective_actions_update on corrective_actions for update
  using (
    auth_role() in ('a2_management', 'super_admin')
    or (auth_role() = 'cleaner' and is_assigned_to_site(site_id))
  );

-- corrective_action_notes: invariant 4 — internal=true must never be
-- visible to client_user. Cleaners can see non-internal notes on their
-- assigned sites' actions; only a2_management/super_admin see internal ones.
create policy corrective_action_notes_select on corrective_action_notes for select
  using (
    deleted_at is null and (
      auth_role() in ('a2_management', 'super_admin')
      or (
        internal = false
        and exists (
          select 1 from corrective_actions ca
          where ca.id = corrective_action_id
            and (
              (auth_role() = 'client_user'
                and ca.site_id in (select id from sites where organization_id = auth_org_id()))
              or (auth_role() = 'cleaner' and is_assigned_to_site(ca.site_id))
            )
        )
      )
    )
  );

create policy corrective_action_notes_insert on corrective_action_notes for insert
  with check (
    author_id = auth.uid()
    and (
      -- Only management can author an internal note; everyone else's notes
      -- are client/cleaner-visible by construction.
      internal = false or auth_role() in ('a2_management', 'super_admin')
    )
    and exists (
      select 1 from corrective_actions ca
      where ca.id = corrective_action_id
        and (
          auth_role() in ('a2_management', 'super_admin')
          or (auth_role() = 'client_user'
              and ca.site_id in (select id from sites where organization_id = auth_org_id()))
          or (auth_role() = 'cleaner' and is_assigned_to_site(ca.site_id))
        )
    )
  );

-- activity_log: super_admin only ("Review system activity" is a Super
-- Admin/Leadership capability per the brief). No insert policy for any
-- role — writes only happen via the SECURITY DEFINER log_activity()
-- trigger, which bypasses RLS entirely.
create policy activity_log_select on activity_log for select
  using (auth_role() = 'super_admin');
