import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openNodeSqliteDriver } from "../src/db/nodeSqliteDriver";
import { migrate } from "../src/db/migrate";
import { writeEvent } from "../src/outbox/writer";
import { getPendingBatch, countPending } from "../src/outbox/repository";
import { SyncWorker } from "../src/sync/worker";
import type { OutboxDb } from "../src/db/types";
import { FakeServerTransport } from "./fakeTransport";

// Spike checklist item: "Duplicate delivery (replay same batch) -> no
// double rows server-side."
describe("idempotency", () => {
  let db: OutboxDb;

  beforeEach(async () => {
    db = openNodeSqliteDriver(":memory:");
    await migrate(db);
  });

  it("replaying the same batch never duplicates rows on the server", async () => {
    const transport = new FakeServerTransport();

    await writeEvent(
      db,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );
    await writeEvent(
      db,
      {
        shiftClientUuid: "shift-1",
        eventType: "task_completed",
        payload: { task_id: "task-1" },
      },
      randomUUID,
    );

    const batch = await getPendingBatch(db);
    expect(batch).toHaveLength(2);
    const request = {
      device_id: "device-1",
      events: batch.map((r) => ({
        client_event_id: r.client_event_id,
        shift_client_uuid: r.shift_client_uuid,
        event_type: r.event_type,
        payload: JSON.parse(r.payload),
        occurred_at: r.occurred_at,
      })),
    };

    // First delivery.
    const first = await transport.postEvents(request);
    expect(first.accepted).toHaveLength(2);
    expect(transport.serverRows.size).toBe(2);

    // Client never saw the ack (e.g. connection dropped) and replays the
    // identical batch.
    const replay = await transport.postEvents(request);
    expect(replay.accepted.sort()).toEqual(first.accepted.sort());
    expect(transport.serverRows.size).toBe(2); // still 2, not 4

    // Now the worker applies whichever response actually arrived; the
    // outbox should end up fully synced with no local duplication either.
    const worker = new SyncWorker({ db, transport, deviceId: "device-1" });
    const result = await worker.runOnce();
    expect(result.accepted).toBe(2);
    expect(await countPending(db)).toBe(0);

    const allRows = await db.getAll<{ n: number }>(
      "SELECT COUNT(*) as n FROM outbox_events",
    );
    expect(allRows[0]?.n).toBe(2);
  });

  it("re-running the worker after a full sync is a no-op", async () => {
    const transport = new FakeServerTransport();
    await writeEvent(
      db,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );

    const worker = new SyncWorker({ db, transport, deviceId: "device-1" });
    const first = await worker.runOnce();
    expect(first.accepted).toBe(1);

    const second = await worker.runOnce();
    expect(second.attempted).toBe(0);
    expect(transport.requestLog).toHaveLength(1); // second runOnce didn't POST at all
  });

  it("the outbox itself refuses to store two rows under the same client_event_id", async () => {
    const id = randomUUID();
    await db.run(
      `INSERT INTO outbox_events (client_event_id, shift_client_uuid, event_type, payload, occurred_at)
       VALUES (?, 'shift-1', 'clock_in', '{}', ?)`,
      [id, new Date().toISOString()],
    );

    await expect(
      db.run(
        `INSERT INTO outbox_events (client_event_id, shift_client_uuid, event_type, payload, occurred_at)
         VALUES (?, 'shift-1', 'clock_in', '{}', ?)`,
        [id, new Date().toISOString()],
      ),
    ).rejects.toThrow();

    const rows = await db.getAll("SELECT * FROM outbox_events WHERE client_event_id = ?", [id]);
    expect(rows).toHaveLength(1);
  });
});
