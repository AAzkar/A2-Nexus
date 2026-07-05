import type { CorrectiveActionStatus } from "./types";

/**
 * Mirrors the SQL `transition_corrective_action()` function in
 * supabase/migrations/005_corrective_action_transitions.sql exactly — same
 * legal-transition table, same evidence requirement, same role gating.
 * CLAUDE.md requires these two stay in lockstep, proven by a parity test
 * running both against the same fixtures (supabase/test/verify_corrective_actions.cjs).
 */
export const CORRECTIVE_ACTION_TRANSITIONS: Record<
  CorrectiveActionStatus,
  CorrectiveActionStatus[]
> = {
  open: ["in_progress"],
  in_progress: ["awaiting_verification"],
  awaiting_verification: ["closed", "in_progress"],
  closed: ["open"],
};

export function isLegalCorrectiveActionTransition(
  from: CorrectiveActionStatus,
  to: CorrectiveActionStatus,
): boolean {
  return CORRECTIVE_ACTION_TRANSITIONS[from].includes(to);
}

export interface CorrectiveActionTransitionInput {
  from: CorrectiveActionStatus;
  to: CorrectiveActionStatus;
  /** a2_management or super_admin */
  isManagement: boolean;
  /** the corrective_action's owner_id, or a cleaner assigned to its site */
  isOwnerOrAssignedCleaner: boolean;
  /** resolution_evidence_url already set, or supplied with this call */
  hasResolutionEvidence: boolean;
}

/**
 * Management-only transitions: awaiting_verification -> closed,
 * awaiting_verification -> in_progress (verification rejected), and
 * closed -> open (reopen). Everything else legal in
 * CORRECTIVE_ACTION_TRANSITIONS is available to the action's owner or an
 * assigned cleaner too. The evidence requirement on
 * in_progress -> awaiting_verification applies uniformly regardless of role.
 */
const MANAGEMENT_ONLY_TRANSITIONS: Array<
  [CorrectiveActionStatus, CorrectiveActionStatus]
> = [
  ["awaiting_verification", "closed"],
  ["awaiting_verification", "in_progress"],
  ["closed", "open"],
];

export function canTransitionCorrectiveAction(
  input: CorrectiveActionTransitionInput,
): boolean {
  const { from, to, isManagement, isOwnerOrAssignedCleaner, hasResolutionEvidence } =
    input;

  if (!isLegalCorrectiveActionTransition(from, to)) return false;

  if (from === "in_progress" && to === "awaiting_verification" && !hasResolutionEvidence) {
    return false;
  }

  const isManagementOnly = MANAGEMENT_ONLY_TRANSITIONS.some(
    ([f, t]) => f === from && t === to,
  );
  if (isManagementOnly) return isManagement;

  return isManagement || isOwnerOrAssignedCleaner;
}
