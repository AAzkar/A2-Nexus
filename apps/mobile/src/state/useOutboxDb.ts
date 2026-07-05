import { useEffect, useState } from "react";
import { openExpoDriver } from "../db/expoDriver";
import { migrate } from "../db/migrate";
import { migrateLocalMeta } from "../db/localMeta";
import type { OutboxDb } from "../db/types";

/** Opens the on-device outbox once and runs migrations before first use. */
export function useOutboxDb(): OutboxDb | null {
  const [db, setDb] = useState<OutboxDb | null>(null);

  useEffect(() => {
    let cancelled = false;

    (async () => {
      const driver = await openExpoDriver("a2nexus-field-app.db");
      await migrate(driver);
      await migrateLocalMeta(driver);
      if (!cancelled) setDb(driver);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return db;
}
