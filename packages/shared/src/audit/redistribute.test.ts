import { describe, expect, it } from "vitest";
import { redistributeWeights } from "./redistribute";
import type { WeightedQuestion } from "./types";

function sum(questions: WeightedQuestion[]): number {
  return Math.round(questions.reduce((s, q) => s + q.points, 0) * 100) / 100;
}

describe("redistributeWeights", () => {
  it("redistributes proportionally and still sums to exactly 100", () => {
    const questions: WeightedQuestion[] = [
      { id: "q1", points: 25 },
      { id: "q2", points: 25 },
      { id: "q3", points: 25 },
      { id: "q4", points: 25 },
    ];
    const result = redistributeWeights(questions, ["q4"]);
    expect(result).toHaveLength(3);
    expect(sum(result)).toBe(100);
    // Evenly split originally, so redistribution stays even.
    for (const q of result) expect(q.points).toBeCloseTo(33.33, 1);
  });

  it("sums to exactly 100 even when the split doesn't divide evenly", () => {
    // 22 points across 7 questions from the seeded Restrooms area - a case
    // that doesn't divide evenly by construction.
    const questions: WeightedQuestion[] = [
      { id: "q1", points: 4 },
      { id: "q2", points: 4 },
      { id: "q3", points: 3 },
      { id: "q4", points: 3 },
      { id: "q5", points: 3 },
      { id: "q6", points: 3 },
      { id: "q7", points: 2 },
    ];
    const result = redistributeWeights(questions, ["q7"]);
    expect(sum(result)).toBe(100);
  });

  it("sums to exactly 100 across many repeated redistributions (rounding stress)", () => {
    // Odd/prime-ish point values are the kind of input likely to expose a
    // rounding bug in a naive proportional split.
    const questions: WeightedQuestion[] = [
      { id: "q1", points: 7 },
      { id: "q2", points: 11 },
      { id: "q3", points: 13 },
      { id: "q4", points: 17 },
      { id: "q5", points: 19 },
      { id: "q6", points: 23 },
      { id: "q7", points: 10 },
    ];
    for (const excludedId of questions.map((q) => q.id)) {
      const result = redistributeWeights(questions, [excludedId]);
      expect(sum(result)).toBe(100);
    }
  });

  it("throws if every question is excluded", () => {
    const questions: WeightedQuestion[] = [{ id: "q1", points: 100 }];
    expect(() => redistributeWeights(questions, ["q1"])).toThrow(
      /no remaining questions/,
    );
  });

  it("is a no-op (still sums to 100) when nothing is excluded", () => {
    const questions: WeightedQuestion[] = [
      { id: "q1", points: 60 },
      { id: "q2", points: 40 },
    ];
    const result = redistributeWeights(questions, []);
    expect(sum(result)).toBe(100);
  });
});
