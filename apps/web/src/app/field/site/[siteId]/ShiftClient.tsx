"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { SyncEventInput, OutboxEventType } from "@a2nexus/shared";
import { createClient } from "../../../../lib/supabase/client";
import { postEvent } from "../../../../lib/sync/eventClient";
import { uploadEvidencePhoto } from "../../../../lib/sync/mediaClient";
import { loadActiveShift, type ActiveShift } from "../../state/shiftState";
import { CHECKLIST_TASKS } from "../../state/checklistData";

interface Site {
  id: string;
  name: string;
  address: string;
}

function buildEvent<T extends OutboxEventType>(
  shiftId: string,
  eventType: T,
  payload: SyncEventInput<T>["payload"],
): SyncEventInput<T> {
  return {
    client_event_id: crypto.randomUUID(),
    shift_client_uuid: shiftId,
    event_type: eventType,
    payload,
    occurred_at: new Date().toISOString(),
  };
}

export function ShiftClient({ site }: { site: Site }) {
  const supabase = createClient();
  const [activeShift, setActiveShift] = useState<ActiveShift | null>(null);
  const [loading, setLoading] = useState(true);
  const [noteText, setNoteText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [capturingTaskId, setCapturingTaskId] = useState<string | null>(null);
  const pendingTaskIdRef = useRef<string | undefined>(undefined);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Whether *this* clock-in happened in the current browser tab, vs. being
  // resumed from a previous session — drives the manual/automatic clock_out
  // flag per docs/SYNC_PROTOCOL.md's "Clock-in/out edge cases".
  const [clockedInThisSession, setClockedInThisSession] = useState(false);

  const refresh = useCallback(async () => {
    const shift = await loadActiveShift(supabase, site.id);
    setActiveShift(shift);
    setLoading(false);
  }, [supabase, site.id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function withErrorHandling(fn: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }

  async function handleClockIn() {
    await withErrorHandling(async () => {
      const shiftId = crypto.randomUUID();
      await postEvent(buildEvent(shiftId, "clock_in", { site_id: site.id }));
      setClockedInThisSession(true);
      await refresh();
    });
  }

  async function toggleTask(taskId: string, currentlyDone: boolean) {
    if (!activeShift) return;
    await withErrorHandling(async () => {
      await postEvent(
        buildEvent(
          activeShift.shiftId,
          currentlyDone ? "task_uncompleted" : "task_completed",
          { task_id: taskId },
        ),
      );
      await refresh();
    });
  }

  function handleCapturePhotoClick(taskId: string) {
    pendingTaskIdRef.current = taskId;
    fileInputRef.current?.click();
  }

  async function handleFileSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const taskId = pendingTaskIdRef.current;
    e.target.value = ""; // allow re-selecting the same file next time
    if (!file || !activeShift) return;

    setCapturingTaskId(taskId ?? "");
    await withErrorHandling(async () => {
      const { mediaClientUuid } = await uploadEvidencePhoto({
        shiftClientUuid: activeShift.shiftId,
        taskId,
        file,
      });
      await postEvent(
        buildEvent(activeShift.shiftId, "photo_captured", {
          task_id: taskId,
          media_client_uuid: mediaClientUuid,
        }),
      );
      await refresh();
    });
    setCapturingTaskId(null);
  }

  async function handleAddNote() {
    if (!activeShift || noteText.trim().length === 0) return;
    await withErrorHandling(async () => {
      await postEvent(
        buildEvent(activeShift.shiftId, "note_added", {
          text: noteText.trim(),
        }),
      );
      setNoteText("");
      await refresh();
    });
  }

  async function handleClockOut() {
    if (!activeShift) return;
    await withErrorHandling(async () => {
      await postEvent(
        buildEvent(activeShift.shiftId, "clock_out", {
          manual: !clockedInThisSession,
        }),
      );
      setClockedInThisSession(false);
      await refresh();
    });
  }

  if (loading) {
    return <div style={styles.centered}>Loading…</div>;
  }

  return (
    <div style={styles.container}>
      <Link href="/field" style={styles.backButton}>
        ‹ Sites
      </Link>

      {error && <p style={styles.errorNotice}>{error}</p>}

      {!activeShift ? (
        <>
          <h1 style={styles.siteName}>{site.name}</h1>
          <p style={styles.siteAddress}>{site.address}</p>
          <button
            style={styles.primaryButton}
            onClick={handleClockIn}
            disabled={busy}
          >
            Clock in
          </button>
        </>
      ) : (
        <>
          <h1 style={styles.siteName}>{site.name}</h1>
          {!clockedInThisSession && (
            <p style={styles.resumedNotice}>
              Resumed a shift from earlier. If it already ended, clock out
              below — it will be flagged as a manual clock-out for review.
            </p>
          )}

          <h2 style={styles.sectionHeader}>Checklist</h2>
          {CHECKLIST_TASKS.map((task) => {
            const done = activeShift.completedTaskIds.has(task.id);
            const photoCount = activeShift.photoCountByTask.get(task.id) ?? 0;
            return (
              <div key={task.id} style={styles.taskRow}>
                <button
                  style={styles.taskRowMain}
                  onClick={() => toggleTask(task.id, done)}
                  disabled={busy}
                >
                  <span
                    style={{
                      ...styles.checkbox,
                      ...(done ? styles.checkboxDone : {}),
                    }}
                  >
                    {done && "✓"}
                  </span>
                  <span
                    style={{
                      ...styles.taskLabel,
                      ...(done ? styles.taskLabelDone : {}),
                    }}
                  >
                    {task.label}
                  </span>
                </button>
                <button
                  style={styles.photoButton}
                  onClick={() => handleCapturePhotoClick(task.id)}
                  disabled={capturingTaskId === task.id}
                >
                  {capturingTaskId === task.id
                    ? "…"
                    : photoCount > 0
                      ? `📷 ${photoCount}`
                      : "📷"}
                </button>
              </div>
            );
          })}

          <h2 style={styles.sectionHeader}>Notes</h2>
          {activeShift.notes.map((note, i) => (
            <p key={i} style={styles.noteText}>
              • {note}
            </p>
          ))}
          <div style={styles.noteInputRow}>
            <input
              style={styles.noteInput}
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Add a note"
            />
            <button
              style={styles.secondaryButton}
              onClick={handleAddNote}
              disabled={busy}
            >
              Add
            </button>
          </div>

          <button
            style={styles.dangerButton}
            onClick={handleClockOut}
            disabled={busy}
          >
            Clock out
          </button>
        </>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileSelected}
        style={{ display: "none" }}
      />
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 16, paddingBottom: 32, maxWidth: 640, margin: "0 auto" },
  centered: { padding: 32, textAlign: "center" },
  backButton: {
    display: "inline-block",
    minHeight: 44,
    lineHeight: "44px",
    marginBottom: 8,
    fontSize: 16,
    color: "#1d4ed8",
    textDecoration: "none",
  },
  errorNotice: {
    fontSize: 14,
    color: "#991b1b",
    background: "#fee2e2",
    padding: 12,
    borderRadius: 8,
    marginBottom: 12,
  },
  siteName: { fontSize: 22, fontWeight: 700, margin: 0 },
  siteAddress: { fontSize: 14, color: "#666", marginTop: 2, marginBottom: 16 },
  resumedNotice: {
    fontSize: 14,
    color: "#92400e",
    background: "#fef3c7",
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
  },
  sectionHeader: { fontSize: 16, fontWeight: 600, marginTop: 16, marginBottom: 8 },
  taskRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  taskRowMain: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    minHeight: 48,
    background: "none",
    border: "none",
    textAlign: "left",
    padding: 0,
    cursor: "pointer",
  },
  photoButton: {
    minWidth: 44,
    minHeight: 44,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    background: "none",
    border: "none",
    fontSize: 16,
    cursor: "pointer",
  },
  checkbox: {
    width: 28,
    height: 28,
    borderRadius: 6,
    border: "2px solid #1d4ed8",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
    flexShrink: 0,
  },
  checkboxDone: { background: "#1d4ed8", color: "white" },
  taskLabel: { fontSize: 16 },
  taskLabelDone: { textDecoration: "line-through", color: "#888" },
  noteText: { fontSize: 14, color: "#333", margin: "0 0 4px" },
  noteInputRow: { display: "flex", alignItems: "center", marginTop: 8, gap: 8 },
  noteInput: {
    flex: 1,
    minHeight: 44,
    border: "1px solid #ccc",
    borderRadius: 8,
    padding: "0 12px",
  },
  secondaryButton: {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: 8,
    background: "#e5e7eb",
    border: "none",
    fontWeight: 600,
    cursor: "pointer",
  },
  primaryButton: {
    minHeight: 48,
    width: "100%",
    borderRadius: 10,
    background: "#1d4ed8",
    color: "white",
    border: "none",
    fontSize: 16,
    fontWeight: 700,
    marginTop: 8,
    cursor: "pointer",
  },
  dangerButton: {
    minHeight: 48,
    width: "100%",
    borderRadius: 10,
    background: "#b91c1c",
    color: "white",
    border: "none",
    fontSize: 16,
    fontWeight: 700,
    marginTop: 24,
    cursor: "pointer",
  },
};
