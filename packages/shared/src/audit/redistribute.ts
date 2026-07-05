import type { WeightedQuestion } from "./types";

/**
 * When an area/question is excluded from a template, its points must be
 * redistributed proportionally across the remaining questions so the
 * template still totals exactly 100 (invariant 3, enforced again at
 * activation time by `activate_template_version()`).
 *
 * Works in integer hundredths-of-a-point and uses the largest-remainder
 * method, so the result sums to exactly 100 regardless of how unevenly it
 * divides — floating-point proportional shares alone can't guarantee that.
 */
export function redistributeWeights(
  questions: WeightedQuestion[],
  excludedQuestionIds: Iterable<string>,
): WeightedQuestion[] {
  const excluded = new Set(excludedQuestionIds);
  const remaining = questions.filter((q) => !excluded.has(q.id));

  if (remaining.length === 0) {
    throw new Error("Cannot redistribute weights: no remaining questions");
  }

  const remainingTotal = remaining.reduce((sum, q) => sum + q.points, 0);
  if (remainingTotal <= 0) {
    throw new Error(
      "Cannot redistribute weights: remaining questions have zero total points",
    );
  }

  const TARGET_HUNDREDTHS = 100_00;
  const raw = remaining.map((q) => (q.points / remainingTotal) * TARGET_HUNDREDTHS);
  const floors = raw.map(Math.floor);
  const allocated = floors.reduce((a, b) => a + b, 0);
  const shortfall = TARGET_HUNDREDTHS - allocated;

  const byFractionDesc = raw
    .map((value, i) => ({ i, frac: value - floors[i]! }))
    .sort((a, b) => b.frac - a.frac);

  const hundredths = [...floors];
  for (let k = 0; k < shortfall; k++) {
    const target = byFractionDesc[k % byFractionDesc.length]!;
    hundredths[target.i] = (hundredths[target.i] ?? 0) + 1;
  }

  return remaining.map((q, i) => ({ id: q.id, points: hundredths[i]! / 100 }));
}
