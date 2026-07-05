import * as Crypto from "expo-crypto";
import { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { recordShiftSite } from "../db/localMeta";
import type { OutboxDb } from "../db/types";
import { writeEvent, writePhotoEvent } from "../outbox/writer";
import { capturePhoto } from "../media/capture";
import { CHECKLIST_TASKS, type Site } from "../state/siteData";
import { loadActiveShift, type ActiveShift } from "../state/shiftState";

export function ShiftScreen({
  db,
  site,
  onBack,
  onEventWritten,
}: {
  db: OutboxDb;
  site: Site;
  onBack: () => void;
  onEventWritten: () => void;
}) {
  const [activeShift, setActiveShift] = useState<ActiveShift | null>(null);
  const [loading, setLoading] = useState(true);
  const [noteText, setNoteText] = useState("");
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [capturingTaskId, setCapturingTaskId] = useState<string | null>(null);
  // Whether *this* clock-in happened in the current app session, vs. being
  // resumed from a previous one. Drives the manual/automatic clock_out flag
  // per docs/SYNC_PROTOCOL.md's "Clock-in/out edge cases".
  const [clockedInThisSession, setClockedInThisSession] = useState(false);

  const refresh = useCallback(async () => {
    const shift = await loadActiveShift(db);
    setActiveShift(shift);
    setLoading(false);
  }, [db]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  async function handleClockIn() {
    const shiftClientUuid = Crypto.randomUUID();
    await writeEvent(
      db,
      { shiftClientUuid, eventType: "clock_in", payload: { site_id: site.id } },
      () => Crypto.randomUUID(),
    );
    await recordShiftSite(db, {
      shift_client_uuid: shiftClientUuid,
      site_id: site.id,
      site_name: site.name,
    });
    setClockedInThisSession(true);
    onEventWritten();
    await refresh();
  }

  async function toggleTask(taskId: string, currentlyDone: boolean) {
    if (!activeShift) return;
    await writeEvent(
      db,
      {
        shiftClientUuid: activeShift.shiftClientUuid,
        eventType: currentlyDone ? "task_uncompleted" : "task_completed",
        payload: { task_id: taskId },
      },
      () => Crypto.randomUUID(),
    );
    onEventWritten();
    await refresh();
  }

  async function handleCapturePhoto(taskId: string) {
    if (!activeShift) return;
    setCaptureError(null);
    setCapturingTaskId(taskId);
    try {
      const photo = await capturePhoto();
      if (!photo) return; // user cancelled
      await writePhotoEvent(
        db,
        { shiftClientUuid: activeShift.shiftClientUuid, taskId, photo },
        () => Crypto.randomUUID(),
      );
      onEventWritten();
      await refresh();
    } catch (err) {
      setCaptureError(err instanceof Error ? err.message : "Could not capture photo");
    } finally {
      setCapturingTaskId(null);
    }
  }

  async function handleAddNote() {
    if (!activeShift || noteText.trim().length === 0) return;
    await writeEvent(
      db,
      {
        shiftClientUuid: activeShift.shiftClientUuid,
        eventType: "note_added",
        payload: { text: noteText.trim() },
      },
      () => Crypto.randomUUID(),
    );
    setNoteText("");
    onEventWritten();
    await refresh();
  }

  async function handleClockOut() {
    if (!activeShift) return;
    await writeEvent(
      db,
      {
        shiftClientUuid: activeShift.shiftClientUuid,
        eventType: "clock_out",
        payload: { manual: !clockedInThisSession },
      },
      () => Crypto.randomUUID(),
    );
    setClockedInThisSession(false);
    onEventWritten();
    await refresh();
  }

  if (loading) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator />
      </View>
    );
  }

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Pressable onPress={onBack} hitSlop={8} style={styles.backButton}>
        <Text style={styles.backButtonText}>‹ Sites</Text>
      </Pressable>

      {!activeShift ? (
        <>
          <Text style={styles.siteName}>{site.name}</Text>
          <Text style={styles.siteAddress}>{site.address}</Text>
          <Pressable style={styles.primaryButton} onPress={handleClockIn} hitSlop={8}>
            <Text style={styles.primaryButtonText}>Clock in</Text>
          </Pressable>
        </>
      ) : (
        <>
          <Text style={styles.siteName}>{activeShift.siteName}</Text>
          {!clockedInThisSession && (
            <Text style={styles.resumedNotice}>
              Resumed a shift from earlier. If it already ended, clock out
              below — it will be flagged as a manual clock-out for review.
            </Text>
          )}

          <Text style={styles.sectionHeader}>Checklist</Text>
          {captureError && <Text style={styles.errorNotice}>{captureError}</Text>}
          {CHECKLIST_TASKS.map((task) => {
            const done = activeShift.completedTaskIds.has(task.id);
            const photoCount = activeShift.photoCountByTask.get(task.id) ?? 0;
            return (
              <View key={task.id} style={styles.taskRow}>
                <Pressable
                  style={styles.taskRowMain}
                  onPress={() => toggleTask(task.id, done)}
                  hitSlop={8}
                >
                  <View style={[styles.checkbox, done && styles.checkboxDone]}>
                    {done && <Text style={styles.checkmark}>✓</Text>}
                  </View>
                  <Text style={[styles.taskLabel, done && styles.taskLabelDone]}>
                    {task.label}
                  </Text>
                </Pressable>
                <Pressable
                  style={styles.photoButton}
                  onPress={() => handleCapturePhoto(task.id)}
                  disabled={capturingTaskId === task.id}
                  hitSlop={8}
                >
                  <Text style={styles.photoButtonText}>
                    {capturingTaskId === task.id ? "…" : photoCount > 0 ? `📷 ${photoCount}` : "📷"}
                  </Text>
                </Pressable>
              </View>
            );
          })}

          <Text style={styles.sectionHeader}>Notes</Text>
          {activeShift.notes.map((note, i) => (
            <Text key={i} style={styles.noteText}>
              • {note}
            </Text>
          ))}
          <View style={styles.noteInputRow}>
            <TextInput
              style={styles.noteInput}
              value={noteText}
              onChangeText={setNoteText}
              placeholder="Add a note"
            />
            <Pressable style={styles.secondaryButton} onPress={handleAddNote} hitSlop={8}>
              <Text style={styles.secondaryButtonText}>Add</Text>
            </Pressable>
          </View>

          <Pressable style={styles.dangerButton} onPress={handleClockOut} hitSlop={8}>
            <Text style={styles.primaryButtonText}>Clock out</Text>
          </Pressable>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
    paddingBottom: 32,
  },
  centered: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  backButton: {
    minHeight: 44,
    justifyContent: "center",
    marginBottom: 8,
  },
  backButtonText: {
    fontSize: 16,
    color: "#1d4ed8",
  },
  siteName: {
    fontSize: 22,
    fontWeight: "700",
  },
  siteAddress: {
    fontSize: 14,
    color: "#666",
    marginTop: 2,
    marginBottom: 16,
  },
  resumedNotice: {
    fontSize: 14,
    color: "#92400e",
    backgroundColor: "#fef3c7",
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
  },
  sectionHeader: {
    fontSize: 16,
    fontWeight: "600",
    marginTop: 16,
    marginBottom: 8,
  },
  taskRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  taskRowMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minHeight: 48,
  },
  photoButton: {
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 8,
  },
  photoButtonText: {
    fontSize: 16,
  },
  errorNotice: {
    fontSize: 14,
    color: "#991b1b",
    backgroundColor: "#fee2e2",
    padding: 12,
    borderRadius: 8,
    marginBottom: 12,
  },
  checkbox: {
    width: 28,
    height: 28,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: "#1d4ed8",
    alignItems: "center",
    justifyContent: "center",
    marginRight: 12,
  },
  checkboxDone: {
    backgroundColor: "#1d4ed8",
  },
  checkmark: {
    color: "white",
    fontWeight: "700",
  },
  taskLabel: {
    fontSize: 16,
  },
  taskLabelDone: {
    textDecorationLine: "line-through",
    color: "#888",
  },
  noteText: {
    fontSize: 14,
    color: "#333",
    marginBottom: 4,
  },
  noteInputRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 8,
  },
  noteInput: {
    flex: 1,
    minHeight: 44,
    borderWidth: 1,
    borderColor: "#ccc",
    borderRadius: 8,
    paddingHorizontal: 12,
    marginRight: 8,
  },
  secondaryButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: "#e5e7eb",
  },
  secondaryButtonText: {
    fontWeight: "600",
  },
  primaryButton: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 10,
    backgroundColor: "#1d4ed8",
    marginTop: 8,
  },
  primaryButtonText: {
    color: "white",
    fontSize: 16,
    fontWeight: "700",
  },
  dangerButton: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 10,
    backgroundColor: "#b91c1c",
    marginTop: 24,
  },
});
