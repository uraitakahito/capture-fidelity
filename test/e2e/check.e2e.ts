import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkWacz } from "../../src/check/check.js";
import { DEFAULT_THRESHOLDS } from "../../src/check/judge.js";
import type { ReplayHost } from "../../src/replay/host.js";
import type { Replayer } from "../../src/replay/replayer.js";
import { dropRecords } from "./drop-records.js";
import { connect, fixture, startHost, STRICT } from "./helpers.js";

const PAGES = "http://192.168.212.1:18520";

let host: ReplayHost;
let replayer: Replayer;

beforeAll(async () => {
  host = await startHost();
  replayer = await connect(host, "isolated");
  await replayer.assertIsolated();
});

afterAll(async () => {
  await replayer.close();
  await host.close();
});

/** 再生した回数を数える、再生の部品。 */
const countingReplays = (): {
  replayer: Pick<Replayer, "product" | "replay">;
  count: () => number;
} => {
  let replays = 0;
  return {
    replayer: {
      product: replayer.product,
      replay: (request) => {
        replays += 1;
        return replayer.replay(request);
      },
    },
    count: () => replays,
  };
};

describe("動かないページ", () => {
  it("再生の絵は、撮った時の絵と 1 画素も違わない (「同じ」)", async () => {
    const result = await checkWacz(await fixture("static"), replayer, STRICT);

    expect(result.report.verdict).toEqual({ verdict: "same" });
    expect(result.report.numbers).toMatchObject({
      total: 1280 * 800,
      compared: 1280 * 800,
      different: 0,
    });
    // service worker が、記録から答えている (ページ・CSS・絵)
    expect(result.report.replay?.requests.total).toBeGreaterThanOrEqual(3);
    expect(result.report.replay?.notFound).toBe(false);
  });

  it("撮った時に「静まった」で終えたページは、再生でも静まって終わる (最長まで待たない)", async () => {
    // 1 度目は、ビューアの帯の高さを測って開き直す。2 度目からの再生でも、静まる事を見る
    const first = await checkWacz(await fixture("static"), replayer, STRICT);
    const second = await checkWacz(await fixture("static"), replayer, STRICT);

    for (const result of [first, second]) {
      expect(result.report.replay?.capturedEndedBy).toBe("quiet");
      expect(result.report.replay?.settle.endedBy).toBe("quiet");
      expect(result.report.verdict).toEqual({ verdict: "same" });
    }
  });

  it("CSS の記録を抜いた WACZ は「違いあり」", async () => {
    const css = `${PAGES}/static/style.css`;
    const wacz = dropRecords(await fixture("static"), [css]);
    const counting = countingReplays();

    const result = await checkWacz(wacz, counting.replayer, STRICT);

    expect(result.report.verdict).toEqual({ verdict: "differs", reason: "pixels" });
    // 「違いあり」は、2 度再生して決める。動かないページなので、2 度とも同じだけ違う
    expect(counting.count()).toBe(2);
    const ratios = result.report.attempts?.map((attempt) => attempt.differentRatio);
    expect(ratios).toEqual([
      result.report.numbers?.differentRatio,
      result.report.numbers?.differentRatio,
    ]);
    // ページそのものは開けている (違いは、抜いた記録から来ている)
    expect(result.report.replay?.notFound).toBe(false);
    expect(result.report.replay?.requests.failed).toContainEqual({
      status: 404,
      url: css,
      recordedStatus: undefined,
    });
  });

  it("絵の記録を抜いた WACZ は「違いあり」", async () => {
    const image = `${PAGES}/static/picture.png`;
    const wacz = dropRecords(await fixture("static"), [image]);

    const result = await checkWacz(wacz, replayer, STRICT);

    expect(result.report.verdict).toEqual({ verdict: "differs", reason: "pixels" });
    expect(result.report.replay?.notFound).toBe(false);
    expect(result.report.replay?.requests.failed).toContainEqual({
      status: 404,
      url: image,
      recordedStatus: undefined,
    });
  });
});

describe("倍率 2 で撮ったページ", () => {
  // BrowserHive の節目の絵は、倍率に依らず窓の大きさ (1280 × 800) で残る。再生の絵も、その大きさで撮る。
  // 撮った時の絵は Chromium が、再生の絵は sharp が圧縮するので、画素までは同じにならない。既定の線で見る
  it("再生の絵は、撮った時の絵と合う (「同じ」)", async () => {
    const result = await checkWacz(await fixture("static-2x"), replayer, DEFAULT_THRESHOLDS);

    expect(result.report.verdict).toEqual({ verdict: "same" });
    expect(result.report.numbers).toMatchObject({ total: 1280 * 800, compared: 1280 * 800 });
  });

  it("絵の記録を抜いた WACZ は「違いあり」", async () => {
    const wacz = dropRecords(await fixture("static-2x"), [`${PAGES}/static/picture.png`]);

    const result = await checkWacz(wacz, replayer, DEFAULT_THRESHOLDS);

    expect(result.report.verdict).toEqual({ verdict: "differs", reason: "pixels" });
    expect(result.report.replay?.notFound).toBe(false);
  });
});

describe("撮った時の絵の無い WACZ", () => {
  it("再生せずに「判じられない」", async () => {
    const counting = countingReplays();

    const result = await checkWacz(await fixture("static-no-picture"), counting.replayer, STRICT);

    expect(result.report.verdict).toEqual({
      verdict: "undetermined",
      reason: "no-picture",
      detail: "disabled",
    });
    expect(counting.count()).toBe(0);
  });
});

describe("先頭が動画のページ", () => {
  it("動画の所を外し、比べられた広さを出す", async () => {
    const result = await checkWacz(await fixture("video"), replayer, STRICT);

    expect(result.report.replay?.moving).toEqual([
      { kind: "video", rect: { x: 0, y: 0, width: 1280, height: 400 } },
    ]);
    expect(result.report.numbers).toMatchObject({
      total: 1280 * 800,
      compared: 1280 * 400,
      comparedRatio: 0.5,
    });
  });
});
