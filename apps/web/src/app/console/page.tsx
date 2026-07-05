import Link from "next/link";
import { createClient } from "../../lib/supabase/server";
import { StartAuditButton } from "./sites/[siteId]/StartAuditButton";

/**
 * RLS (sites_select) already scopes this to all sites for
 * a2_management/super_admin/finance — no manual filtering needed, same
 * convention as apps/web/src/app/field/page.tsx.
 */
export default async function ConsoleHome() {
  const supabase = await createClient();

  const [{ data: sites, error: sitesError }, { data: audits }, { data: activeVersions }] =
    await Promise.all([
      supabase
        .from("sites")
        .select("id, name, address, audit_template_id")
        .order("name"),
      supabase
        .from("audits")
        .select("id, site_id, status, score, passed, started_at, submitted_at")
        .order("started_at", { ascending: false }),
      supabase
        .from("audit_template_versions")
        .select("id, template_id")
        .eq("status", "active"),
    ]);

  const activeVersionByTemplate = new Map(
    (activeVersions ?? []).map((v) => [v.template_id, v.id]),
  );

  const auditsBySite = new Map<string, typeof audits>();
  for (const audit of audits ?? []) {
    const list = auditsBySite.get(audit.site_id) ?? [];
    list.push(audit);
    auditsBySite.set(audit.site_id, list as never);
  }

  return (
    <div style={styles.container}>
      <h1 style={styles.header}>A2 Console</h1>
      <p style={styles.subheader}>Sites</p>

      {sitesError && (
        <p style={styles.error}>Could not load sites: {sitesError.message}</p>
      )}
      {sites?.length === 0 && <p style={styles.empty}>No sites yet.</p>}

      {sites?.map((site) => {
        const siteAudits = auditsBySite.get(site.id) ?? [];
        const lastSubmitted = siteAudits.find((a) => a.status === "submitted");
        const draft = siteAudits.find((a) => a.status === "draft");
        const activeVersionId = site.audit_template_id
          ? (activeVersionByTemplate.get(site.audit_template_id) ?? null)
          : null;

        return (
          <div key={site.id} style={styles.row}>
            <div style={styles.rowMain}>
              <Link href={`/console/sites/${site.id}`} style={styles.siteLink}>
                {site.name}
              </Link>
              <span style={styles.siteAddress}>{site.address}</span>
              {lastSubmitted ? (
                <span
                  style={{
                    ...styles.badge,
                    ...(lastSubmitted.passed ? styles.badgePass : styles.badgeFail),
                  }}
                >
                  Last audit: {lastSubmitted.score}% {lastSubmitted.passed ? "Pass" : "Fail"}
                </span>
              ) : (
                <span style={styles.badgeMuted}>No audits yet</span>
              )}
              {draft && (
                <Link href={`/console/audits/${draft.id}`} style={styles.draftLink}>
                  Resume draft
                </Link>
              )}
            </div>
            <StartAuditButton siteId={site.id} activeTemplateVersionId={activeVersionId} />
          </div>
        );
      })}

      <Link href="/console/corrective-actions" style={styles.caLink}>
        Corrective actions board →
      </Link>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 24, maxWidth: 800, margin: "0 auto" },
  header: { fontSize: 24, fontWeight: 700, marginBottom: 4 },
  subheader: { fontSize: 14, color: "#666", marginBottom: 12 },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "12px 0",
    borderBottom: "1px solid #ddd",
  },
  rowMain: { display: "flex", flexDirection: "column", gap: 4 },
  siteLink: { fontSize: 17, fontWeight: 600, color: "#111", textDecoration: "none" },
  siteAddress: { fontSize: 13, color: "#666" },
  badge: {
    display: "inline-block",
    fontSize: 13,
    fontWeight: 600,
    borderRadius: 6,
    padding: "2px 8px",
    width: "fit-content",
  },
  badgePass: { background: "#dcfce7", color: "#166534" },
  badgeFail: { background: "#fee2e2", color: "#991b1b" },
  badgeMuted: { fontSize: 13, color: "#888" },
  draftLink: { fontSize: 13, color: "#1d4ed8", fontWeight: 600 },
  caLink: {
    display: "inline-block",
    marginTop: 24,
    fontSize: 15,
    fontWeight: 600,
    color: "#1d4ed8",
    textDecoration: "none",
  },
  empty: { color: "#666" },
  error: {
    padding: 12,
    borderRadius: 8,
    background: "#fee2e2",
    color: "#991b1b",
  },
};
