// Runtime-agnostic core of POST /media-upload-url — issues (or replays) a
// slot for a photo evidence upload. Same shape as
// supabase/functions/sync-events/core.ts: no Deno dependency, just a
// minimal DbClient, so it can be exercised by
// supabase/test/verify_media.cjs via `pg`. Every query must run in a
// session that already has RLS's session context set up (see that file's
// header comment for why) — this module never bypasses RLS itself.

export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface MediaUploadUrlRequest {
  media_client_uuid: string;
  shift_client_uuid: string;
  task_id?: string;
  content_type: string;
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

const RLS_VIOLATION_SQLSTATE = "42501";

const EXTENSION_BY_CONTENT_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

function isRlsViolation(err: unknown): boolean {
  return (err as { code?: string } | undefined)?.code === RLS_VIOLATION_SQLSTATE;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Returns the storage path a client should upload to for this
 * `media_client_uuid`, creating a `shift_event_media` row on first call and
 * replaying the same path on any retry — mirrors sync-events/core.ts's
 * "retries are always safe" idempotency.
 */
export async function getOrCreateUploadSlot(
  db: DbClient,
  request: MediaUploadUrlRequest,
): Promise<{ storage_path: string }> {
  const ext = EXTENSION_BY_CONTENT_TYPE[request.content_type];
  if (!ext) {
    throw new MediaRequestError(
      "malformed_payload",
      `unsupported content_type: ${request.content_type}`,
    );
  }
  if (!request.media_client_uuid || !request.shift_client_uuid) {
    throw new MediaRequestError(
      "malformed_payload",
      "media_client_uuid and shift_client_uuid are required",
    );
  }

  const existing = await db.query(
    "select storage_path from shift_event_media where media_client_uuid = $1",
    [request.media_client_uuid],
  );
  if (existing.rows.length > 0) {
    return { storage_path: existing.rows[0]!.storage_path as string };
  }

  // RLS-scoped select: 0 rows means either the shift doesn't exist or isn't
  // visible to this caller — indistinguishable by design (don't leak the
  // existence of someone else's shift), same as sync-events/core.ts.
  const shiftVisible = await db.query("select 1 from shifts where id = $1", [
    request.shift_client_uuid,
  ]);
  if (shiftVisible.rows.length === 0) {
    throw new MediaRequestError("unknown_shift");
  }

  const storagePath = `${request.shift_client_uuid}/${request.media_client_uuid}.${ext}`;

  try {
    await db.query(
      `insert into shift_event_media (media_client_uuid, shift_id, task_id, storage_path, content_type)
       values ($1, $2, $3, $4, $5)
       on conflict (media_client_uuid) do nothing`,
      [
        request.media_client_uuid,
        request.shift_client_uuid,
        request.task_id ?? null,
        storagePath,
        request.content_type,
      ],
    );
  } catch (err) {
    if (isRlsViolation(err)) {
      throw new MediaRequestError("shift_not_owned", errorMessage(err));
    }
    throw err;
  }

  return { storage_path: storagePath };
}
