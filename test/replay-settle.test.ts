import { describe, expect, it } from "vitest";
import {
  POLL_MS,
  type SettleLimits,
  type SettleSample,
  settleState,
  TAIL_MS,
  waitSettled,
} from "../src/replay/settle.js";

const LIMITS: SettleLimits = { minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 };

/** load はすぐ済み、通信も DOM も、初めから動いていない観測。 */
const quietAt = (elapsedMs: number, overrides: Partial<SettleSample> = {}): SettleSample => ({
  elapsedMs,
  loadedAtMs: 0,
  inflight: 0,
  lastNetworkMs: 0,
  lastDomMs: 0,
  ...overrides,
});

describe("settleState", () => {
  it("静かな間は、最短の後から数える (初めから静かでも、静まるのは最短 + quietMs)", () => {
    expect(settleState(LIMITS, quietAt(1000))).toBe("wait");
    expect(settleState(LIMITS, quietAt(1999))).toBe("wait");
    expect(settleState(LIMITS, quietAt(2000))).toBe("quiet");
  });

  it("load が最短より遅ければ、静かな間は load の後から数える", () => {
    expect(settleState(LIMITS, quietAt(2400, { loadedAtMs: 1500 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(2500, { loadedAtMs: 1500 }))).toBe("quiet");
  });

  it("load が済むまでは、静かでも待つ", () => {
    expect(settleState(LIMITS, quietAt(2500, { loadedAtMs: undefined }))).toBe("wait");
  });

  it("最短の後に通信が動いたら、そこから quietMs の間静かになるまで待つ", () => {
    expect(settleState(LIMITS, quietAt(2100, { lastNetworkMs: 1200 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(2200, { lastNetworkMs: 1200 }))).toBe("quiet");
  });

  it("動いている要求が在る間は、静かと見ない", () => {
    expect(settleState(LIMITS, quietAt(2500, { inflight: 1 }))).toBe("wait");
  });

  it("networkConcurrency までの要求は、動いていても静かと見る", () => {
    const limits = { ...LIMITS, networkConcurrency: 1 };

    expect(settleState(limits, quietAt(2500, { inflight: 1 }))).toBe("quiet");
    expect(settleState(limits, quietAt(2500, { inflight: 2 }))).toBe("wait");
  });

  it("最短の後に DOM が変わったら、そこから quietMs の間静かになるまで待つ", () => {
    expect(settleState(LIMITS, quietAt(2100, { lastDomMs: 1200 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(2200, { lastDomMs: 1200 }))).toBe("quiet");
  });

  it("DOM を読めない間は、静かと見ない", () => {
    expect(settleState(LIMITS, quietAt(2500, { lastDomMs: undefined }))).toBe("wait");
  });

  it("最長に当たったら、動いていても、load が済んでいなくても終える (deadline)", () => {
    expect(settleState(LIMITS, quietAt(2999, { inflight: 3 }))).toBe("wait");
    expect(settleState(LIMITS, quietAt(3000, { inflight: 3 }))).toBe("deadline");
    expect(settleState(LIMITS, quietAt(3000, { loadedAtMs: undefined }))).toBe("deadline");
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

  it("静まったら quiet で終え、尾を置いて、待った長さ (尾を含む) を返す", async () => {
    const result = await run((elapsedMs) => quietAt(elapsedMs, { lastNetworkMs: 1450 }));

    expect(result.endedBy).toBe("quiet");
    expect(result.waitedMs).toBe(2500 + TAIL_MS);
    // 観測の間の眠りと、終わりの尾
    expect(result.slept.slice(0, -1).every((ms) => ms === POLL_MS)).toBe(true);
    expect(result.slept.at(-1)).toBe(TAIL_MS);
  });

  it("動き続けるページは、最長で deadline になる (尾は、その時も置く)", async () => {
    const result = await run((elapsedMs) => quietAt(elapsedMs, { lastDomMs: elapsedMs }));

    expect(result.endedBy).toBe("deadline");
    expect(result.waitedMs).toBe(3000 + TAIL_MS);
    expect(result.slept.at(-1)).toBe(TAIL_MS);
  });
});
