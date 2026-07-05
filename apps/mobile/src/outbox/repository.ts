import type { OutboxDb } from "../db/types";
import type { OutboxEventRow, OutboxMediaRow } from "./types";
import type {
  EventRejection,
  OutboxEventType,
  SyncEventInput,
} from "@a2nexus/shared";

/** Unsynced, not-permanently-rejected events, oldest-per-shift first. */
export async function getPendingBatch(
  db: OutboxDb,
  limit = 100,
): Promise<OutboxEventRow[]> {
  return db.getAll<OutboxEventRow>(
    `SELECT * FROM outbox_events
     WHERE synced_at IS NULL AND rejected_reason IS NULL
     ORDER BY shift_client_uuid ASC, occurred_at ASC
     LIMIT ?`,
    [limit],
  );
}

export async function countPending(db: OutboxDb): Promise<number> {
  const row = await db.getFirst<{ n: number }>(
    `SELECT COUNT(*) as n FROM outbox_events
     WHERE synced_at IS NULL AND rejected_reason IS NULL`,
  );
  return row?.n ?? 0;
}

/**
 * The shift with the most recent `clock_in` that has no matching
 * `clock_out` yet. Session state is derived by folding the event stream
 * (per docs/SYNC_PROTOCOL.md), not tracked separately, so this is the only
 * "is a shift active" check the app needs.
 */
export async function findActiveShiftClientUuid(
  db: OutboxDb,
): Promise<string | null> {
  const row = await db.getFirst<{ shift_client_uuid: string }>(
    `SELECT shift_client_uuid FROM outbox_events
     WHERE event_type = 'clock_in'
       AND shift_client_uuid NOT IN (
         SELECT shift_client_uuid FROM outbox_events WHERE event_type = 'clock_out'
       )
     ORDER BY occurred_at DESC
     LIMIT 1`,
  );
  return row?.shift_client_uuid ?? null;
}

export async function getEventsForShift(
  db: OutboxDb,
  shiftClientUuid: string,
): Promise<OutboxEventRow[]> {
  return db.getAll<OutboxEventRow>(
    `SELECT * FROM outbox_events WHERE shift_client_uuid = ? ORDER BY occurred_at ASC`,
    [shiftClientUuid],
  );
}

export function toSyncEventInput(row: OutboxEventRow): SyncEventInput {
  return {
    client_event_id: row.client_event_id,
    shift_client_uuid: row.shift_client_uuid,
    event_type: row.event_type as OutboxEventType,
    payload: JSON.parse(row.payload),
    occurred_at: row.occurred_at,
  };
}

export async function markSynced(
  db: OutboxDb,
  clientEventIds: string[],
  syncedAt: string,
): Promise<void> {
  if (clientEventIds.length === 0) return;
  await db.withTransaction(async () => {
    for (const id of clientEventIds) {
      await db.run(
        `UPDATE outbox_events SET synced_at = ? WHERE client_event_id = ?`,
        [syncedAt, id],
      );
    }
  });
}

export async function markRejected(
  db: OutboxDb,
  rejections: EventRejection[],
  rejectedAt: string,
): Promise<void> {
  if (rejections.length === 0) return;
  await db.withTransaction(async () => {
    for (const r of rejections) {
      await db.run(
        `UPDATE outbox_events SET rejected_reason = ?, rejected_at = ? WHERE client_event_id = ?`,
        [r.reason, rejectedAt, r.client_event_id],
      );
    }
  });
}

/** Not-yet-uploaded media, oldest first — "never delete a local file until
 * media-confirm succeeds" (docs/SYNC_PROTOCOL.md) means this query is the
 * only thing that decides a file is safe to eventually clean up. */
export async function getPendingMedia(db: OutboxDb, limit = 25): Promise<OutboxMediaRow[]> {
  return db.getAll<OutboxMediaRow>(
    `SELECT * FROM outbox_media WHERE uploaded_at IS NULL ORDER BY rowid ASC LIMIT ?`,
    [limit],
  );
}

export async function markMediaUploaded(
  db: OutboxDb,
  clientUuid: string,
  remotePath: string,
  uploadedAt: string,
): Promise<void> {
  await db.run(
    `UPDATE outbox_media SET uploaded_at = ?, remote_path = ? WHERE client_uuid = ?`,
    [uploadedAt, remotePath, clientUuid],
  );
}
