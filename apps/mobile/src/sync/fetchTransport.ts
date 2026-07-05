import type { SyncBatchRequest, SyncBatchResponse } from "@a2nexus/shared";
import type { SyncTransport } from "./transport";

/** Real network transport: POSTs to `${baseUrl}/sync/events`. */
export function createFetchTransport(
  baseUrl: string,
  getAuthHeader: () => Promise<string>,
): SyncTransport {
  return {
    async postEvents(request: SyncBatchRequest): Promise<SyncBatchResponse> {
      const res = await fetch(`${baseUrl}/sync/events`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: await getAuthHeader(),
        },
        body: JSON.stringify(request),
      });

      if (!res.ok) {
        throw new Error(`sync/events failed: ${res.status} ${res.statusText}`);
      }

      return (await res.json()) as SyncBatchResponse;
    },
  };
}
