-- LOCAL VALIDATION ONLY — never run this against a real Supabase project.
--
-- A real Supabase Postgres instance already provides the `auth` schema,
-- `auth.users`, `auth.uid()`, and the `authenticated`/`anon` roles. This
-- file stubs just enough of that surface to apply and exercise
-- 001_initial_schema.sql against a plain, local Postgres instance for
-- testing — it deliberately lives outside supabase/migrations/ so it can
-- never be picked up by a real migration run.
--
-- auth.uid() here matches Supabase's actual implementation: it reads the
-- `sub` claim PostgREST sets via `request.jwt.claim.sub` for the current
-- transaction/session.
--
-- Run BEFORE the migrations (profiles references auth.users).

create schema if not exists auth;

create table if not exists auth.users (
  id uuid primary key default gen_random_uuid()
);

create or replace function auth.uid() returns uuid
language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
end $$;

grant usage on schema auth, public to authenticated, anon;
grant select on auth.users to authenticated, anon;
