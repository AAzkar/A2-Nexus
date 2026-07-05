"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { QuestionResult } from "@a2nexus/shared";
import { createClient } from "../../../../lib/supabase/client";

interface Question {
  id: string;
  text: string;
  points: number;
  requires_evidence_on_fail: boolean;
  fail_criteria: string | null;
}

interface Area {
  id: string;
  name: string;
  audit_questions: Question[];
}

interface ResponseState {
  result: QuestionResult | null;
  note: string;
  evidence_url: string;
}

export function ConductAuditClient({
  audit,
  areas,
  initialResponses,
}: {
  audit: { id: string; siteId: string; siteName: string };
  areas: Area[];
  initialResponses: Array<{ question_id: string; result: QuestionResult; note: string | null; evidence_url: string | null }>;
}) {
  const supabase = createClient();
  const router = useRouter();

  const [responses, setResponses] = useState<Map<string, ResponseState>>(() => {
    const map = new Map<string, ResponseState>();
    for (const r of initialResponses) {
      map.set(r.question_id, {
        result: r.result,
        note: r.note ?? "",
        evidence_url: r.evidence_url ?? "",
      });
    }
    return map;
  });
  const [savingIds, setSavingIds] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeResult, setFinalizeResult] = useState<{ score: number; passed: boolean } | null>(null);

  const allQuestions = useMemo(() => areas.flatMap((a) => a.audit_questions), [areas]);
  const answeredCount = useMemo(
    () => allQuestions.filter((q) => responses.get(q.id)?.result != null).length,
    [allQuestions, responses],
  );
  const canFinalize = answeredCount === allQuestions.length && allQuestions.length > 0;

  const saveResponse = useCallback(
    async (questionId: string, next: ResponseState) => {
      setSavingIds((prev) => new Set(prev).add(questionId));
      setError(null);
      try {
        const { error: upsertError } = await supabase.from("audit_responses").upsert(
          {
            audit_id: audit.id,
            question_id: questionId,
            result: next.result,
            note: next.note || null,
            evidence_url: next.evidence_url || null,
          },
          { onConflict: "audit_id,question_id" },
        );
        if (upsertError) throw upsertError;
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not save response");
      } finally {
        setSavingIds((prev) => {
          const next = new Set(prev);
          next.delete(questionId);
          return next;
        });
      }
    },
    [audit.id, supabase],
  );

  function updateResponse(questionId: string, patch: Partial<ResponseState>) {
    setResponses((prev) => {
      const current = prev.get(questionId) ?? { result: null, note: "", evidence_url: "" };
      const next = { ...current, ...patch };
      const map = new Map(prev);
      map.set(questionId, next);
      saveResponse(questionId, next);
      return map;
    });
  }

  async function handleFinalize() {
    setFinalizing(true);
    setError(null);
    try {
      const { data, error: rpcError } = await supabase
        .rpc("finalize_audit", { p_audit_id: audit.id })
        .select("score, passed")
        .single();
      if (rpcError) throw rpcError;
      setFinalizeResult({ score: Number(data.score), passed: data.passed });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not finalize audit");
      setFinalizing(false);
    }
  }

  return (
    <div style={styles.container}>
      <Link href={`/console/sites/${audit.siteId}`} style={styles.backLink}>
        ‹ {audit.siteName}
      </Link>

      {error && <p style={styles.errorNotice}>{error}</p>}
      {finalizeResult && (
        <div
          style={{
            ...styles.scoreBanner,
            ...(finalizeResult.passed ? styles.scoreBannerPass : styles.scoreBannerFail),
          }}
        >
          Finalized: {finalizeResult.score}% — {finalizeResult.passed ? "Pass" : "Fail"}
        </div>
      )}

      <p style={styles.progress}>
        {answeredCount} / {allQuestions.length} questions answered
      </p>

      {areas.map((area) => (
        <div key={area.id} style={styles.area}>
          <h2 style={styles.areaHeader}>{area.name}</h2>
          {area.audit_questions.map((q) => {
            const state = responses.get(q.id) ?? { result: null, note: "", evidence_url: "" };
            const saving = savingIds.has(q.id);
            const needsEvidence =
              q.requires_evidence_on_fail && state.result === "fail" && !state.evidence_url;
            return (
              <div key={q.id} style={styles.questionRow}>
                <div style={styles.questionText}>
                  {q.text} <span style={styles.questionPoints}>({q.points} pts)</span>
                </div>
                {q.fail_criteria && <p style={styles.failCriteria}>Fail if: {q.fail_criteria}</p>}

                <div style={styles.resultButtons}>
                  {(["pass", "fail", "na"] as const).map((result) => (
                    <button
                      key={result}
                      style={{
                        ...styles.resultButton,
                        ...(state.result === result ? styles.resultButtonActive : {}),
                      }}
                      onClick={() => updateResponse(q.id, { result })}
                    >
                      {result.toUpperCase()}
                    </button>
                  ))}
                  {saving && <span style={styles.savingLabel}>Saving…</span>}
                </div>

                <input
                  style={styles.noteInput}
                  placeholder="Note (optional)"
                  value={state.note}
                  onChange={(e) => updateResponse(q.id, { note: e.target.value })}
                  onBlur={() => saveResponse(q.id, state)}
                />
                <input
                  style={styles.noteInput}
                  placeholder="Evidence URL (optional)"
                  value={state.evidence_url}
                  onChange={(e) => updateResponse(q.id, { evidence_url: e.target.value })}
                  onBlur={() => saveResponse(q.id, state)}
                />
                {needsEvidence && (
                  <p style={styles.evidenceWarning}>
                    This question usually requires evidence when failed.
                  </p>
                )}
              </div>
            );
          })}
        </div>
      ))}

      <button
        style={{
          ...styles.finalizeButton,
          ...(canFinalize ? {} : styles.finalizeButtonDisabled),
        }}
        disabled={!canFinalize || finalizing}
        onClick={handleFinalize}
      >
        {finalizing ? "Finalizing…" : "Finalize audit"}
      </button>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 16, paddingBottom: 48, maxWidth: 800, margin: "0 auto" },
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
  scoreBanner: {
    padding: 16,
    borderRadius: 10,
    marginBottom: 16,
    fontWeight: 700,
  },
  scoreBannerPass: { background: "#dcfce7", color: "#166534" },
  scoreBannerFail: { background: "#fee2e2", color: "#991b1b" },
  progress: { fontSize: 14, color: "#666", marginBottom: 16 },
  area: { marginBottom: 24 },
  areaHeader: { fontSize: 16, fontWeight: 700, marginBottom: 8 },
  questionRow: { padding: "12px 0", borderBottom: "1px solid #eee" },
  questionText: { fontSize: 15, marginBottom: 4 },
  questionPoints: { color: "#888", fontSize: 13 },
  failCriteria: { fontSize: 12, color: "#92400e", marginBottom: 6 },
  resultButtons: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 },
  resultButton: {
    minHeight: 36,
    padding: "0 14px",
    borderRadius: 8,
    border: "1px solid #ccc",
    background: "white",
    fontWeight: 600,
    fontSize: 13,
    cursor: "pointer",
  },
  resultButtonActive: { background: "#1d4ed8", color: "white", borderColor: "#1d4ed8" },
  savingLabel: { fontSize: 12, color: "#888" },
  noteInput: {
    display: "block",
    width: "100%",
    minHeight: 40,
    border: "1px solid #ccc",
    borderRadius: 8,
    padding: "0 12px",
    marginBottom: 6,
  },
  evidenceWarning: { fontSize: 12, color: "#92400e" },
  finalizeButton: {
    minHeight: 48,
    width: "100%",
    borderRadius: 10,
    background: "#1d4ed8",
    color: "white",
    border: "none",
    fontSize: 16,
    fontWeight: 700,
    marginTop: 16,
    cursor: "pointer",
  },
  finalizeButtonDisabled: { background: "#9ca3af", cursor: "not-allowed" },
};
