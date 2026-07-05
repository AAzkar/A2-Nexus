-- A2 Nexus — 004_shift_event_media
--
-- Durable, server-side counterpart to the (now-retired) Field App mobile
-- client's local `outbox_media` SQLite table. The web rebuild of the Field
-- App (apps/web's /field/*) has no client-side durable queue, so this table
-- is the only record of a photo's upload lifecycle: a row is created
-- 'pending_upload' when a signed upload URL is issued (media-upload-url
-- function), then flipped to 'uploaded' once the bytes are confirmed
-- (media-confirm function). The `photo_captured` shift_event referencing
-- this row is only written by the client after both steps succeed — see
-- apps/web/src/lib/sync/mediaClient.ts for why that ordering deliberately
-- differs from docs/SYNC_PROTOCOL.md's "events before media" rule (that
-- rule exists to survive an offline queue, which this app doesn't have).
--
-- RLS mirrors shift_events' ownership pattern exactly: a row belongs to
-- whoever owns the shift it's attached to.

create table shift_event_media (
  id                uuid primary key default gen_random_uuid(),
  -- Idempotency key, same role as shift_events.client_event_id.
  media_client_uuid uuid not null unique,
  shift_id          uuid not null references shifts (id),
  task_id           text,
  -- '<shift_id>/<media_client_uuid>.<ext>' in the 'evidence' bucket —
  -- deterministic so a retried media-upload-url call returns the same path.
  storage_path      text not null,
  content_type      text not null,
  bytes             integer,
  status            text not null default 'pending_upload'
                       check (status in ('pending_upload', 'uploaded')),
  created_at        timestamptz not null default now(),
  uploaded_at       timestamptz,
  deleted_at        timestamptz
);

alter table shift_event_media enable row level security;

create policy shift_event_media_select on shift_event_media for select
  using (
    auth_role() in ('a2_management', 'super_admin')
    or exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid())
  );

create policy shift_event_media_insert on shift_event_media for insert
  with check (
    exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid())
  );

-- update is how media-confirm marks a row 'uploaded' — same ownership check,
-- no column-level restriction (the function only ever sets status/uploaded_at/bytes).
create policy shift_event_media_update on shift_event_media for update
  using (exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid()))
  with check (exists (select 1 from shifts where id = shift_id and cleaner_id = auth.uid()));

create trigger shift_event_media_log_activity
  after insert or update or delete on shift_event_media
  for each row execute function log_activity();

-- Storage: a private bucket (never public, per CLAUDE.md's evidence-file
-- invariant) plus object-level RLS keyed off the '<shift_id>/...' path
-- prefix, mirroring shift_events' ownership pattern applied to Storage.
--
-- Guarded by a runtime check for the `storage` schema, not applied
-- unconditionally: a real Supabase project always has it, but bare local
-- Postgres (supabase/test's harness, via local_auth_shim.sql) doesn't, and
-- that harness applies every migration file in this directory in order —
-- an unconditional reference here would break 001-003's existing local
-- verification, not just leave this migration's storage half untested.
-- Wrapping in EXECUTE means the DDL text is only parsed/run when the
-- schema actually exists.
do $$
begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    execute $sql$
      insert into storage.buckets (id, name, public)
        values ('evidence', 'evidence', false)
        on conflict (id) do nothing
    $sql$;

    execute $sql$
      create policy evidence_insert on storage.objects for insert
        with check (
          bucket_id = 'evidence'
          and exists (
            select 1 from shifts
            where id::text = (storage.foldername(name))[1] and cleaner_id = auth.uid()
          )
        )
    $sql$;

    execute $sql$
      create policy evidence_select on storage.objects for select
        using (
          bucket_id = 'evidence'
          and (
            auth_role() in ('a2_management', 'super_admin')
            or exists (
              select 1 from shifts
              where id::text = (storage.foldername(name))[1] and cleaner_id = auth.uid()
            )
          )
        )
    $sql$;
  end if;
end $$;
