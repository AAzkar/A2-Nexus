import Link from "next/link";
import { createClient } from "../../../lib/supabase/server";
import { getCurrentProfile } from "../../../lib/auth";
import { CorrectiveActionsFilterBar } from "./CorrectiveActionsFilterBar";

const STATUS_STYLES: Record<string, React.CSSProperties> = {
  open: { background: "#e5e7eb", color: "#374151" },
  in_progress: { background: "#dbeafe", color: "#1d4ed8" },
  awaiting_verification: { background: "#fef3c7", color: "#92400e" },
  closed: { background: "#dcfce7", color: "#166534" },
};

export default async function CorrectiveActionsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; site_id?: string }>;
}) {
  const { status, site_id } = await searchParams;
  const supabase = await createClient();
  const profile = await getCurrentProfile();

  const [{ data: sites }, actionsQuery] = await Promise.all([
    supabase.from("sites").select("id, name").order("name"),
    (() => {
      let query = supabase
        .from("corrective_actions")
        .select(
          "id, status, due_date, created_at, site_id, sites(name), profiles(full_name), audit_responses(result, audit_questions(text, points))",
        )
        .order("created_at", { ascending: false });
      if (status) query = query.eq("status", status);
      if (site_id) query = query.eq("site_id", site_id);
      return query;
    })(),
  ]);

  const { data: actions, error } = actionsQuery;

  return (
    <div style={styles.container}>
      <Link href="/console" style={styles.backLink}>
        ‹ Console
      </Link>
      <h1 style={styles.header}>Corrective actions</h1>

      <CorrectiveActionsFilterBar sites={sites ?? []} />

      {error && <p style={styles.error}>Could not load corrective actions: {error.message}</p>}

      {actions?.length === 0 &&
        (profile?.role === "finance" ? (
          <p style={styles.empty}>
            Corrective actions aren&apos;t visible to the finance role.
          </p>
        ) : (
          <p style={styles.empty}>No corrective actions match these filters.</p>
        ))}

      {actions?.map((action) => {
        const site = action.sites as unknown as { name: string } | null;
        const owner = action.profiles as unknown as { full_name: string } | null;
        const response = action.audit_responses as unknown as {
          result: string;
          audit_questions: { text: string; points: number } | null;
        } | null;
        const question = response?.audit_questions;

        return (
          <Link key={action.id} href={`/console/corrective-actions/${action.id}`} style={styles.row}>
            <div style={styles.rowMain}>
              <span style={styles.siteName}>{site?.name ?? "—"}</span>
              <span style={styles.questionText}>{question?.text ?? "—"}</span>
            </div>
            <div style={styles.rowMeta}>
              <span style={{ ...styles.statusBadge, ...STATUS_STYLES[action.status] }}>
                {action.status.replace("_", " ")}
              </span>
              <span style={styles.owner}>{owner?.full_name ?? "Unassigned"}</span>
              <span style={styles.dueDate}>{action.due_date ?? "No due date"}</span>
            </div>
          </Link>
        );
      })}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 24, maxWidth: 900, margin: "0 auto" },
  backLink: {
    display: "inline-block",
    marginBottom: 12,
    fontSize: 15,
    color: "#1d4ed8",
    textDecoration: "none",
  },
  header: { fontSize: 22, fontWeight: 700, marginBottom: 16 },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "12px 0",
    borderBottom: "1px solid #ddd",
    textDecoration: "none",
    color: "inherit",
  },
  rowMain: { display: "flex", flexDirection: "column", gap: 2 },
  siteName: { fontSize: 15, fontWeight: 600 },
  questionText: { fontSize: 13, color: "#666" },
  rowMeta: { display: "flex", alignItems: "center", gap: 12 },
  statusBadge: {
    fontSize: 12,
    fontWeight: 700,
    borderRadius: 6,
    padding: "2px 8px",
    textTransform: "capitalize",
  },
  owner: { fontSize: 13, color: "#666", minWidth: 100 },
  dueDate: { fontSize: 13, color: "#666" },
  empty: { color: "#666" },
  error: {
    padding: 12,
    borderRadius: 8,
    background: "#fee2e2",
    color: "#991b1b",
  },
};
