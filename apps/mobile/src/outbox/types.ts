import type { OutboxEventPayloadMap, OutboxEventType } from "@a2nexus/shared";

/** Raw `outbox_events` row shape (snake_case, matches the table columns). */
export interface OutboxEventRow {
  client_event_id: string;
  shift_client_uuid: string;
  event_type: OutboxEventType;
  payload: string; // JSON
  occurred_at: string;
  synced_at: string | null;
  rejected_reason: string | null;
  rejected_at: string | null;
}

export interface WriteEventInput<
  T extends OutboxEventType = OutboxEventType,
> {
  shiftClientUuid: string;
  eventType: T;
  payload: OutboxEventPayloadMap[T];
  /** Defaults to now (device clock) if omitted. */
  occurredAt?: string;
}

/** Raw `outbox_media` row shape. */
export interface OutboxMediaRow {
  client_uuid: string;
  local_path: string;
  parent_event_id: string;
  bytes: number | null;
  uploaded_at: string | null;
  remote_path: string | null;
}
