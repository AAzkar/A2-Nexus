export type QuestionResult = "pass" | "fail" | "na";

export type CorrectiveActionStatus =
  | "open"
  | "in_progress"
  | "awaiting_verification"
  | "closed";

export interface ScoringQuestion {
  id: string;
  points: number;
}

export interface ScoringResponse {
  question_id: string;
  result: QuestionResult;
}

export interface AuditScoreResult {
  score: number;
  passed: boolean;
  earnedPoints: number;
  applicablePoints: number;
}

export interface WeightedQuestion {
  id: string;
  points: number;
}
