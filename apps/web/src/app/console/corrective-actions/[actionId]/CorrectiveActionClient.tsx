"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CORRECTIVE_ACTION_TRANSITIONS,
  canTransitionCorrectiveAction,
  type CorrectiveActionStatus,
} from "@a2nexus/shared";
import { createClient } from "../../../../lib/supabase/client";
import type { UserRole } from "../../../../lib/auth";

const MANAGEMENT_ROLES: UserRole[] = ["a2_management", "super_admin"];

const STATUS_STYLES: Record<string, React.CSSProperties> = {
  open: { background: "#e5e7eb", color: "#374151" },
  in_progress: { background: "#dbeafe", color: "#1d4ed8" },
  awaiting_verification: { background: "#fef3c7", color: "#92400e" },
  closed: { background: "#dcfce7", color: "#166534" },
};

interface ActionData {
  id: string;
  status: CorrectiveActionStatus;
  siteId: string;
  siteName: string;
  ownerId: string | null;
  dueDate: string | null;
  rootCause: string | null;
  correctiveStep: string | null;
  resolutionEvidenceUrl: string | null;
  auditSubmittedAt: string | null;
  questionText: string;
  questionPoints: number;
  failCriteria: string | null;
}

interface Note {
  id: string;
  body: string;
  internal: boolean;
  createdAt: string;
  authorId: string;
  authorName: string;
}

export function CorrectiveActionClient({
  action,
  notes: initialNotes,
  assignableOwners,
  viewer,
}: {
  action: ActionData;
  notes: Note[];
  assignableOwners: Array<{ userId: string; fullName: string }>;
  viewer: { userId: string; role: UserRole };
}) {
  const supabase = createClient();
  const router = useRouter();

  const [ownerId, setOwnerId] = useState(action.ownerId ?? "");
  const [dueDate, setDueDate] = useState(action.dueDate ?? "");
  const [rootCause, setRootCause] = useState(action.rootCause ?? "");
  const [correctiveStep, setCorrectiveStep] = useState(action.correctiveStep ?? "");
  const [resolutionEvidenceUrl, setResolutionEvidenceUrl] = useState(
    action.resolutionEvidenceUrl ?? "",
  );
  const [notes, setNotes] = useState(initialNotes);
  const [noteBody, setNoteBody] = useState("");
  const [noteInternal, setNoteInternal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isManagement = MANAGEMENT_ROLES.includes(viewer.role);
  const isOwnerOrAssignedCleaner =
    action.ownerId === viewer.userId || assignableOwners.some((o) => o.userId === viewer.userId);

  const availableTransitions = useMemo(
    () => CORRECTIVE_ACTION_TRANSITIONS[action.status] ?? [],
    [action.status],
  );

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

  async function saveFields() {
    await withErrorHandling(async () => {
      const { error: updateError } = await supabase
        .from("corrective_actions")
        .update({
          owner_id: ownerId || null,
          due_date: dueDate || null,
          root_cause: rootCause || null,
          corrective_step: correctiveStep || null,
          resolution_evidence_url: resolutionEvidenceUrl || null,
        })
        .eq("id", action.id);
      if (updateError) throw updateError;
      router.refresh();
    });
  }

  async function handleTransition(to: CorrectiveActionStatus) {
    await withErrorHandling(async () => {
      const { error: rpcError } = await supabase.rpc("transition_corrective_action", {
        p_action_id: action.id,
        p_new_status: to,
        p_resolution_evidence_url: resolutionEvidenceUrl || null,
      });
      if (rpcError) throw rpcError;
      router.refresh();
    });
  }

  async function handleAddNote() {
    if (noteBody.trim().length === 0) return;
    await withErrorHandling(async () => {
      const { data, error: insertError } = await supabase
        .from("corrective_action_notes")
        .insert({
          corrective_action_id: action.id,
          author_id: viewer.userId,
          body: noteBody.trim(),
          internal: noteInternal,
        })
        .select("id, body, internal, created_at, author_id")
        .single();
      if (insertError) throw insertError;
      setNotes((prev) => [
        ...prev,
        {
          id: data.id,
          body: data.body,
          internal: data.internal,
          createdAt: data.created_at,
          authorId: data.author_id,
          authorName: "You",
        },
      ]);
      setNoteBody("");
      setNoteInternal(false);
    });
  }

  return (
    <div style={styles.container}>
      <Link href="/console/corrective-actions" style={styles.backLink}>
        ‹ Corrective actions
      </Link>

      {error && <p style={styles.errorNotice}>{error}</p>}

      <div style={styles.header}>
        <div>
          <h1 style={styles.siteName}>{action.siteName}</h1>
          <p style={styles.questionText}>
            {action.questionText} <span style={styles.points}>({action.questionPoints} pts)</span>
          </p>
          {action.failCriteria && <p style={styles.failCriteria}>Fail if: {action.failCriteria}</p>}
        </div>
        <span style={{ ...styles.statusBadge, ...STATUS_STYLES[action.status] }}>
          {action.status.replace("_", " ")}
        </span>
      </div>

      <div style={styles.transitionRow}>
        {availableTransitions.map((to) => {
          const allowed = canTransitionCorrectiveAction({
            from: action.status,
            to,
            isManagement,
            isOwnerOrAssignedCleaner,
            hasResolutionEvidence: resolutionEvidenceUrl.trim().length > 0,
          });
          return (
            <button
              key={to}
              style={{ ...styles.transitionButton, ...(allowed ? {} : styles.transitionButtonDisabled) }}
              disabled={!allowed || busy}
              onClick={() => handleTransition(to)}
              title={
                allowed
                  ? undefined
                  : "Not allowed — check role/resolution evidence requirements"
              }
            >
              Move to {to.replace("_", " ")}
            </button>
          );
        })}
      </div>

      <h2 style={styles.sectionHeader}>Details</h2>
      <label style={styles.label}>Owner</label>
      <select style={styles.input} value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
        <option value="">Unassigned</option>
        {assignableOwners.map((o) => (
          <option key={o.userId} value={o.userId}>
            {o.fullName}
          </option>
        ))}
      </select>

      <label style={styles.label}>Due date</label>
      <input
        type="date"
        style={styles.input}
        value={dueDate}
        onChange={(e) => setDueDate(e.target.value)}
      />

      <label style={styles.label}>Root cause</label>
      <textarea
        style={styles.textarea}
        value={rootCause}
        onChange={(e) => setRootCause(e.target.value)}
      />

      <label style={styles.label}>Corrective step</label>
      <textarea
        style={styles.textarea}
        value={correctiveStep}
        onChange={(e) => setCorrectiveStep(e.target.value)}
      />

      <label style={styles.label}>Resolution evidence URL</label>
      <input
        style={styles.input}
        value={resolutionEvidenceUrl}
        onChange={(e) => setResolutionEvidenceUrl(e.target.value)}
        placeholder="https://…"
      />

      <button style={styles.saveButton} onClick={saveFields} disabled={busy}>
        Save details
      </button>

      <h2 style={styles.sectionHeader}>Notes</h2>
      {notes.map((note) => (
        <div key={note.id} style={styles.note}>
          <div style={styles.noteMeta}>
            <span style={styles.noteAuthor}>{note.authorName}</span>
            <span style={styles.noteDate}>{new Date(note.createdAt).toLocaleString()}</span>
            {note.internal && <span style={styles.internalBadge}>Internal</span>}
          </div>
          <p style={styles.noteBody}>{note.body}</p>
        </div>
      ))}

      <textarea
        style={styles.textarea}
        placeholder="Add a note"
        value={noteBody}
        onChange={(e) => setNoteBody(e.target.value)}
      />
      {isManagement && (
        <label style={styles.checkboxLabel}>
          <input
            type="checkbox"
            checked={noteInternal}
            onChange={(e) => setNoteInternal(e.target.checked)}
          />
          Internal note (not visible to clients)
        </label>
      )}
      <button style={styles.saveButton} onClick={handleAddNote} disabled={busy}>
        Add note
      </button>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 24, paddingBottom: 48, maxWidth: 700, margin: "0 auto" },
  backLink: {
    display: "inline-block",
    marginBottom: 12,
    fontSize: 15,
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
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 16,
  },
  siteName: { fontSize: 20, fontWeight: 700, margin: 0 },
  questionText: { fontSize: 15, marginTop: 4 },
  points: { color: "#888", fontSize: 13 },
  failCriteria: { fontSize: 12, color: "#92400e", marginTop: 4 },
  statusBadge: {
    fontSize: 12,
    fontWeight: 700,
    borderRadius: 6,
    padding: "4px 10px",
    textTransform: "capitalize",
    whiteSpace: "nowrap",
  },
  transitionRow: { display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 20 },
  transitionButton: {
    minHeight: 40,
    padding: "0 14px",
    borderRadius: 8,
    background: "#1d4ed8",
    color: "white",
    border: "none",
    fontWeight: 600,
    fontSize: 13,
    cursor: "pointer",
  },
  transitionButtonDisabled: { background: "#9ca3af", cursor: "not-allowed" },
  sectionHeader: { fontSize: 16, fontWeight: 700, marginTop: 8, marginBottom: 8 },
  label: { display: "block", fontSize: 13, fontWeight: 600, marginTop: 8, marginBottom: 4 },
  input: {
    display: "block",
    width: "100%",
    minHeight: 40,
    border: "1px solid #ccc",
    borderRadius: 8,
    padding: "0 12px",
  },
  textarea: {
    display: "block",
    width: "100%",
    minHeight: 70,
    border: "1px solid #ccc",
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
    fontFamily: "inherit",
  },
  saveButton: {
    minHeight: 44,
    padding: "0 16px",
    borderRadius: 8,
    background: "#e5e7eb",
    border: "none",
    fontWeight: 600,
    cursor: "pointer",
    marginTop: 8,
    marginBottom: 8,
  },
  note: { padding: "10px 0", borderBottom: "1px solid #eee" },
  noteMeta: { display: "flex", alignItems: "center", gap: 8, marginBottom: 4 },
  noteAuthor: { fontSize: 13, fontWeight: 600 },
  noteDate: { fontSize: 12, color: "#888" },
  internalBadge: {
    fontSize: 11,
    fontWeight: 700,
    background: "#fee2e2",
    color: "#991b1b",
    borderRadius: 6,
    padding: "1px 6px",
  },
  noteBody: { fontSize: 14, margin: 0 },
  checkboxLabel: { display: "flex", alignItems: "center", gap: 6, fontSize: 13, marginBottom: 8 },
};
