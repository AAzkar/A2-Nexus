import type {
  AuditScoreResult,
  ScoringQuestion,
  ScoringResponse,
} from "./types";

/**
 * Mirrors the SQL `finalize_audit()` function in
 * supabase/migrations/001_initial_schema.sql exactly — same NA handling,
 * same rounding, same "no applicable questions -> vacuous pass" rule.
 * CLAUDE.md requires these two stay in lockstep, proven by a parity test
 * running both against the same fixtures.
 */
export function computeAuditScore(
  questions: ScoringQuestion[],
  responses: ScoringResponse[],
  passingThreshold = 80,
): AuditScoreResult {
  const pointsByQuestion = new Map(questions.map((q) => [q.id, q.points]));
  let earned = 0;
  let applicable = 0;

  for (const response of responses) {
    const points = pointsByQuestion.get(response.question_id);
    if (points === undefined) {
      throw new Error(`Unknown question_id: ${response.question_id}`);
    }
    if (response.result === "na") continue;
    applicable += points;
    if (response.result === "pass") earned += points;
  }

  const score = applicable === 0 ? 100 : round2((earned / applicable) * 100);

  return {
    score,
    passed: score >= passingThreshold,
    earnedPoints: round2(earned),
    applicablePoints: round2(applicable),
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
