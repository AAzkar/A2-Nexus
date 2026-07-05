import type { SyncBatchRequest, SyncBatchResponse } from "@a2nexus/shared";
import type { SyncTransport } from "./transport";

/**
 * Stand-in for the real `/sync/events` Supabase Edge Function, which
 * doesn't exist yet (see README phase plan). Mirrors the documented dedup
 * contract — a repeated `client_event_id` is treated as accepted, never as
 * a new row — purely so the in-app "Sync now" button has something to talk
 * to during development. Swap for `createFetchTransport` once the real
 * endpoint ships; delete this file at that point.
 */
export function createMockDevTransport(): SyncTransport {
  const serverRows = new Map<string, unknown>();

  return {
    async postEvents(request: SyncBatchRequest): Promise<SyncBatchResponse> {
      const accepted: string[] = [];
      for (const event of request.events) {
        if (!serverRows.has(event.client_event_id)) {
          serverRows.set(event.client_event_id, event);
        }
        accepted.push(event.client_event_id);
      }
      return { accepted, rejected: [], server_time: new Date().toISOString() };
    },
  };
}
