/**
 * Retry backoff per docs/SYNC_PROTOCOL.md "Sync worker" section:
 * 1s, 2s, 4s ... capped at 5 minutes, jittered.
 */

export interface BackoffOptions {
  baseMs?: number;
  capMs?: number;
  /** Fraction of the nominal delay to randomize by either side, e.g. 0.2 = +/-20%. */
  jitterRatio?: number;
}

export const DEFAULT_BACKOFF: Required<BackoffOptions> = {
  baseMs: 1000,
  capMs: 5 * 60 * 1000,
  jitterRatio: 0.2,
};

/** attempt is 0-indexed: the delay to wait before the (attempt+1)th retry. */
export function computeBackoffDelayMs(
  attempt: number,
  opts: BackoffOptions = {},
): number {
  if (attempt < 0) {
    throw new RangeError("attempt must be >= 0");
  }
  const { baseMs, capMs, jitterRatio } = { ...DEFAULT_BACKOFF, ...opts };
  const nominal = Math.min(capMs, baseMs * 2 ** attempt);
  const jitter = nominal * jitterRatio;
  const delay = nominal - jitter + Math.random() * jitter * 2;
  return Math.round(Math.min(capMs, Math.max(0, delay)));
}
