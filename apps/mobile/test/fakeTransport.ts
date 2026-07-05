import type {
  SyncBatchRequest,
  SyncBatchResponse,
  SyncEventInput,
} from "@a2nexus/shared";
import type { SyncTransport } from "../src/sync/transport";

/**
 * Stand-in for the `/sync/events` edge function's documented dedup contract
 * (docs/SYNC_PROTOCOL.md "Server contract"): inserting an already-seen
 * `client_event_id` is treated as success, not as a new row. Lets tests
 * assert idempotency without a real Supabase instance.
 */
export class FakeServerTransport implements SyncTransport {
  readonly serverRows = new Map<string, SyncEventInput>();
  readonly requestLog: SyncBatchRequest[] = [];
  /** When > 0, the next N calls throw instead of responding (simulated outage). */
  failNextCalls = 0;

  async postEvents(request: SyncBatchRequest): Promise<SyncBatchResponse> {
    this.requestLog.push(request);

    if (this.failNextCalls > 0) {
      this.failNextCalls -= 1;
      throw new Error("simulated network failure");
    }

    const accepted: string[] = [];
    for (const event of request.events) {
      if (!this.serverRows.has(event.client_event_id)) {
        this.serverRows.set(event.client_event_id, event);
      }
      // Unique-violation-as-success: already-present ids are still accepted.
      accepted.push(event.client_event_id);
    }

    return { accepted, rejected: [], server_time: new Date().toISOString() };
  }
}
