import Link from "next/link";
import { createClient } from "../../lib/supabase/server";

/**
 * RLS (`sites_select` in supabase/migrations/001_initial_schema.sql) already
 * scopes this to sites the signed-in cleaner is assigned to via
 * `is_assigned_to_site()` — no manual join against `site_assignments`
 * needed here.
 */
export default async function FieldSitesPage() {
  const supabase = await createClient();
  const { data: sites, error } = await supabase
    .from("sites")
    .select("id, name, address")
    .order("name");

  return (
    <div style={styles.container}>
      <h1 style={styles.header}>Assigned sites</h1>
      {error && <p style={styles.error}>Could not load sites: {error.message}</p>}
      {sites?.length === 0 && (
        <p style={styles.empty}>No sites assigned yet.</p>
      )}
      {sites?.map((site) => (
        <Link key={site.id} href={`/field/site/${site.id}`} style={styles.row}>
          <span style={styles.siteName}>{site.name}</span>
          <span style={styles.siteAddress}>{site.address}</span>
        </Link>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    paddingTop: 24,
  },
  header: {
    fontSize: 22,
    fontWeight: 700,
    padding: "0 16px",
    marginBottom: 12,
  },
  row: {
    display: "block",
    minHeight: 60,
    padding: "12px 16px",
    borderBottom: "1px solid #ddd",
    textDecoration: "none",
    color: "inherit",
  },
  siteName: {
    display: "block",
    fontSize: 17,
    fontWeight: 600,
  },
  siteAddress: {
    display: "block",
    fontSize: 14,
    color: "#666",
    marginTop: 2,
  },
  empty: {
    padding: "0 16px",
    color: "#666",
  },
  error: {
    margin: "0 16px 12px",
    padding: 12,
    borderRadius: 8,
    background: "#fee2e2",
    color: "#991b1b",
  },
};
