import { useCallback, useEffect, useState } from "react";
import type { OutboxDb } from "../db/types";
import { countPending } from "../outbox/repository";
import { SyncWorker } from "../sync/worker";
import { createMockDevTransport } from "../sync/mockDevTransport";

// Module-level so the "server" state persists across screens for one app session.
const devTransport = createMockDevTransport();

export function useSyncStatus(db: OutboxDb | null, deviceId: string) {
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refresh = useCallback(async () => {
    if (!db) return;
    setPending(await countPending(db));
  }, [db]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const syncNow = useCallback(async () => {
    if (!db) return;
    setSyncing(true);
    try {
      const worker = new SyncWorker({ db, transport: devTransport, deviceId });
      await worker.drain({ maxAttempts: 5 });
    } finally {
      setSyncing(false);
      await refresh();
    }
  }, [db, deviceId, refresh]);

  return { pending, syncing, syncNow, refresh };
}
