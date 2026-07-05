import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { openNodeSqliteDriver } from "../src/db/nodeSqliteDriver";
import { migrate } from "../src/db/migrate";
import { writeEvent, writePhotoEvent } from "../src/outbox/writer";
import { getPendingMedia, countPending } from "../src/outbox/repository";
import { SyncWorker } from "../src/sync/worker";
import type { OutboxDb } from "../src/db/types";
import { FakeServerTransport } from "./fakeTransport";
import type { MediaTransport } from "../src/sync/mediaTransport";

describe("photo evidence: writer", () => {
  let db: OutboxDb;

  beforeEach(async () => {
    db = openNodeSqliteDriver(":memory:");
    await migrate(db);
  });

  it("writes the photo_captured event and its outbox_media row atomically", async () => {
    await writeEvent(
      db,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );

    const eventRow = await writePhotoEvent(
      db,
      {
        shiftClientUuid: "shift-1",
        taskId: "task-1",
        photo: { mediaClientUuid: randomUUID(), localPath: "file:///tmp/a.jpg", bytes: 12345 },
      },
      randomUUID,
    );

    const events = await db.getAll<{ event_type: string; payload: string }>(
      "SELECT event_type, payload FROM outbox_events WHERE client_event_id = ?",
      [eventRow.client_event_id],
    );
    expect(events).toHaveLength(1);
    expect(events[0]!.event_type).toBe("photo_captured");
    expect(JSON.parse(events[0]!.payload)).toMatchObject({ task_id: "task-1" });

    const media = await db.getAll<{ parent_event_id: string; bytes: number }>(
      "SELECT * FROM outbox_media WHERE parent_event_id = ?",
      [eventRow.client_event_id],
    );
    expect(media).toHaveLength(1);
    expect(media[0]!.bytes).toBe(12345);
  });
});

function fakeMediaTransport(opts: { failConfirm?: boolean } = {}): MediaTransport & {
  confirmedCount: number;
} {
  let confirmedCount = 0;
  return {
    get confirmedCount() {
      return confirmedCount;
    },
    async getUploadUrl(mediaClientUuid) {
      return `fake://${mediaClientUuid}`;
    },
    async uploadBytes() {},
    async confirmUpload(mediaClientUuid) {
      if (opts.failConfirm) throw new Error("simulated confirm failure");
      confirmedCount += 1;
      return { remotePath: `evidence/${mediaClientUuid}.jpg` };
    },
  };
}

describe("photo evidence: sync worker media drain", () => {
  let db: OutboxDb;

  beforeEach(async () => {
    db = openNodeSqliteDriver(":memory:");
    await migrate(db);
    await writeEvent(
      db,
      { shiftClientUuid: "shift-1", eventType: "clock_in", payload: { site_id: "site-1" } },
      randomUUID,
    );
  });

  it("uploads pending media and marks it uploaded", async () => {
    await writePhotoEvent(
      db,
      { shiftClientUuid: "shift-1", photo: { mediaClientUuid: randomUUID(), localPath: "file:///a.jpg", bytes: 1 } },
      randomUUID,
    );
    const media = fakeMediaTransport();
    const worker = new SyncWorker({
      db,
      transport: new FakeServerTransport(),
      deviceId: "device-1",
      mediaTransport: media,
    });

    const result = await worker.runMediaOnce();
    expect(result).toEqual({ attempted: 1, uploaded: 1, failed: 0 });
    expect(await getPendingMedia(db)).toHaveLength(0);
    expect(media.confirmedCount).toBe(1);
  });

  it("leaves media pending (never marked uploaded) if the upload fails", async () => {
    await writePhotoEvent(
      db,
      { shiftClientUuid: "shift-1", photo: { mediaClientUuid: randomUUID(), localPath: "file:///a.jpg", bytes: 1 } },
      randomUUID,
    );
    const media = fakeMediaTransport({ failConfirm: true });
    const worker = new SyncWorker({
      db,
      transport: new FakeServerTransport(),
      deviceId: "device-1",
      mediaTransport: media,
    });

    const result = await worker.runMediaOnce();
    expect(result).toEqual({ attempted: 1, uploaded: 0, failed: 1 });
    expect(await getPendingMedia(db)).toHaveLength(1);
  });

  it("is a no-op when the worker has no mediaTransport configured", async () => {
    await writePhotoEvent(
      db,
      { shiftClientUuid: "shift-1", photo: { mediaClientUuid: randomUUID(), localPath: "file:///a.jpg", bytes: 1 } },
      randomUUID,
    );
    const worker = new SyncWorker({ db, transport: new FakeServerTransport(), deviceId: "device-1" });

    const result = await worker.runMediaOnce();
    expect(result).toEqual({ attempted: 0, uploaded: 0, failed: 0 });
    expect(await getPendingMedia(db)).toHaveLength(1);
  });

  it("drain() uploads media alongside events in the same pass", async () => {
    await writePhotoEvent(
      db,
      { shiftClientUuid: "shift-1", photo: { mediaClientUuid: randomUUID(), localPath: "file:///a.jpg", bytes: 1 } },
      randomUUID,
    );
    const media = fakeMediaTransport();
    const worker = new SyncWorker({
      db,
      transport: new FakeServerTransport(),
      deviceId: "device-1",
      mediaTransport: media,
    });

    await worker.drain({ maxAttempts: 5 });

    expect(await countPending(db)).toBe(0);
    expect(await getPendingMedia(db)).toHaveLength(0);
  });
});
