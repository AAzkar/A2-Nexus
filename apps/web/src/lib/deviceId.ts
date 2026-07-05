const STORAGE_KEY = "a2nexus_device_id";

/**
 * Stable per-browser id used as `SyncBatchRequest.device_id`. Not an
 * identity/auth mechanism (the Supabase session already provides that) —
 * purely a diagnostic label so a rejected/misbehaving batch can be traced
 * back to a browser during support.
 */
export function getDeviceId(): string {
  const existing = window.localStorage.getItem(STORAGE_KEY);
  if (existing) return existing;

  const id = crypto.randomUUID();
  window.localStorage.setItem(STORAGE_KEY, id);
  return id;
}
