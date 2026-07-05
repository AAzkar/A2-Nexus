import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openNodeSqliteDriver } from "../src/db/nodeSqliteDriver";
import { migrate } from "../src/db/migrate";
import { writeEvent } from "../src/outbox/writer";
import { countPending } from "../src/outbox/repository";
import { SyncWorker } from "../src/sync/worker";
import type { OutboxDb } from "../src/db/types";
import { FakeServerTransport } from "./fakeTransport";

describe("SyncWorker retry/backoff", () => {
  let db: OutboxDb;

  beforeEach(async () => {
    db = openNodeSqliteDriver(":memory:");
    await migrate(db);
  });

  it("retries transport failures with backoff and eventually drains", async () => {
    const transport = new FakeServerTransport();
    transport.failNextCalls = 2; // fails twice, succeeds on the 3rd attempt

    await writeEvent(
      db,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );

    const delays: number[] = [];
    const worker = new SyncWorker({
      db,
      transport,
      deviceId: "device-1",
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await worker.drain({ maxAttempts: 10 });

    expect(await countPending(db)).toBe(0);
    expect(transport.serverRows.size).toBe(1);
    expect(delays).toHaveLength(2);
    // Backoff grows between the two waits (1s-ish then 2s-ish, jittered).
    expect(delays[1]).toBeGreaterThan(delays[0]! * 1.2);
  });

  it("loops immediately (no backoff) to drain a backlog bigger than one batch", async () => {
    const transport = new FakeServerTransport();
    for (let i = 0; i < 5; i++) {
      await writeEvent(
        db,
        { shiftClientUuid: "shift-1", eventType: "note_added", payload: { text: `n${i}` } },
        randomUUID,
      );
    }

    const delays: number[] = [];
    const worker = new SyncWorker({
      db,
      transport,
      deviceId: "device-1",
      batchSize: 2,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    await worker.drain({ maxAttempts: 10 });

    expect(await countPending(db)).toBe(0);
    expect(transport.serverRows.size).toBe(5);
    expect(delays).toHaveLength(0); // backlog isn't a failure, no backoff needed
  });
});
