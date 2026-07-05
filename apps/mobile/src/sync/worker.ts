import { computeBackoffDelayMs, type SyncBatchResponse } from "@a2nexus/shared";
import type { OutboxDb } from "../db/types";
import {
  countPending,
  getPendingBatch,
  getPendingMedia,
  markMediaUploaded,
  markRejected,
  markSynced,
  toSyncEventInput,
} from "../outbox/repository";
import type { SyncTransport } from "./transport";
import type { MediaTransport } from "./mediaTransport";

export interface SyncWorkerOptions {
  db: OutboxDb;
  transport: SyncTransport;
  deviceId: string;
  batchSize?: number;
  /** Optional — omit if this device never captures photo evidence. */
  mediaTransport?: MediaTransport;
  mediaBatchSize?: number;
  /** Injectable clock, so tests don't depend on wall-clock time. */
  now?: () => string;
  /** Injectable scheduler, so backoff tests don't actually wait. */
  sleep?: (ms: number) => Promise<void>;
}

export interface RunOnceResult {
  attempted: number;
  accepted: number;
  rejected: number;
  remaining: number;
  transportError?: unknown;
}

export interface RunMediaOnceResult {
  attempted: number;
  uploaded: number;
  failed: number;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Implements the "Sync worker" loop from docs/SYNC_PROTOCOL.md for
 * outbox_events (media upload is a separate, not-yet-built path). Triggers
 * (foreground, connectivity regained, background fetch, post-clock_out) are
 * the caller's responsibility — this class is just the loop body.
 */
export class SyncWorker {
  private readonly db: OutboxDb;
  private readonly transport: SyncTransport;
  private readonly deviceId: string;
  private readonly batchSize: number;
  private readonly mediaTransport?: MediaTransport;
  private readonly mediaBatchSize: number;
  private readonly now: () => string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: SyncWorkerOptions) {
    this.db = opts.db;
    this.transport = opts.transport;
    this.deviceId = opts.deviceId;
    this.batchSize = opts.batchSize ?? 100;
    this.mediaTransport = opts.mediaTransport;
    this.mediaBatchSize = opts.mediaBatchSize ?? 25;
    this.now = opts.now ?? (() => new Date().toISOString());
    this.sleep = opts.sleep ?? defaultSleep;
  }

  /**
   * One fetch-batch + POST + apply-results pass. No retry/backoff here —
   * `drain()` composes that. Safe to call repeatedly with the same pending
   * rows: the server treats a repeated `client_event_id` as accepted, so a
   * replayed batch never produces duplicate rows (spike checklist item 3).
   */
  async runOnce(): Promise<RunOnceResult> {
    const batch = await getPendingBatch(this.db, this.batchSize);
    if (batch.length === 0) {
      return { attempted: 0, accepted: 0, rejected: 0, remaining: 0 };
    }

    let response: SyncBatchResponse;
    try {
      response = await this.transport.postEvents({
        device_id: this.deviceId,
        events: batch.map(toSyncEventInput),
      });
    } catch (transportError) {
      return {
        attempted: batch.length,
        accepted: 0,
        rejected: 0,
        remaining: await countPending(this.db),
        transportError,
      };
    }

    const appliedAt = this.now();
    await markSynced(this.db, response.accepted, appliedAt);
    await markRejected(this.db, response.rejected, appliedAt);

    return {
      attempted: batch.length,
      accepted: response.accepted.length,
      rejected: response.rejected.length,
      remaining: await countPending(this.db),
    };
  }

  /**
   * One pass over pending outbox_media: upload-url -> PUT bytes -> confirm
   * -> mark uploaded, per docs/SYNC_PROTOCOL.md step 4. Each row is three
   * network calls; a crash or failure between them just leaves the row
   * pending for the next pass — never marked uploaded, never deleted
   * locally. A no-op if this worker wasn't given a mediaTransport.
   */
  async runMediaOnce(): Promise<RunMediaOnceResult> {
    if (!this.mediaTransport) {
      return { attempted: 0, uploaded: 0, failed: 0 };
    }

    const pending = await getPendingMedia(this.db, this.mediaBatchSize);
    let uploaded = 0;
    let failed = 0;

    for (const media of pending) {
      try {
        const uploadUrl = await this.mediaTransport.getUploadUrl(media.client_uuid);
        await this.mediaTransport.uploadBytes(uploadUrl, media.local_path);
        const { remotePath } = await this.mediaTransport.confirmUpload(media.client_uuid);
        await markMediaUploaded(this.db, media.client_uuid, remotePath, this.now());
        uploaded += 1;
      } catch {
        failed += 1;
      }
    }

    return { attempted: pending.length, uploaded, failed };
  }

  /**
   * Drains the outbox: calls `runOnce` until nothing syncable remains.
   * Backlog beyond one batch loops immediately (not a failure); transport
   * failures back off per docs/SYNC_PROTOCOL.md (1s, 2s, 4s ... cap 5 min,
   * jittered) before the next attempt. Also drains pending media once per
   * iteration — media failures don't affect the event backoff schedule,
   * they're just retried on the next call.
   */
  async drain(opts: { maxAttempts?: number } = {}): Promise<void> {
    const maxAttempts = opts.maxAttempts ?? Infinity;
    let consecutiveFailures = 0;

    for (let iterations = 0; iterations < maxAttempts; iterations++) {
      const result = await this.runOnce();
      await this.runMediaOnce();

      if (result.transportError) {
        await this.sleep(computeBackoffDelayMs(consecutiveFailures));
        consecutiveFailures += 1;
        continue;
      }

      consecutiveFailures = 0;
      if (result.remaining === 0) return;
    }
  }
}
