import * as SQLite from "expo-sqlite";
import type { OutboxDb, RunResult } from "./types";

/** Real device storage driver, backed by expo-sqlite. */
export async function openExpoDriver(databaseName: string): Promise<OutboxDb> {
  const db = await SQLite.openDatabaseAsync(databaseName);
  await db.execAsync("PRAGMA journal_mode = WAL;");

  return {
    async exec(sql) {
      await db.execAsync(sql);
    },
    async run(sql, params = []): Promise<RunResult> {
      const result = await db.runAsync(sql, params as SQLite.SQLiteBindParams);
      return { changes: result.changes };
    },
    async getAll<T>(sql: string, params: unknown[] = []) {
      return db.getAllAsync<T>(sql, params as SQLite.SQLiteBindParams);
    },
    async getFirst<T>(sql: string, params: unknown[] = []) {
      const row = await db.getFirstAsync<T>(sql, params as SQLite.SQLiteBindParams);
      return row ?? null;
    },
    async withTransaction(fn) {
      await db.withTransactionAsync(fn);
    },
    async close() {
      await db.closeAsync();
    },
  };
}
