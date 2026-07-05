// Runtime-agnostic core of the /sync/events function. Deliberately has no
// Deno or Node dependency — just a minimal DbClient interface — so it can
// be exercised by supabase/test/verify_sync_events.cjs (via `pg`, no Deno
// runtime available in this environment) and, unmodified, by the real Deno
// entrypoint in index.ts. Keeping index.ts a thin wrapper is what makes
// that possible: nearly all the logic here is what's actually tested.
//
// Every query issued through `db` must run in a session that already has
// RLS's session context set up (Postgres role = authenticated, and
// request.jwt.claim.sub = the caller's uid) — this module never bypasses
// RLS or re-implements ownership checks itself. An RLS rejection on insert
// is caught and translated into the matching EventRejectionReason.

// Wire contract types come from @a2nexus/shared (imported here by relative
// path to the source .ts, not the npm package name — Deno resolves plain
// file paths directly, and the Supabase CLI bundles relative imports
// outside a function's own directory the same way its own `_shared/`
// convention does; no npm/pnpm workspace resolution needed). These used to
// be redeclared locally; that duplication is what this import replaces.
export type {
  SyncEventInput,
  SyncBatchRequest,
  EventRejectionReason,
  EventRejection,
  SyncBatchResponse,
} from "../../../packages/shared/src/sync/types.ts";
import type {
  SyncBatchRequest,
  SyncBatchResponse,
  EventRejection,
} from "../../../packages/shared/src/sync/types.ts";

export interface DbClient {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

// Postgres SQLSTATE for an RLS policy violation (insufficient_privilege).
const RLS_VIOLATION_SQLSTATE = "42501";

function validatePayload(eventType: string, payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) {
    return "payload must be an object";
  }
  const p = payload as Record<string, unknown>;

  switch (eventType) {
    case "clock_in":
      return typeof p.site_id === "string" && p.site_id.length > 0
        ? null
        : "clock_in requires a non-empty site_id";
    case "task_completed":
    case "task_uncompleted":
      return typeof p.task_id === "string" && p.task_id.length > 0
        ? null
        : `${eventType} requires a non-empty task_id`;
    case "photo_captured":
      return typeof p.media_client_uuid === "string" && p.media_client_uuid.length > 0
        ? null
        : "photo_captured requires a non-empty media_client_uuid";
    case "chemical_logged":
      return typeof p.product_id === "string" && typeof p.qty === "number" && typeof p.unit === "string"
        ? null
        : "chemical_logged requires product_id (string), qty (number), unit (string)";
    case "note_added":
      return typeof p.text === "string" && p.text.length > 0
        ? null
        : "note_added requires non-empty text";
    case "clock_out":
      return typeof p.manual === "boolean" ? null : "clock_out requires manual (boolean)";
    default:
      return `unknown event_type: ${eventType}`;
  }
}

function isRlsViolation(err: unknown): boolean {
  return (err as { code?: string } | undefined)?.code === RLS_VIOLATION_SQLSTATE;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function processSyncBatch(
  db: DbClient,
  request: SyncBatchRequest,
): Promise<SyncBatchResponse> {
  const accepted: string[] = [];
  const rejected: EventRejection[] = [];

  for (const event of request.events) {
    const validationError = validatePayload(event.event_type, event.payload);
    if (validationError) {
      rejected.push({
        client_event_id: event.client_event_id,
        reason: "malformed_payload",
        detail: validationError,
      });
      continue;
    }

    try {
      if (event.event_type === "clock_in") {
        const payload = event.payload as { site_id: string };
        // cleaner_id defaults to auth.uid(); a conflict on retry is always
        // our own row (RLS already proved ownership on the first insert).
        await db.query(
          `insert into shifts (id, site_id, clock_in_at)
           values ($1, $2, $3)
           on conflict (id) do nothing`,
          [event.shift_client_uuid, payload.site_id, event.occurred_at],
        );
      } else {
        // RLS-scoped SELECT: 0 rows means either the shift doesn't exist
        // or isn't visible to this caller — those are indistinguishable by
        // design (don't leak the existence of someone else's shift).
        const existing = await db.query("select 1 from shifts where id = $1", [
          event.shift_client_uuid,
        ]);
        if (existing.rows.length === 0) {
          rejected.push({ client_event_id: event.client_event_id, reason: "unknown_shift" });
          continue;
        }

        if (event.event_type === "clock_out") {
          const payload = event.payload as { manual: boolean };
          await db.query(
            "update shifts set clock_out_at = $2, clock_out_manual = $3 where id = $1",
            [event.shift_client_uuid, event.occurred_at, payload.manual],
          );
        }
      }

      await db.query(
        `insert into shift_events (client_event_id, shift_id, event_type, payload, occurred_at)
         values ($1, $2, $3, $4, $5)
         on conflict (client_event_id) do nothing`,
        [
          event.client_event_id,
          event.shift_client_uuid,
          event.event_type,
          // Pass the object as-is — both drivers this runs under (pg
          // locally, postgres.js/Deno in production) already serialize a
          // plain JS object to jsonb correctly on their own. Pre-stringifying
          // here caused double encoding in production: the driver's own
          // jsonb serializer JSON-encoded our already-JSON string again,
          // storing a jsonb *string* scalar instead of a jsonb *object* —
          // found via a live end-to-end smoke test, not local testing,
          // because the local harness only asserted row counts, never
          // payload shape (see verify_sync_events.cjs's added
          // jsonb_typeof check).
          event.payload,
          event.occurred_at,
        ],
      );

      accepted.push(event.client_event_id);
    } catch (err) {
      if (isRlsViolation(err)) {
        rejected.push({
          client_event_id: event.client_event_id,
          reason: "shift_not_owned",
          detail: errorMessage(err),
        });
      } else {
        // Not a per-event rejection — an infrastructure/programming error.
        // Fail the whole batch rather than silently dropping the event.
        throw err;
      }
    }
  }

  return { accepted, rejected, server_time: new Date().toISOString() };
}
