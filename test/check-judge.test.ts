import { describe, expect, it } from "vitest";
import { checkThresholds, DEFAULT_THRESHOLDS, judge, type Thresholds } from "../src/check/judge.js";

const THRESHOLDS: Thresholds = { tolerance: 0, maxDifferentRatio: 0.01, minComparedRatio: 0.5 };
const SHOWN = { notFound: false };

describe("judge", () => {
  it("違いの割合が線を超えなければ「同じ」", () => {
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 1, differentRatio: 0 })).toEqual({
      verdict: "same",
    });
    // 線ちょうどは、超えていない
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 1, differentRatio: 0.01 })).toEqual({
      verdict: "same",
    });
  });

  it("違いの割合が線を超えたら「違いあり」", () => {
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 1, differentRatio: 0.011 })).toEqual({
      verdict: "differs",
      reason: "pixels",
    });
  });

  it("比べられた広さが線より小さければ、違いが 0 でも「判じられない」", () => {
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 0.49, differentRatio: 0 })).toEqual({
      verdict: "undetermined",
      reason: "too-little-compared",
    });
    // 線ちょうどは、足りている
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 0.5, differentRatio: 0 })).toEqual({
      verdict: "same",
    });
  });

  it("比べられた広さが足りなければ、違いが大きくても「判じられない」(違いありとは言わない)", () => {
    expect(judge(THRESHOLDS, SHOWN, { comparedRatio: 0.1, differentRatio: 0.9 })).toEqual({
      verdict: "undetermined",
      reason: "too-little-compared",
    });
  });

  it("ビューアが「記録に無い」と出したら、絵の数に依らず「違いあり」", () => {
    const notFound = { notFound: true };

    expect(judge(THRESHOLDS, notFound, { comparedRatio: 1, differentRatio: 0 })).toEqual({
      verdict: "differs",
      reason: "not-found",
    });
    expect(judge(THRESHOLDS, notFound, { comparedRatio: 0.1, differentRatio: 0 })).toEqual({
      verdict: "differs",
      reason: "not-found",
    });
  });
});

describe("DEFAULT_THRESHOLDS (線の既定)", () => {
  it("違いが 0.03% までは「同じ」、超えたら「違いあり」", () => {
    expect(judge(DEFAULT_THRESHOLDS, SHOWN, { comparedRatio: 1, differentRatio: 0.0003 })).toEqual({
      verdict: "same",
    });
    expect(judge(DEFAULT_THRESHOLDS, SHOWN, { comparedRatio: 1, differentRatio: 0.00031 })).toEqual(
      { verdict: "differs", reason: "pixels" },
    );
  });

  it("比べられた所が窓の半分より狭ければ「判じられない」(半分ちょうどは比べる)", () => {
    expect(judge(DEFAULT_THRESHOLDS, SHOWN, { comparedRatio: 0.4999, differentRatio: 0 })).toEqual({
      verdict: "undetermined",
      reason: "too-little-compared",
    });
    expect(judge(DEFAULT_THRESHOLDS, SHOWN, { comparedRatio: 0.5, differentRatio: 0 })).toEqual({
      verdict: "same",
    });
  });

  it("色の差の許しは 64 で、線として使える値", () => {
    expect(DEFAULT_THRESHOLDS.tolerance).toBe(64);
    expect(() => {
      checkThresholds(DEFAULT_THRESHOLDS);
    }).not.toThrow();
  });
});

describe("checkThresholds", () => {
  it("線が数でない・範囲の外なら断る (NaN の線は、何とも比べられず、黙って「同じ」になる)", () => {
    const bad: Partial<Thresholds>[] = [
      { tolerance: Number.NaN },
      { tolerance: -1 },
      { maxDifferentRatio: Number.NaN },
      { maxDifferentRatio: 1.5 },
      { maxDifferentRatio: -0.1 },
      { minComparedRatio: Number.NaN },
      { minComparedRatio: 2 },
    ];
    for (const fields of bad) {
      expect(() => {
        checkThresholds({ ...THRESHOLDS, ...fields });
      }, JSON.stringify(fields)).toThrow(RangeError);
    }
    expect(() => {
      checkThresholds(THRESHOLDS);
    }).not.toThrow();
  });

  it("judge も、使えない線では判じない", () => {
    expect(() =>
      judge({ ...THRESHOLDS, maxDifferentRatio: Number.NaN }, SHOWN, {
        comparedRatio: 1,
        differentRatio: 1,
      }),
    ).toThrow(RangeError);
  });
});
