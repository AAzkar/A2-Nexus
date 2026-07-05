import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "../../../../lib/supabase/server";
import { ConductAuditClient } from "./ConductAuditClient";

export default async function AuditPage({
  params,
}: {
  params: Promise<{ auditId: string }>;
}) {
  const { auditId } = await params;
  const supabase = await createClient();

  const { data: audit } = await supabase
    .from("audits")
    .select("id, site_id, template_version_id, status, score, passed, passing_threshold, sites(name, address)")
    .eq("id", auditId)
    .maybeSingle();

  if (!audit) notFound();

  const { data: areas } = await supabase
    .from("audit_areas")
    .select("id, name, sort_order, audit_questions(id, text, points, requires_evidence_on_fail, fail_criteria, sort_order)")
    .eq("template_version_id", audit.template_version_id)
    .order("sort_order");

  const { data: responses } = await supabase
    .from("audit_responses")
    .select("id, question_id, result, note, evidence_url")
    .eq("audit_id", auditId);

  const site = audit.sites as unknown as { name: string; address: string } | null;

  const sortedAreas = (areas ?? [])
    .map((area) => ({
      ...area,
      audit_questions: [...area.audit_questions].sort((a, b) => a.sort_order - b.sort_order),
    }))
    .sort((a, b) => a.sort_order - b.sort_order);

  if (audit.status === "submitted") {
    const responseByQuestion = new Map((responses ?? []).map((r) => [r.question_id, r]));
    const { data: correctiveActions } = await supabase
      .from("corrective_actions")
      .select("id, status, audit_response_id")
      .eq("audit_id", auditId);
    const caByResponse = new Map((correctiveActions ?? []).map((ca) => [ca.audit_response_id, ca]));

    return (
      <div style={styles.container}>
        <Link href={`/console/sites/${audit.site_id}`} style={styles.backLink}>
          ‹ {site?.name}
        </Link>

        <div
          style={{
            ...styles.scoreBanner,
            ...(audit.passed ? styles.scoreBannerPass : styles.scoreBannerFail),
          }}
        >
          <span style={styles.scoreValue}>{audit.score}%</span>
          <span>{audit.passed ? "Pass" : "Fail"}</span>
          <span style={styles.scoreThreshold}>(threshold: {audit.passing_threshold}%)</span>
        </div>

        {sortedAreas.map((area) => (
          <div key={area.id} style={styles.area}>
            <h2 style={styles.areaHeader}>{area.name}</h2>
            {area.audit_questions.map((q) => {
              const response = responseByQuestion.get(q.id);
              const ca = response ? caByResponse.get(response.id) : undefined;
              return (
                <div key={q.id} style={styles.questionRow}>
                  <div style={styles.questionText}>
                    {q.text} <span style={styles.questionPoints}>({q.points} pts)</span>
                  </div>
                  <span
                    style={{
                      ...styles.resultBadge,
                      ...(response?.result === "pass"
                        ? styles.resultPass
                        : response?.result === "fail"
                          ? styles.resultFail
                          : styles.resultNa),
                    }}
                  >
                    {response?.result ?? "—"}
                  </span>
                  {response?.note && <p style={styles.note}>{response.note}</p>}
                  {response?.evidence_url && (
                    <a href={response.evidence_url} style={styles.evidenceLink} target="_blank" rel="noreferrer">
                      Evidence
                    </a>
                  )}
                  {ca && (
                    <Link href={`/console/corrective-actions/${ca.id}`} style={styles.caLink}>
                      Corrective action ({ca.status}) →
                    </Link>
                  )}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    );
  }

  return (
    <ConductAuditClient
      audit={{ id: audit.id, siteId: audit.site_id, siteName: site?.name ?? "" }}
      areas={sortedAreas}
      initialResponses={responses ?? []}
    />
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 24, paddingBottom: 48, maxWidth: 800, margin: "0 auto" },
  backLink: {
    display: "inline-block",
    marginBottom: 12,
    fontSize: 15,
    color: "#1d4ed8",
    textDecoration: "none",
  },
  scoreBanner: {
    display: "flex",
    alignItems: "baseline",
    gap: 8,
    padding: 16,
    borderRadius: 10,
    marginBottom: 20,
    fontWeight: 700,
  },
  scoreBannerPass: { background: "#dcfce7", color: "#166534" },
  scoreBannerFail: { background: "#fee2e2", color: "#991b1b" },
  scoreValue: { fontSize: 24 },
  scoreThreshold: { fontSize: 13, fontWeight: 400, marginLeft: "auto" },
  area: { marginBottom: 20 },
  areaHeader: { fontSize: 16, fontWeight: 700, marginBottom: 8 },
  questionRow: { padding: "10px 0", borderBottom: "1px solid #eee" },
  questionText: { fontSize: 15 },
  questionPoints: { color: "#888", fontSize: 13 },
  resultBadge: {
    display: "inline-block",
    marginTop: 4,
    fontSize: 12,
    fontWeight: 700,
    borderRadius: 6,
    padding: "2px 8px",
    textTransform: "uppercase",
  },
  resultPass: { background: "#dcfce7", color: "#166534" },
  resultFail: { background: "#fee2e2", color: "#991b1b" },
  resultNa: { background: "#e5e7eb", color: "#374151" },
  note: { fontSize: 13, color: "#444", marginTop: 4 },
  evidenceLink: { fontSize: 13, color: "#1d4ed8", marginTop: 4, display: "inline-block" },
  caLink: {
    display: "block",
    marginTop: 6,
    fontSize: 13,
    fontWeight: 600,
    color: "#b45309",
  },
};
