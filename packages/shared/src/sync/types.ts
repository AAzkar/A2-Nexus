/**
 * Sync contract shared between the Field App outbox and the `/sync/events`
 * Supabase Edge Function. Source of truth: docs/SYNC_PROTOCOL.md.
 */

export interface ClockInPayload {
  /**
   * Not in the original docs/SYNC_PROTOCOL.md payload table — added because
   * the server needs to know which site a shift belongs to the first time
   * it hears about it (no scheduling system exists yet to pre-provision
   * shifts server-side; the device mints shift_client_uuid ad hoc at
   * clock-in). Revisit once scheduled shifts are pushed down to the device.
   */
  site_id: string;
  lat?: number;
  lng?: number;
  geofence_ok?: boolean;
}

export interface TaskCompletedPayload {
  task_id: string;
}

export interface TaskUncompletedPayload {
  task_id: string;
}

export interface PhotoCapturedPayload {
  task_id?: string;
  media_client_uuid: string;
}

export interface ChemicalLoggedPayload {
  product_id: string;
  qty: number;
  unit: string;
}

export interface NoteAddedPayload {
  text: string;
}

export interface ClockOutPayload {
  manual: boolean;
  lat?: number;
  lng?: number;
}

export interface OutboxEventPayloadMap {
  clock_in: ClockInPayload;
  task_completed: TaskCompletedPayload;
  task_uncompleted: TaskUncompletedPayload;
  photo_captured: PhotoCapturedPayload;
  chemical_logged: ChemicalLoggedPayload;
  note_added: NoteAddedPayload;
  clock_out: ClockOutPayload;
}

export type OutboxEventType = keyof OutboxEventPayloadMap;

/** One row of `outbox_events`, as sent over the wire (payload still JSON). */
export interface SyncEventInput<
  T extends OutboxEventType = OutboxEventType,
> {
  client_event_id: string;
  shift_client_uuid: string;
  event_type: T;
  payload: OutboxEventPayloadMap[T];
  occurred_at: string;
}

export interface SyncBatchRequest {
  device_id: string;
  events: SyncEventInput[];
}

export type EventRejectionReason =
  | "unknown_shift"
  | "shift_not_owned"
  | "malformed_payload";

export interface EventRejection {
  client_event_id: string;
  reason: EventRejectionReason;
  detail?: string;
}

export interface SyncBatchResponse {
  accepted: string[];
  rejected: EventRejection[];
  server_time: string;
}
