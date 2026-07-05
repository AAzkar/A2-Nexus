import type { OutboxDb } from "../db/types";
import { getShiftSite } from "../db/localMeta";
import {
  findActiveShiftClientUuid,
  getEventsForShift,
} from "../outbox/repository";

export interface ActiveShift {
  shiftClientUuid: string;
  siteId: string;
  siteName: string;
  completedTaskIds: Set<string>;
  notes: string[];
  /** task_id -> number of photos captured against it (untagged photos use "" as the key). */
  photoCountByTask: Map<string, number>;
}

/**
 * Rebuilds "what's the state of the current shift" by folding its event
 * stream, per docs/SYNC_PROTOCOL.md ("state is derived by folding the event
 * stream, both on device and on server") — there is no separate mutable
 * "current shift" record to fall out of sync with the outbox.
 */
export async function loadActiveShift(
  db: OutboxDb,
): Promise<ActiveShift | null> {
  const shiftClientUuid = await findActiveShiftClientUuid(db);
  if (!shiftClientUuid) return null;

  const [meta, events] = await Promise.all([
    getShiftSite(db, shiftClientUuid),
    getEventsForShift(db, shiftClientUuid),
  ]);

  const completedTaskIds = new Set<string>();
  const notes: string[] = [];
  const photoCountByTask = new Map<string, number>();

  for (const event of events) {
    const payload = JSON.parse(event.payload) as Record<string, unknown>;
    if (event.event_type === "task_completed") {
      completedTaskIds.add(payload.task_id as string);
    } else if (event.event_type === "task_uncompleted") {
      completedTaskIds.delete(payload.task_id as string);
    } else if (event.event_type === "note_added") {
      notes.push(payload.text as string);
    } else if (event.event_type === "photo_captured") {
      const taskId = (payload.task_id as string | undefined) ?? "";
      photoCountByTask.set(taskId, (photoCountByTask.get(taskId) ?? 0) + 1);
    }
  }

  return {
    shiftClientUuid,
    siteId: meta?.site_id ?? "unknown",
    siteName: meta?.site_name ?? "Unknown site",
    completedTaskIds,
    notes,
    photoCountByTask,
  };
}
