import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openNodeSqliteDriver } from "../src/db/nodeSqliteDriver";
import { migrate } from "../src/db/migrate";
import { writeEvent } from "../src/outbox/writer";
import { getPendingBatch, countPending } from "../src/outbox/repository";
import { SyncWorker } from "../src/sync/worker";
import { FakeServerTransport } from "./fakeTransport";

// Spike checklist item: "Kill app mid-shift -> reopen -> outbox intact,
// shift resumes." Uses a real on-disk SQLite file and simulates the "kill"
// by abruptly closing one connection and opening a fresh one against the
// same path, the way a relaunched app would.
describe("app-kill recovery", () => {
  function tempDbPath(): string {
    const dir = mkdtempSync(join(tmpdir(), "a2nexus-outbox-"));
    return join(dir, "outbox.db");
  }

  it("events written before a kill survive and still sync after relaunch", async () => {
    const path = tempDbPath();

    const beforeKill = openNodeSqliteDriver(path);
    await migrate(beforeKill);
    await writeEvent(
      beforeKill,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );
    await writeEvent(
      beforeKill,
      {
        shiftClientUuid: "shift-1",
        eventType: "task_completed",
        payload: { task_id: "task-1" },
      },
      randomUUID,
    );

    expect(await countPending(beforeKill)).toBe(2);
    // No clean shutdown hook — the process just disappears.
    await beforeKill.close();

    const afterRelaunch = openNodeSqliteDriver(path);
    await migrate(afterRelaunch); // CREATE TABLE IF NOT EXISTS, safe to re-run

    const pending = await getPendingBatch(afterRelaunch);
    expect(pending).toHaveLength(2);
    expect(pending.map((r) => r.event_type).sort()).toEqual([
      "clock_in",
      "task_completed",
    ]);

    const transport = new FakeServerTransport();
    const worker = new SyncWorker({
      db: afterRelaunch,
      transport,
      deviceId: "device-1",
    });
    const result = await worker.runOnce();

    expect(result.accepted).toBe(2);
    expect(await countPending(afterRelaunch)).toBe(0);
    expect(transport.serverRows.size).toBe(2);
  });

  it("a write that never committed before the kill leaves no partial row", async () => {
    const path = tempDbPath();

    const beforeKill = openNodeSqliteDriver(path);
    await migrate(beforeKill);
    await beforeKill.exec("BEGIN");
    await beforeKill.run(
      `INSERT INTO outbox_events (client_event_id, shift_client_uuid, event_type, payload, occurred_at)
       VALUES (?, 'shift-1', 'clock_in', '{}', ?)`,
      [randomUUID(), new Date().toISOString()],
    );
    // Killed before COMMIT — SQLite rolls back the open transaction.
    await beforeKill.close();

    const afterRelaunch = openNodeSqliteDriver(path);
    await migrate(afterRelaunch);
    expect(await countPending(afterRelaunch)).toBe(0);
  });

  it("a mid-sync kill is safe: the un-acked event is simply retried on relaunch", async () => {
    const path = tempDbPath();
    const transport = new FakeServerTransport();

    const beforeKill = openNodeSqliteDriver(path);
    await migrate(beforeKill);
    await writeEvent(
      beforeKill,
      { shiftClientUuid: "shift-1", eventType: "clock_out", payload: { manual: false } },
      randomUUID,
    );

    // Simulate the request having reached the server, but the app being
    // killed before it could apply the ack locally.
    const batch = await getPendingBatch(beforeKill);
    await transport.postEvents({
      device_id: "device-1",
      events: batch.map((r) => ({
        client_event_id: r.client_event_id,
        shift_client_uuid: r.shift_client_uuid,
        event_type: r.event_type,
        payload: JSON.parse(r.payload),
        occurred_at: r.occurred_at,
      })),
    });
    await beforeKill.close(); // killed before markSynced ran

    expect(transport.serverRows.size).toBe(1);

    const afterRelaunch = openNodeSqliteDriver(path);
    await migrate(afterRelaunch);
    // Still shows as pending locally — that's expected and safe.
    expect(await countPending(afterRelaunch)).toBe(1);

    const worker = new SyncWorker({
      db: afterRelaunch,
      transport,
      deviceId: "device-1",
    });
    const result = await worker.runOnce();

    expect(result.accepted).toBe(1);
    expect(await countPending(afterRelaunch)).toBe(0);
    // The replayed delivery didn't create a second server-side row.
    expect(transport.serverRows.size).toBe(1);
  });
});
