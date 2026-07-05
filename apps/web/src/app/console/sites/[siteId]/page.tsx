import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "../../../../lib/supabase/server";
import { StartAuditButton } from "./StartAuditButton";

export default async function ConsoleSitePage({
  params,
}: {
  params: Promise<{ siteId: string }>;
}) {
  const { siteId } = await params;
  const supabase = await createClient();

  const { data: site } = await supabase
    .from("sites")
    .select("id, name, address, audit_template_id")
    .eq("id", siteId)
    .maybeSingle();

  if (!site) notFound();

  const [{ data: audits }, { data: activeVersion }] = await Promise.all([
    supabase
      .from("audits")
      .select("id, status, score, passed, started_at, submitted_at, conducted_by, profiles(full_name)")
      .eq("site_id", siteId)
      .order("started_at", { ascending: false }),
    site.audit_template_id
      ? supabase
          .from("audit_template_versions")
          .select("id")
          .eq("template_id", site.audit_template_id)
          .eq("status", "active")
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  return (
    <div style={styles.container}>
      <Link href="/console" style={styles.backLink}>
        ‹ Console
      </Link>

      <div style={styles.headerRow}>
        <div>
          <h1 style={styles.siteName}>{site.name}</h1>
          <p style={styles.siteAddress}>{site.address}</p>
        </div>
        <StartAuditButton siteId={site.id} activeTemplateVersionId={activeVersion?.id ?? null} />
      </div>

      <h2 style={styles.sectionHeader}>Audit history</h2>
      {audits?.length === 0 && <p style={styles.empty}>No audits yet.</p>}
      {audits?.map((audit) => (
        <Link key={audit.id} href={`/console/audits/${audit.id}`} style={styles.auditRow}>
          <span style={styles.auditDate}>
            {new Date(audit.submitted_at ?? audit.started_at).toLocaleDateString()}
          </span>
          <span style={styles.auditConductor}>
            {(audit.profiles as unknown as { full_name: string } | null)?.full_name ?? "—"}
          </span>
          {audit.status === "submitted" ? (
            <span
              style={{
                ...styles.badge,
                ...(audit.passed ? styles.badgePass : styles.badgeFail),
              }}
            >
              {audit.score}% {audit.passed ? "Pass" : "Fail"}
            </span>
          ) : (
            <span style={styles.badgeMuted}>Draft</span>
          )}
        </Link>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 24, maxWidth: 800, margin: "0 auto" },
  backLink: {
    display: "inline-block",
    marginBottom: 12,
    fontSize: 15,
    color: "#1d4ed8",
    textDecoration: "none",
  },
  headerRow: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 16,
  },
  siteName: { fontSize: 22, fontWeight: 700, margin: 0 },
  siteAddress: { fontSize: 14, color: "#666", marginTop: 2 },
  sectionHeader: { fontSize: 16, fontWeight: 600, marginTop: 8, marginBottom: 8 },
  auditRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "12px 0",
    borderBottom: "1px solid #ddd",
    textDecoration: "none",
    color: "inherit",
  },
  auditDate: { fontSize: 14, flex: 1 },
  auditConductor: { fontSize: 14, color: "#666", flex: 1 },
  badge: {
    display: "inline-block",
    fontSize: 13,
    fontWeight: 600,
    borderRadius: 6,
    padding: "2px 8px",
  },
  badgePass: { background: "#dcfce7", color: "#166534" },
  badgeFail: { background: "#fee2e2", color: "#991b1b" },
  badgeMuted: { fontSize: 13, color: "#888" },
  empty: { color: "#666" },
};
