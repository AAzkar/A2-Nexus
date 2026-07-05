import { describe, expect, it } from "vitest";
import {
  CORRECTIVE_ACTION_TRANSITIONS,
  canTransitionCorrectiveAction,
  isLegalCorrectiveActionTransition,
} from "./caTransitions";
import type { CorrectiveActionStatus } from "./types";

const ALL_STATUSES: CorrectiveActionStatus[] = [
  "open",
  "in_progress",
  "awaiting_verification",
  "closed",
];

const MANAGEMENT = {
  isManagement: true,
  isOwnerOrAssignedCleaner: false,
  hasResolutionEvidence: true,
};
const OWNER_CLEANER = {
  isManagement: false,
  isOwnerOrAssignedCleaner: true,
  hasResolutionEvidence: true,
};
const UNRELATED_CLEANER = {
  isManagement: false,
  isOwnerOrAssignedCleaner: false,
  hasResolutionEvidence: true,
};

describe("CORRECTIVE_ACTION_TRANSITIONS map sanity", () => {
  it("has a defined entry for every status", () => {
    for (const status of ALL_STATUSES) {
      expect(CORRECTIVE_ACTION_TRANSITIONS[status]).toBeDefined();
    }
  });
});

describe("isLegalCorrectiveActionTransition", () => {
  it("accepts the legal transitions", () => {
    expect(isLegalCorrectiveActionTransition("open", "in_progress")).toBe(true);
    expect(isLegalCorrectiveActionTransition("in_progress", "awaiting_verification")).toBe(true);
    expect(isLegalCorrectiveActionTransition("awaiting_verification", "closed")).toBe(true);
    expect(isLegalCorrectiveActionTransition("awaiting_verification", "in_progress")).toBe(true);
    expect(isLegalCorrectiveActionTransition("closed", "open")).toBe(true);
  });

  it("rejects illegal jumps regardless of role", () => {
    expect(isLegalCorrectiveActionTransition("open", "closed")).toBe(false);
    expect(isLegalCorrectiveActionTransition("open", "awaiting_verification")).toBe(false);
    expect(isLegalCorrectiveActionTransition("in_progress", "open")).toBe(false);
    expect(isLegalCorrectiveActionTransition("in_progress", "closed")).toBe(false);
    expect(isLegalCorrectiveActionTransition("closed", "in_progress")).toBe(false);
    expect(isLegalCorrectiveActionTransition("closed", "awaiting_verification")).toBe(false);
  });

  it("rejects same-state for every status", () => {
    for (const status of ALL_STATUSES) {
      expect(isLegalCorrectiveActionTransition(status, status)).toBe(false);
    }
  });
});

describe("canTransitionCorrectiveAction", () => {
  it("owner/assigned cleaner can do open -> in_progress", () => {
    expect(
      canTransitionCorrectiveAction({ from: "open", to: "in_progress", ...OWNER_CLEANER }),
    ).toBe(true);
  });

  it("owner/assigned cleaner can do in_progress -> awaiting_verification with evidence", () => {
    expect(
      canTransitionCorrectiveAction({
        from: "in_progress",
        to: "awaiting_verification",
        ...OWNER_CLEANER,
      }),
    ).toBe(true);
  });

  it("owner/assigned cleaner cannot perform management-only transitions", () => {
    expect(
      canTransitionCorrectiveAction({
        from: "awaiting_verification",
        to: "closed",
        ...OWNER_CLEANER,
      }),
    ).toBe(false);
    expect(
      canTransitionCorrectiveAction({
        from: "awaiting_verification",
        to: "in_progress",
        ...OWNER_CLEANER,
      }),
    ).toBe(false);
    expect(canTransitionCorrectiveAction({ from: "closed", to: "open", ...OWNER_CLEANER })).toBe(
      false,
    );
  });

  it("an unrelated cleaner can do nothing", () => {
    for (const status of ALL_STATUSES) {
      for (const next of CORRECTIVE_ACTION_TRANSITIONS[status]) {
        expect(
          canTransitionCorrectiveAction({ from: status, to: next, ...UNRELATED_CLEANER }),
        ).toBe(false);
      }
    }
  });

  it("management can perform every legal transition", () => {
    for (const status of ALL_STATUSES) {
      for (const next of CORRECTIVE_ACTION_TRANSITIONS[status]) {
        expect(canTransitionCorrectiveAction({ from: status, to: next, ...MANAGEMENT })).toBe(
          true,
        );
      }
    }
  });

  it("rejects in_progress -> awaiting_verification without evidence, for both roles", () => {
    expect(
      canTransitionCorrectiveAction({
        from: "in_progress",
        to: "awaiting_verification",
        ...MANAGEMENT,
        hasResolutionEvidence: false,
      }),
    ).toBe(false);
    expect(
      canTransitionCorrectiveAction({
        from: "in_progress",
        to: "awaiting_verification",
        ...OWNER_CLEANER,
        hasResolutionEvidence: false,
      }),
    ).toBe(false);
  });

  it("rejects illegal jumps regardless of role/evidence", () => {
    expect(canTransitionCorrectiveAction({ from: "open", to: "closed", ...MANAGEMENT })).toBe(
      false,
    );
  });
});
