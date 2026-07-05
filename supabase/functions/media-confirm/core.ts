// Runtime-agnostic core of POST /media-confirm. Same shape as the sibling
// media-upload-url/core.ts and sync-events/core.ts.

export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface MediaConfirmRequest {
  media_client_uuid: string;
  bytes?: number;
}

export type MediaRequestRejectionReason =
  | "unknown_shift"
  | "shift_not_owned"
  | "malformed_payload";

export class MediaRequestError extends Error {
  reason: MediaRequestRejectionReason;

  constructor(reason: MediaRequestRejectionReason, detail?: string) {
    super(detail ?? reason);
    this.reason = reason;
  }
}

/**
 * Marks a `shift_event_media` row uploaded. Confirming an already-uploaded
 * row is a safe no-op — "retries are always safe", same rule as
 * sync-events/core.ts's client_event_id idempotency.
 */
export async function confirmMediaUpload(
  db: DbClient,
  request: MediaConfirmRequest,
): Promise<{ confirmed: true }> {
  if (!request.media_client_uuid) {
    throw new MediaRequestError("malformed_payload", "media_client_uuid is required");
  }

  // RLS's `shift_event_media_update` policy means this UPDATE simply
  // matches zero rows for a media row this caller doesn't own — no RLS
  // violation exception, just nothing updated.
  const updated = await db.query(
    `update shift_event_media
       set status = 'uploaded', uploaded_at = now(), bytes = coalesce($2, bytes)
     where media_client_uuid = $1 and status = 'pending_upload'
     returning id`,
    [request.media_client_uuid, request.bytes ?? null],
  );
  if (updated.rows.length > 0) {
    return { confirmed: true };
  }

  // Nothing updated: either already uploaded (safe no-op) or this
  // media_client_uuid doesn't exist / isn't visible to us — those two are
  // indistinguishable by an RLS-scoped select, same as elsewhere in this
  // codebase.
  const existing = await db.query(
    "select status from shift_event_media where media_client_uuid = $1",
    [request.media_client_uuid],
  );
  if (existing.rows.length === 0) {
    throw new MediaRequestError("unknown_shift", "no such media upload");
  }

  return { confirmed: true };
}
