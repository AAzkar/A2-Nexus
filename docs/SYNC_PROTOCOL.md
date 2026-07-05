# A2 Nexus — Field App Offline Sync Protocol (v1)

The Field App must work in basements, lift wells and car parks with zero
connectivity, then reconcile cleanly. This protocol is deliberately simple:
an **append-only outbox with idempotent delivery**. There is no merge logic,
no CRDTs, no bidirectional sync of mutable state — because the domain doesn't
need it.

## Why conflicts (almost) don't exist here

A shift is edited by exactly one cleaner on exactly one device. Events are
facts about the physical world ("task X completed at 18:42"), not shared
mutable state. Two devices never race on the same row. The only mutable state
flowing *down* to the device (site list, checklists, schedules) is
manager-authored and read-only in the field. So:

- **Upstream** (device → server): at-least-once delivery of immutable events.
- **Downstream** (server → device): periodic full refresh of assigned-site
  data, cached for offline reading. Last write wins, and the writer is always
  the server.

## Device-side storage

Encrypted SQLite (`expo-sqlite` + SQLCipher or `expo-secure-store`-held key).

```
outbox_events
  client_event_id  TEXT PRIMARY KEY   -- uuid v4, generated at write time
  shift_client_uuid TEXT NOT NULL
  event_type       TEXT NOT NULL
  payload          TEXT NOT NULL      -- JSON
  occurred_at      TEXT NOT NULL      -- ISO, device clock
  synced_at        TEXT               -- NULL until server ack

outbox_media
  client_uuid      TEXT PRIMARY KEY
  local_path       TEXT NOT NULL      -- file in app sandbox
  parent_event_id  TEXT NOT NULL REFERENCES outbox_events
  bytes            INTEGER
  uploaded_at      TEXT               -- NULL until storage ack
  remote_path      TEXT               -- set after upload

cache_sites / cache_checklists / cache_shifts / cache_documents
  -- read-only mirrors, replaced wholesale on each successful refresh
```

Every user interaction during a shift writes an `outbox_events` row
**synchronously, before the UI confirms**. The UI reads from the outbox, so
what the cleaner sees is exactly what will sync. There is no separate
"draft" state to reconcile.

## Event types (v1)

| event_type       | payload                                        |
|------------------|------------------------------------------------|
| clock_in         | `{ site_id, lat?, lng?, geofence_ok? }`        |
| task_completed   | `{ task_id }`                                  |
| task_uncompleted | `{ task_id }`                                  |
| photo_captured   | `{ task_id?, media_client_uuid }`              |
| chemical_logged  | `{ product_id, qty, unit }`                    |
| note_added       | `{ text }`                                     |
| clock_out        | `{ manual: boolean, lat?, lng? }`              |

`clock_in.site_id` was added post-v1: there's no scheduling system yet to
pre-provision a shift server-side, so the device mints `shift_client_uuid`
ad hoc at clock-in and must tell the server which site it's for. Revisit
once scheduled shifts are pushed down to the device via `cache_shifts`.

Order matters per shift, never across shifts. `task_uncompleted` after
`task_completed` is how un-ticking works — state is derived by folding the
event stream, both on device and on server.

## Sync worker

Runs on: app foreground, connectivity regained (NetInfo), background fetch
(15-min OS-scheduled best effort), and after every clock_out.

```
loop:
  1. batch = up to 100 unsynced events, ordered by (shift, occurred_at)
  2. POST /sync/events { device_id, events: batch }
  3. mark accepted ids synced_at = now
  4. for each pending outbox_media:
       a. GET /sync/media-upload-url { media_client_uuid }  -> signed PUT URL
       b. PUT file bytes to signed URL
       c. POST /sync/media-confirm { media_client_uuid }
       d. mark uploaded
  5. if anything remains -> exponential backoff (1s, 2s, 4s … cap 5 min,
     jittered), retry
```

Rules:

- **Events before media.** A `photo_captured` event can arrive before its
  bytes; the server holds an evidence row in `pending_upload` state until
  media-confirm. The reverse order would orphan bytes.
- **Never delete a local file until media-confirm succeeds.** Storage
  pressure is handled by warning the user, not by dropping evidence.
- **Batches are atomic per request, not per shift.** A half-synced shift is
  fine; the server folds whatever it has and shows sync status.

## Server contract

`POST /sync/events` → `SyncBatchResponse` (see `@a2nexus/shared`):

- Insert each event; on `client_event_id` unique violation, treat as success
  and include the id in `accepted`. **Retries are always safe.**
- Reject (don't error the batch) events that fail validation — unknown shift,
  shift not owned by the authenticated cleaner (RLS enforces this anyway),
  malformed payload. Return per-event reasons; the device surfaces
  irrecoverable rejections to support rather than retrying forever.
- Return `server_time` so the device can compute clock skew and flag shifts
  where device time drifted > 5 minutes (matters for clock-in evidence).

## Clock-in/out edge cases (from the brief)

- Geofence assistance is **optional and advisory**: it pre-fills clock_in but
  never blocks it. No GPS in a basement is normal, not an error.
- If automatic clock-out fails (app killed, dead battery), the next app open
  prompts a **manual clock-out** with `manual: true`, and the console flags
  the shift for review. Never auto-fabricate a clock-out time.

## Sync status UI (Field App)

Three states only, always visible during a shift:

1. **Synced** — outbox empty.
2. **Saving locally** — offline or backlog exists; show count ("4 items will
   sync").
3. **Needs attention** — an event was rejected or media upload failed
   permanently; one tap contacts support with the outbox diagnostics.

## First-week spike checklist (do this before any UI work)

- [ ] Airplane mode mid-shift → complete shift → reconnect → all events land.
- [ ] Kill app mid-shift → reopen → outbox intact, shift resumes.
- [ ] Duplicate delivery (replay same batch) → no double rows server-side.
- [ ] 50 photos queued on a throttled connection → uploads survive app
      background/foreground cycles.
- [ ] Device clock set 2h wrong → skew detected and flagged.
- [ ] Storage nearly full → capture blocked with clear message, nothing lost.
