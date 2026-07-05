import { describe, expect, it } from "vitest";
import { computeBackoffDelayMs, DEFAULT_BACKOFF } from "./backoff";

describe("computeBackoffDelayMs", () => {
  it("grows roughly exponentially before the cap", () => {
    for (const attempt of [0, 1, 2, 3]) {
      const nominal = DEFAULT_BACKOFF.baseMs * 2 ** attempt;
      const jitter = nominal * DEFAULT_BACKOFF.jitterRatio;
      const delay = computeBackoffDelayMs(attempt);
      expect(delay).toBeGreaterThanOrEqual(Math.round(nominal - jitter));
      expect(delay).toBeLessThanOrEqual(Math.round(nominal + jitter));
    }
  });

  it("never exceeds the cap even at high attempt counts", () => {
    for (const attempt of [10, 20, 50]) {
      expect(computeBackoffDelayMs(attempt)).toBeLessThanOrEqual(
        DEFAULT_BACKOFF.capMs,
      );
    }
  });

  it("never returns a negative delay", () => {
    for (let attempt = 0; attempt < 30; attempt++) {
      expect(computeBackoffDelayMs(attempt)).toBeGreaterThanOrEqual(0);
    }
  });

  it("rejects negative attempt numbers", () => {
    expect(() => computeBackoffDelayMs(-1)).toThrow(RangeError);
  });

  it("respects custom options", () => {
    const delay = computeBackoffDelayMs(0, {
      baseMs: 500,
      capMs: 1000,
      jitterRatio: 0,
    });
    expect(delay).toBe(500);
  });
});
