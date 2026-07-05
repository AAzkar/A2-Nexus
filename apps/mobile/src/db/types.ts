/**
 * Minimal SQLite driver surface the outbox depends on. Two implementations:
 * `expoDriver.ts` (real device storage, expo-sqlite) and `nodeSqliteDriver.ts`
 * (better-sqlite3, used only under vitest since expo-sqlite's native module
 * can't load outside the app runtime). Keeping this surface narrow is what
 * lets outbox/sync tests exercise a real SQLite file instead of a mock.
 */

export interface RunResult {
  changes: number;
}

export interface OutboxDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: unknown[]): Promise<RunResult>;
  getAll<T>(sql: string, params?: unknown[]): Promise<T[]>;
  getFirst<T>(sql: string, params?: unknown[]): Promise<T | null>;
  /** Runs `fn` inside a single transaction; rolls back if `fn` throws. */
  withTransaction(fn: () => Promise<void>): Promise<void>;
  close(): Promise<void>;
}
