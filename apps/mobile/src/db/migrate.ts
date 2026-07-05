import type { OutboxDb } from "./types";

/**
 * Schema per docs/SYNC_PROTOCOL.md "Device-side storage".
 *
 * `rejected_reason` / `rejected_at` are not in the protocol doc's table
 * sketch but are required to implement the documented behavior: rejected
 * events must stop being selected for retry ("the device surfaces
 * irrecoverable rejections to support rather than retrying forever"),
 * without ever deleting the row.
 *
 * `cache_*` read-mirror tables are still out of scope. Capture UI and the
 * local outbox_media queue exist (see src/media/); the actual signed-URL
 * upload endpoints (/sync/media-upload-url, /sync/media-confirm) don't —
 * uploads run against a mock transport (src/sync/mockMediaTransport.ts)
 * until real Supabase Storage exists.
 */
export async function migrate(db: OutboxDb): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS outbox_events (
      client_event_id   TEXT PRIMARY KEY,
      shift_client_uuid TEXT NOT NULL,
      event_type        TEXT NOT NULL,
      payload           TEXT NOT NULL,
      occurred_at       TEXT NOT NULL,
      synced_at         TEXT,
      rejected_reason   TEXT,
      rejected_at       TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_outbox_events_pending
      ON outbox_events (shift_client_uuid, occurred_at)
      WHERE synced_at IS NULL AND rejected_reason IS NULL;

    CREATE TABLE IF NOT EXISTS outbox_media (
      client_uuid      TEXT PRIMARY KEY,
      local_path       TEXT NOT NULL,
      parent_event_id  TEXT NOT NULL REFERENCES outbox_events (client_event_id),
      bytes            INTEGER,
      uploaded_at      TEXT,
      remote_path      TEXT
    );
  `);
}
