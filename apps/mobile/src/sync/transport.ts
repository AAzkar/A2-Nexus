import type { SyncBatchRequest, SyncBatchResponse } from "@a2nexus/shared";

/** Abstracts the network call so the worker is testable without a server. */
export interface SyncTransport {
  postEvents(request: SyncBatchRequest): Promise<SyncBatchResponse>;
}
