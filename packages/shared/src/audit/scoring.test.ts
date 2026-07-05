import { describe, expect, it } from "vitest";
import { computeAuditScore } from "./scoring";
import type { ScoringQuestion, ScoringResponse } from "./types";

const QUESTIONS: ScoringQuestion[] = [
  { id: "q1", points: 25 },
  { id: "q2", points: 25 },
  { id: "q3", points: 25 },
  { id: "q4", points: 25 },
];

describe("computeAuditScore", () => {
  it("scores a simple pass/fail mix out of 100", () => {
    const responses: ScoringResponse[] = [
      { question_id: "q1", result: "pass" },
      { question_id: "q2", result: "pass" },
      { question_id: "q3", result: "pass" },
      { question_id: "q4", result: "fail" },
    ];
    const result = computeAuditScore(QUESTIONS, responses, 70);
    expect(result.score).toBe(75);
    expect(result.passed).toBe(true);
  });

  it("fails when score is below the passing threshold", () => {
    const responses: ScoringResponse[] = [
      { question_id: "q1", result: "pass" },
      { question_id: "q2", result: "pass" },
      { question_id: "q3", result: "pass" },
      { question_id: "q4", result: "fail" },
    ];
    const result = computeAuditScore(QUESTIONS, responses, 80);
    expect(result.score).toBe(75);
    expect(result.passed).toBe(false);
  });

  it("all-fail case scores 0 and fails", () => {
    const responses: ScoringResponse[] = QUESTIONS.map((q) => ({
      question_id: q.id,
      result: "fail" as const,
    }));
    const result = computeAuditScore(QUESTIONS, responses);
    expect(result.score).toBe(0);
    expect(result.passed).toBe(false);
    expect(result.earnedPoints).toBe(0);
    expect(result.applicablePoints).toBe(100);
  });

  it("NA-heavy case rescales out of only the applicable points", () => {
    const responses: ScoringResponse[] = [
      { question_id: "q1", result: "na" },
      { question_id: "q2", result: "na" },
      { question_id: "q3", result: "pass" },
      { question_id: "q4", result: "fail" },
    ];
    const result = computeAuditScore(QUESTIONS, responses);
    // Only q3 (pass) and q4 (fail) are applicable: 25 of 50 = 50%.
    expect(result.applicablePoints).toBe(50);
    expect(result.earnedPoints).toBe(25);
    expect(result.score).toBe(50);
  });

  it("all-NA audit is a vacuous pass", () => {
    const responses: ScoringResponse[] = QUESTIONS.map((q) => ({
      question_id: q.id,
      result: "na" as const,
    }));
    const result = computeAuditScore(QUESTIONS, responses);
    expect(result.applicablePoints).toBe(0);
    expect(result.score).toBe(100);
    expect(result.passed).toBe(true);
  });

  it("handles the seeded template's uneven weights without rounding drift", () => {
    const questions: ScoringQuestion[] = [
      { id: "a", points: 4 },
      { id: "b", points: 3 },
      { id: "c", points: 3 },
    ];
    const responses: ScoringResponse[] = [
      { question_id: "a", result: "pass" },
      { question_id: "b", result: "fail" },
      { question_id: "c", result: "pass" },
    ];
    const result = computeAuditScore(questions, responses);
    // 7 of 10 points = 70%.
    expect(result.score).toBe(70);
  });

  it("throws on a response referencing an unknown question", () => {
    expect(() =>
      computeAuditScore(QUESTIONS, [{ question_id: "nope", result: "pass" }]),
    ).toThrow(/Unknown question_id/);
  });
});
