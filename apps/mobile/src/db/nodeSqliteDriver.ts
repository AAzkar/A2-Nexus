import Database from "better-sqlite3";
import type { OutboxDb, RunResult } from "./types";

/**
 * Test-only driver. expo-sqlite's native module doesn't load under plain
 * Node/vitest, so outbox and sync-worker tests run against a real
 * better-sqlite3 file instead of a mock — including app-kill-recovery tests,
 * which open a second connection against the same file to simulate a
 * relaunch. better-sqlite3 itself is synchronous; this wraps it in the same
 * async surface `OutboxDb` exposes so outbox/sync code is driver-agnostic.
 */
export function openNodeSqliteDriver(path: string): OutboxDb {
  const db = new Database(path);
  db.pragma("journal_mode = WAL");

  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params = []): Promise<RunResult> {
      const info = db.prepare(sql).run(...(params as never[]));
      return { changes: info.changes };
    },
    async getAll<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
    async getFirst<T>(sql: string, params: unknown[] = []) {
      const row = db.prepare(sql).get(...(params as never[])) as T | undefined;
      return row ?? null;
    },
    async withTransaction(fn) {
      db.exec("BEGIN");
      try {
        await fn();
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
    async close() {
      db.close();
    },
  };
}
