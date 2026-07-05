import { computeBackoffDelayMs } from "@a2nexus/shared";
import type {
  OutboxEventType,
  SyncBatchResponse,
  SyncEventInput,
} from "@a2nexus/shared";
import { createClient } from "../supabase/client";
import { getDeviceId } from "../deviceId";

const MAX_ATTEMPTS = 4;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Posts one event to the real `sync-events` function. There is no durable
 * local queue here (unlike the mobile app's SQLite outbox) — a bounded
 * number of retries covers a flaky connection, but a genuinely offline
 * cleaner will see this throw, per the accepted "no offline support"
 * trade-off.
 */
export async function postEvent<T extends OutboxEventType>(
  event: SyncEventInput<T>,
): Promise<SyncBatchResponse> {
  const supabase = createClient();

  for (let attempt = 0; ; attempt++) {
    const { data, error } = await supabase.functions.invoke<SyncBatchResponse>(
      "sync-events",
      { body: { device_id: getDeviceId(), events: [event] } },
    );

    if (!error && data) {
      const rejection = data.rejected.find(
        (r) => r.client_event_id === event.client_event_id,
      );
      if (rejection) {
        throw new Error(
          `Event rejected (${rejection.reason}): ${rejection.detail ?? ""}`,
        );
      }
      return data;
    }

    if (attempt >= MAX_ATTEMPTS - 1) {
      throw error ?? new Error("sync-events returned no data");
    }
    await sleep(computeBackoffDelayMs(attempt));
  }
}
