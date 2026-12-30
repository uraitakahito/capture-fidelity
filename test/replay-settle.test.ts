import { describe, expect, it } from "vitest";
import {
  POLL_MS,
  type SettleLimits,
  type SettleSample,
  settleState,
  waitSettled,
} from "../src/replay/settle.js";

const LIMITS: SettleLimits = { minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 };

/** 通信も DOM も、load から動いていない観測。 */
const quietAt = (elapsedMs: number, overrides: Partial<SettleSample> = {}): SettleSample => ({
  elapsedMs,
  inflight: 0,
  lastNetworkMs: 0,
  lastDomMs: 0,
  ...overrides,
});

describe("settleState", () => {
  it("最短までは、静かでも待つ", () => {
    expect(settleState(LIMITS, quietAt(999))).toBe("wait");
    expect(settleState(LIMITS, quietAt(1000))).toBe("quiet");
  });

  it("通信が動いた後は、quietMs の間静かになるまで待つ", () => {
    expect(settleState(LIMITS, quietAt(1500, { lastNetworkMs: 600 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(1600, { lastNetworkMs: 600 }))).toBe("quiet");
  });

  it("動いている要求が在る間は、静かと見ない", () => {
    expect(settleState(LIMITS, quietAt(2000, { inflight: 1 }))).toBe("wait");
  });

  it("networkConcurrency までの要求は、動いていても静かと見る", () => {
    const limits = { ...LIMITS, networkConcurrency: 1 };

    expect(settleState(limits, quietAt(2000, { inflight: 1 }))).toBe("quiet");
    expect(settleState(limits, quietAt(2000, { inflight: 2 }))).toBe("wait");
  });

  it("DOM が変わった後は、quietMs の間静かになるまで待つ", () => {
    expect(settleState(LIMITS, quietAt(1500, { lastDomMs: 600 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(1600, { lastDomMs: 600 }))).toBe("quiet");
  });

  it("DOM を読めない間は、静かと見ない", () => {
    expect(settleState(LIMITS, quietAt(2000, { lastDomMs: undefined }))).toBe("wait");
  });

  it("最長に当たったら、動いていても終える (deadline)", () => {
    expect(settleState(LIMITS, quietAt(2999, { inflight: 3 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(3000, { inflight: 3 }))).toBe("deadline");
  });
});

describe("waitSettled", () => {
  /** 時計を手で進める。observe は、その時の時計で観測を作る。 */
  const run = (
    sampleAt: (elapsedMs: number) => SettleSample,
  ): Promise<{ endedBy: string; waitedMs: number; slept: number[] }> => {
    let clock = 0;
    const slept: number[] = [];
    return waitSettled(
      LIMITS,
      () => Promise.resolve(sampleAt(clock)),
      (ms) => {
        slept.push(ms);
        clock += ms;
        return Promise.resolve();
      },
    ).then((result) => ({ ...result, slept }));
  };

  it("静まったら quiet で終え、待った長さを返す", async () => {
    const result = await run((elapsedMs) => quietAt(elapsedMs, { lastNetworkMs: 450 }));

    expect(result.endedBy).toBe("quiet");
    expect(result.waitedMs).toBe(1500);
    expect(result.slept.every((ms) => ms === POLL_MS)).toBe(true);
  });

  it("動き続けるページは、最長で deadline になる", async () => {
    const result = await run((elapsedMs) => quietAt(elapsedMs, { lastDomMs: elapsedMs }));

    expect(result.endedBy).toBe("deadline");
    expect(result.waitedMs).toBe(3000);
  });
});
