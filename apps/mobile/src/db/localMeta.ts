import type { OutboxDb } from "./types";

/**
 * `local_shift_meta` is app-local UI convenience only — it is never sent
 * over the wire and isn't part of the sync contract in
 * docs/SYNC_PROTOCOL.md. It just remembers which site a shift belongs to,
 * so the UI can resume the right screen after a relaunch. The outbox events
 * themselves remain the only source of truth for what happened.
 */
export interface LocalShiftMeta {
  shift_client_uuid: string;
  site_id: string;
  site_name: string;
}

export async function migrateLocalMeta(db: OutboxDb): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS local_shift_meta (
      shift_client_uuid TEXT PRIMARY KEY,
      site_id           TEXT NOT NULL,
      site_name         TEXT NOT NULL
    );
  `);
}

export async function recordShiftSite(
  db: OutboxDb,
  meta: LocalShiftMeta,
): Promise<void> {
  await db.run(
    `INSERT OR REPLACE INTO local_shift_meta (shift_client_uuid, site_id, site_name) VALUES (?, ?, ?)`,
    [meta.shift_client_uuid, meta.site_id, meta.site_name],
  );
}

export async function getShiftSite(
  db: OutboxDb,
  shiftClientUuid: string,
): Promise<LocalShiftMeta | null> {
  return db.getFirst<LocalShiftMeta>(
    `SELECT * FROM local_shift_meta WHERE shift_client_uuid = ?`,
    [shiftClientUuid],
  );
}
