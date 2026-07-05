import type { SupabaseClient } from "@supabase/supabase-js";

export interface ActiveShift {
  shiftId: string;
  completedTaskIds: Set<string>;
  notes: string[];
  /** task_id -> number of photos captured against it (untagged photos use "" as the key). */
  photoCountByTask: Map<string, number>;
}

/**
 * Finds the cleaner's own in-progress shift at this site, if any. RLS
 * (`shifts_select` in supabase/migrations/003_shift_events.sql) already
 * scopes results to shifts this cleaner owns.
 */
async function findActiveShiftId(
  supabase: SupabaseClient,
  siteId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("shifts")
    .select("id")
    .eq("site_id", siteId)
    .is("clock_out_at", null)
    .is("deleted_at", null)
    .order("clock_in_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw error;
  return data?.id ?? null;
}

/**
 * Rebuilds "what's the state of the current shift" by folding its event
 * stream — ported from apps/mobile/src/state/shiftState.ts's
 * `loadActiveShift`, per docs/SYNC_PROTOCOL.md ("state is derived by folding
 * the event stream, both on device and on server"). Fed by `shift_events`
 * rows instead of the mobile app's local SQLite outbox.
 */
export async function loadActiveShift(
  supabase: SupabaseClient,
  siteId: string,
): Promise<ActiveShift | null> {
  const shiftId = await findActiveShiftId(supabase, siteId);
  if (!shiftId) return null;

  const { data: events, error } = await supabase
    .from("shift_events")
    .select("event_type, payload")
    .eq("shift_id", shiftId)
    .order("occurred_at", { ascending: true });
  if (error) throw error;

  const completedTaskIds = new Set<string>();
  const notes: string[] = [];
  const photoCountByTask = new Map<string, number>();

  for (const event of events ?? []) {
    const payload = event.payload as Record<string, unknown>;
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

  return { shiftId, completedTaskIds, notes, photoCountByTask };
}
