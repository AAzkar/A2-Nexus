import type { OutboxDb } from "../db/types";
import type { WriteEventInput, OutboxEventRow } from "./types";
import type { CapturedPhoto } from "../media/capture";

function buildEventRow(input: WriteEventInput, generateId: () => string): OutboxEventRow {
  return {
    client_event_id: generateId(),
    shift_client_uuid: input.shiftClientUuid,
    event_type: input.eventType,
    payload: JSON.stringify(input.payload),
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    synced_at: null,
    rejected_reason: null,
    rejected_at: null,
  };
}

async function insertEventRow(db: OutboxDb, row: OutboxEventRow): Promise<void> {
  await db.run(
    `INSERT INTO outbox_events
       (client_event_id, shift_client_uuid, event_type, payload, occurred_at, synced_at, rejected_reason, rejected_at)
     VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    [row.client_event_id, row.shift_client_uuid, row.event_type, row.payload, row.occurred_at],
  );
}

/**
 * Appends one event to the outbox. Per docs/SYNC_PROTOCOL.md: "Every user
 * interaction during a shift writes an outbox_events row synchronously,
 * before the UI confirms" — callers must await this before updating any UI
 * state, so what the cleaner sees is exactly what will sync.
 *
 * `client_event_id` is generated here, at write time, per the protocol.
 * `generateId` is injected (rather than assuming a global `crypto.randomUUID`)
 * because the runtime implementation differs: `expo-crypto`'s `randomUUID()`
 * in the app, Node's `crypto.randomUUID()` in tests.
 */
export async function writeEvent(
  db: OutboxDb,
  input: WriteEventInput,
  generateId: () => string,
): Promise<OutboxEventRow> {
  const row = buildEventRow(input, generateId);
  await insertEventRow(db, row);
  return row;
}

/**
 * Writes a `photo_captured` event and its `outbox_media` row atomically —
 * "events before media" (docs/SYNC_PROTOCOL.md) means the event referencing
 * a media_client_uuid and the media row itself must never be observed
 * separately, in either order, even by a crash mid-write.
 */
export async function writePhotoEvent(
  db: OutboxDb,
  input: {
    shiftClientUuid: string;
    taskId?: string;
    photo: CapturedPhoto;
    occurredAt?: string;
  },
  generateId: () => string,
): Promise<OutboxEventRow> {
  const row = buildEventRow(
    {
      shiftClientUuid: input.shiftClientUuid,
      eventType: "photo_captured",
      payload: { task_id: input.taskId, media_client_uuid: input.photo.mediaClientUuid },
      occurredAt: input.occurredAt,
    },
    generateId,
  );

  await db.withTransaction(async () => {
    await insertEventRow(db, row);
    await db.run(
      `INSERT INTO outbox_media (client_uuid, local_path, parent_event_id, bytes, uploaded_at, remote_path)
       VALUES (?, ?, ?, ?, NULL, NULL)`,
      [input.photo.mediaClientUuid, input.photo.localPath, row.client_event_id, input.photo.bytes],
    );
  });

  return row;
}
