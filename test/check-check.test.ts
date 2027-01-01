import { describe, expect, it } from "vitest";
import { type CheckResult, checkWacz } from "../src/check/check.js";
import type { Thresholds } from "../src/check/judge.js";
import { encodeLosslessWebp } from "../src/compare/image.js";
import type { Pixels } from "../src/compare/pixels.js";
import {
  ReplayError,
  type Replayer,
  type ReplayRequest,
  type ReplayResult,
} from "../src/replay/replayer.js";
import {
  capture,
  captureWithout,
  datapackage,
  makeWacz,
  PAGE_DATE,
  PAGE_URL,
  pageRecord,
  SHOT_DATE,
  SHOT_RECORD,
  SHOT_URL,
  shotRecord,
} from "./helpers/wacz.js";

const THRESHOLDS: Thresholds = { tolerance: 0, maxDifferentRatio: 0, minComparedRatio: 0.5 };
const PRODUCT = "Chrome/156.0.8078.79";
const SIZE = 16;

/** 1 色の絵。corner を渡すと、左上の 4x4 だけを別の色にする。 */
const picture = (
  color: [number, number, number],
  corner?: [number, number, number],
): Promise<Uint8Array> => {
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const [r, g, b] = corner !== undefined && x < 4 && y < 4 ? corner : color;
      data.set([r, g, b, 255], (y * SIZE + x) * 4);
    }
  }
  const pixels: Pixels = { width: SIZE, height: SIZE, data };
  return encodeLosslessWebp(pixels);
};

const WHITE: [number, number, number] = [255, 255, 255];
const RED: [number, number, number] = [255, 0, 0];

/** 窓を、試験の絵の大きさ (16x16) にした設定。倍率は、渡した並び。 */
const settings = (devicePixelRatios: number[] = [1]): Record<string, unknown> => ({
  settings: { viewport: { width: SIZE, height: SIZE }, devicePixelRatios },
});

/** 撮った時の絵を入れた、作り物の WACZ。窓は、絵と同じ 16x16。 */
const waczWith = (
  webp: Uint8Array,
  captureFields: Record<string, unknown> = capture(settings()),
  records = [pageRecord(), shotRecord(webp)],
): Uint8Array =>
  makeWacz({
    records,
    datapackage: datapackage({
      ...captureFields,
      screenshots: [
        {
          stage: "after-load",
          url: SHOT_URL,
          date: SHOT_DATE,
          record: SHOT_RECORD,
          bytes: webp.length,
        },
      ],
    }),
  });

const shown = (webp: Uint8Array, overrides: Partial<ReplayResult> = {}): ReplayResult => ({
  webp,
  settle: { endedBy: "quiet", waitedMs: 1100 },
  moving: [],
  notFound: false,
  requests: { total: 3, failed: [] },
  outside: [],
  scrollbarsHidden: true,
  ...overrides,
});

/** 作り物の再生。呼ばれた回を控える。答えを並べて渡すと、呼ばれた順に返す (足りなければ、最後の物)。 */
const replayerOf = (
  answers: ReplayResult | Error | (ReplayResult | Error)[],
  product = PRODUCT,
): Pick<Replayer, "product" | "replay"> & { calls: ReplayRequest[] } => {
  const calls: ReplayRequest[] = [];
  const queue = Array.isArray(answers) ? answers : [answers];
  return {
    product,
    calls,
    replay: (request) => {
      const answer = queue[Math.min(calls.length, queue.length - 1)];
      calls.push(request);
      if (answer === undefined) throw new Error("答えが無い");
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
};

const verdictOf = (result: CheckResult): unknown => result.report.verdict;

describe("checkWacz", () => {
  it("撮った時の絵と再生の絵が同じなら「同じ」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "same" });
    expect(result.report.numbers).toMatchObject({
      total: 256,
      compared: 256,
      different: 0,
    });
    expect(result.report.page).toEqual({ url: PAGE_URL, date: PAGE_DATE });
    expect(result.report.browser).toEqual({ captured: PRODUCT, replayed: PRODUCT });
    expect(result.pictures.captured).toEqual(white);
    // 撮った時の絵の在り処 (頼む側が、WACZ から位置で読むための物)
    expect(result.captured).toEqual({
      recordId: expect.stringMatching(/^urn:uuid:/) as unknown,
      bytes: white.length,
      waczOffset: expect.any(Number) as unknown,
      waczLength: expect.any(Number) as unknown,
    });
    expect(result.pictures.replayed).toEqual(white);
    expect(result.pictures.diff).toBeDefined();
  });

  it("再生には、撮ったページ・時刻・窓・倍率・待ちの長さを渡す", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));
    const wacz = waczWith(white);

    await checkWacz(wacz, replayer, THRESHOLDS);

    expect(replayer.calls).toHaveLength(1);
    expect(replayer.calls[0]).toMatchObject({
      wacz,
      pageUrl: PAGE_URL,
      timestamp: "20261226183533",
      viewport: { width: SIZE, height: SIZE },
      devicePixelRatio: 1,
      limits: { minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 },
    });
  });

  it("絵が違えば「違いあり」で、違った画素の数を出す", async () => {
    const replayer = replayerOf(shown(await picture(WHITE, RED)));

    const result = await checkWacz(waczWith(await picture(WHITE)), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "pixels" });
    expect(result.report.numbers).toMatchObject({ different: 16, differentRatio: 16 / 256 });
  });

  it("動く所は比べから外す (そこだけが違う絵は「同じ」)", async () => {
    const replayer = replayerOf(
      shown(await picture(WHITE, RED), {
        moving: [{ kind: "video", rect: { x: 0, y: 0, width: 4, height: 4 } }],
      }),
    );

    const result = await checkWacz(waczWith(await picture(WHITE)), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "same" });
    expect(result.report.numbers).toMatchObject({ compared: 240, different: 0 });
  });

  it("動く所が広く、比べられる所が足りなければ「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(
      shown(white, { moving: [{ kind: "canvas", rect: { x: 0, y: 0, width: 16, height: 12 } }] }),
    );

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "too-little-compared" });
  });

  it("ビューアが「記録に無い」と出したら「違いあり」", async () => {
    const white = await picture(WHITE);

    const result = await checkWacz(
      waczWith(white),
      replayerOf(shown(white, { notFound: true })),
      THRESHOLDS,
    );

    expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "not-found" });
  });

  it("撮った時の絵が無い WACZ は、再生せずに「判じられない」", async () => {
    const replayer = replayerOf(shown(await picture(WHITE)));
    const wacz = makeWacz({
      records: [pageRecord()],
      datapackage: datapackage(
        capture({ screenshots: [{ stage: "after-load", skipped: "disabled" }] }),
      ),
    });

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "no-picture",
      detail: "disabled",
    });
    expect(replayer.calls).toHaveLength(0);
    expect(result.report.replay).toBeUndefined();
    expect(result.pictures).toEqual({});
  });

  it("絵の項目の無い WACZ も、再生せずに「判じられない」", async () => {
    const replayer = replayerOf(shown(await picture(WHITE)));
    const wacz = makeWacz({
      records: [pageRecord()],
      datapackage: datapackage(capture({ screenshots: [] })),
    });

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "no-picture" });
    expect(replayer.calls).toHaveLength(0);
  });

  it("絵を取り出せない WACZ は、再生せずに「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));
    // 項目は 1 byte 長い絵を言う (レコードの本体と合わない)
    const wacz = makeWacz({
      records: [pageRecord(), shotRecord(white)],
      datapackage: datapackage(
        capture({
          screenshots: [
            {
              stage: "after-load",
              url: SHOT_URL,
              date: SHOT_DATE,
              record: SHOT_RECORD,
              bytes: white.length + 1,
            },
          ],
        }),
      ),
    });

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "picture-unreadable",
      detail: "record-mismatch",
    });
    expect(replayer.calls).toHaveLength(0);
  });

  it("WebP の頭だけで、絵として開けない物は、再生せずに「判じられない」", async () => {
    const replayer = replayerOf(shown(await picture(WHITE)));

    // makeWacz の既定の絵は、頭だけが WebP の 64 byte
    const result = await checkWacz(makeWacz(), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "picture-unreadable",
      detail: "not-an-image",
    });
    expect(replayer.calls).toHaveLength(0);
  });

  it("撮った Chromium と再生する Chromium のバージョンが違えば、再生せずに「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white), "Chrome/157.0.0.0");

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "browser-mismatch" });
    expect(result.report.browser).toEqual({ captured: PRODUCT, replayed: "Chrome/157.0.0.0" });
    expect(replayer.calls).toHaveLength(0);
    // 撮った時の絵は、報告に添える
    expect(result.pictures).toEqual({ captured: white });
  });

  it("撮った Chromium のバージョンが読めなければ、再生せずに「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));

    const result = await checkWacz(
      waczWith(white, captureWithout("browser")),
      replayer,
      THRESHOLDS,
    );

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "browser-mismatch" });
    expect(replayer.calls).toHaveLength(0);
  });

  it("待ち方の記録の無い WACZ は、再生せずに「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));

    const result = await checkWacz(waczWith(white, captureWithout("settle")), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "settle-unknown" });
    expect(replayer.calls).toHaveLength(0);
  });

  it("再生できなかった時は「判じられない」で、訳を添える", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(new ReplayError("frame-missing", "枠が出ない"));

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "replay-failed",
      detail: "frame-missing",
    });
    expect(replayer.calls).toHaveLength(1);
  });

  it("再生の誤りでない誤り (繋ぎが切れた など) は、判定にせずに投げる", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(new Error("Target closed"));

    await expect(checkWacz(waczWith(white), replayer, THRESHOLDS)).rejects.toThrow("Target closed");
  });

  it("「記録に無い」は、比べられない訳 (スクロールバー・絵の大きさ) より先に見る", async () => {
    const data = new Uint8Array(8 * 8 * 4).fill(255);
    const small = await encodeLosslessWebp({ width: 8, height: 8, data });
    const replayer = replayerOf(shown(small, { notFound: true, scrollbarsHidden: false }));

    const result = await checkWacz(waczWith(await picture(WHITE)), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "not-found" });
    expect(result.pictures.replayed).toEqual(small);
  });

  it("再生の絵が、絵として開けなければ「判じられない」", async () => {
    const replayer = replayerOf(shown(new Uint8Array([1, 2, 3])));

    const result = await checkWacz(waczWith(await picture(WHITE)), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "replay-failed",
      detail: "not-an-image",
    });
  });

  it("倍率をいくつも持つ取り込みは、最後の倍率で再生する (BrowserHive が絵を残す回)", async () => {
    // 絵は、倍率に依らず窓の大きさ (16x16)
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));

    const result = await checkWacz(
      waczWith(white, capture(settings([1, 2]))),
      replayer,
      THRESHOLDS,
    );

    expect(replayer.calls[0]?.devicePixelRatio).toBe(2);
    expect(verdictOf(result)).toEqual({ verdict: "same" });
  });

  it("撮った時の絵が、窓の大きさでなければ、再生せずに「判じられない」", async () => {
    // 窓は 16x16 なのに、絵は 32x32
    const data = new Uint8Array(32 * 32 * 4).fill(255);
    const large = await encodeLosslessWebp({ width: 32, height: 32, data });
    const replayer = replayerOf(shown(large));

    const result = await checkWacz(waczWith(large, capture(settings([2]))), replayer, THRESHOLDS);

    expect(result.report.verdict).toMatchObject({
      verdict: "undetermined",
      reason: "size-mismatch",
    });
    expect(replayer.calls).toHaveLength(0);
  });

  it("撮った時刻を読めない WACZ は、再生せずに「判じられない」", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));
    const wacz = makeWacz({
      records: [pageRecord(), shotRecord(white)],
      datapackage: datapackage(
        capture({
          ...settings(),
          screenshots: [
            {
              stage: "after-load",
              url: SHOT_URL,
              date: SHOT_DATE,
              record: SHOT_RECORD,
              bytes: white.length,
            },
          ],
        }),
        { mainPageDate: "2026-12-26 18:35" },
      ),
    });

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({ verdict: "undetermined", reason: "page-date-unreadable" });
    expect(replayer.calls).toHaveLength(0);
  });

  it("使えない線では、再生する前に断る", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white));

    await expect(
      checkWacz(waczWith(white), replayer, { ...THRESHOLDS, maxDifferentRatio: 2 }),
    ).rejects.toThrow(RangeError);
    expect(replayer.calls).toHaveLength(0);
  });

  it("スクロールバーを隠せなかった再生は「判じられない」(隠した絵とは比べられない)", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white, { scrollbarsHidden: false }));

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "replay-failed",
      detail: "scrollbars-not-hidden",
    });
    expect(result.report.numbers).toBeUndefined();
  });

  it("2 枚の絵の大きさが違えば「判じられない」", async () => {
    const data = new Uint8Array(8 * 8 * 4).fill(255);
    const small = await encodeLosslessWebp({ width: 8, height: 8, data });

    const result = await checkWacz(
      waczWith(await picture(WHITE)),
      replayerOf(shown(small)),
      THRESHOLDS,
    );

    expect(result.report.verdict).toMatchObject({
      verdict: "undetermined",
      reason: "size-mismatch",
    });
    expect(result.report.numbers).toBeUndefined();
    expect(result.pictures.diff).toBeUndefined();
  });

  it("誤りで返った要求に、その URL を記録した時の状態を添える", async () => {
    const white = await picture(WHITE);
    const missing = "http://fixtures.test:8080/favicon.ico";
    const wacz = waczWith(white, capture(settings()), [
      pageRecord(),
      { ...pageRecord(), targetUri: missing, recordId: "urn:uuid:2", status: "404" },
      shotRecord(white),
    ]);
    const replayer = replayerOf(
      shown(white, {
        requests: {
          total: 5,
          failed: [
            { status: 404, url: PAGE_URL },
            { status: 404, url: missing },
            { status: 404, url: "http://fixtures.test:8080/new.js" },
          ],
        },
      }),
    );

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(result.report.replay?.requests).toEqual({
      total: 5,
      failed: [
        // 撮った時は 200: 記録は在るのに、再生が返せていない
        { status: 404, url: PAGE_URL, recordedStatus: 200 },
        // 撮った時も 404: 再生は、記録のとおり
        { status: 404, url: missing, recordedStatus: 404 },
        // 索引に、同じ URL が無い
        { status: 404, url: "http://fixtures.test:8080/new.js", recordedStatus: undefined },
      ],
    });
  });

  it("同じ URL の記録に、誤りの物と誤りでない物が在れば、誤りでない方の状態を添える", async () => {
    const white = await picture(WHITE);
    const twice = "http://fixtures.test:8080/twice.css";
    const line = (recordId: string, status: string): ReturnType<typeof pageRecord> => ({
      ...pageRecord(),
      targetUri: twice,
      recordId,
      status,
    });
    // 並びに依らない事を、両方の順で見る
    for (const records of [
      [line("urn:uuid:2", "503"), line("urn:uuid:3", "200")],
      [line("urn:uuid:3", "200"), line("urn:uuid:2", "503")],
    ]) {
      const wacz = waczWith(white, capture(settings()), [
        pageRecord(),
        ...records,
        shotRecord(white),
      ]);
      const replayer = replayerOf(
        shown(white, { requests: { total: 2, failed: [{ status: 404, url: twice }] } }),
      );

      const result = await checkWacz(wacz, replayer, THRESHOLDS);

      expect(result.report.replay?.requests.failed).toEqual([
        { status: 404, url: twice, recordedStatus: 200 },
      ]);
    }
  });

  it("URL は、整えてから照らす (符号にした字・host の大小の違いでは、別の URL にしない)", async () => {
    const white = await picture(WHITE);
    const wacz = waczWith(white, capture(settings()), [
      pageRecord(),
      {
        ...pageRecord(),
        targetUri: "http://fixtures.test:8080/a?q=x%20y",
        recordId: "urn:uuid:2",
      },
      shotRecord(white),
    ]);
    const replayer = replayerOf(
      shown(white, {
        requests: {
          total: 2,
          failed: [{ status: 404, url: "http://FIXTURES.test:8080/a?q=x y" }],
        },
      }),
    );

    const result = await checkWacz(wacz, replayer, THRESHOLDS);

    expect(result.report.replay?.requests.failed[0]?.recordedStatus).toBe(200);
  });

  it("報告に、再生の待ちの終わり方と、撮った時の終わり方を載せる", async () => {
    const white = await picture(WHITE);
    const replayer = replayerOf(shown(white, { settle: { endedBy: "deadline", waitedMs: 3004 } }));

    const result = await checkWacz(waczWith(white), replayer, THRESHOLDS);

    expect(result.report.replay?.settle).toEqual({ endedBy: "deadline", waitedMs: 3004 });
    expect(result.report.replay?.capturedEndedBy).toBe("quiet");
  });
});

describe("checkWacz: 「違いあり」は、2 度とも違った時だけ", () => {
  /** 左上の 4x4 (16 画素) だけが違う絵と、全部が違う絵。 */
  const cornerDiffers = () => picture(WHITE, RED);
  const allDiffers = () => picture(RED);
  const checkWith = async (...answers: (ReplayResult | Error)[]) => {
    const replayer = replayerOf(answers);
    const result = await checkWacz(waczWith(await picture(WHITE)), replayer, THRESHOLDS);
    return { result, calls: replayer.calls };
  };

  it("「同じ」「判じられない」なら、1 度しか再生しない", async () => {
    const same = await checkWith(shown(await picture(WHITE)));
    const failed = await checkWith(new ReplayError("frame-missing", "枠が出ない"));

    expect(same.calls).toHaveLength(1);
    expect(same.result.report.attempts).toEqual([
      {
        verdict: { verdict: "same" },
        comparedRatio: 1,
        differentRatio: 0,
        settle: { endedBy: "quiet", waitedMs: 1100 },
        late: false,
      },
    ]);
    expect(failed.calls).toHaveLength(1);
    expect(failed.result.report.attempts).toEqual([
      { verdict: { verdict: "undetermined", reason: "replay-failed", detail: "frame-missing" } },
    ]);
  });

  it("2 度目が「同じ」なら「同じ」で、絵も数も 2 度目の物", async () => {
    const white = await picture(WHITE);

    const { result, calls } = await checkWith(shown(await allDiffers()), shown(white));

    expect(verdictOf(result)).toEqual({ verdict: "same" });
    expect(result.report.numbers?.different).toBe(0);
    expect(result.pictures.replayed).toEqual(white);
    // 2 度目も、1 度目と同じ頼みで再生する
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    // 1 度目が違った事は、残る
    expect(result.report.attempts).toMatchObject([
      { verdict: { verdict: "differs", reason: "pixels" }, differentRatio: 1 },
      { verdict: { verdict: "same" }, differentRatio: 0 },
    ]);
  });

  it("2 度目が「判じられない」なら「判じられない」 (再生に失敗した時も)", async () => {
    const wide = await checkWith(
      shown(await allDiffers()),
      shown(await picture(WHITE), {
        moving: [{ kind: "canvas", rect: { x: 0, y: 0, width: 16, height: 12 } }],
      }),
    );
    const failed = await checkWith(
      shown(await allDiffers()),
      new ReplayError("frame-missing", "枠が出ない"),
    );

    expect(verdictOf(wide.result)).toEqual({
      verdict: "undetermined",
      reason: "too-little-compared",
    });
    expect(verdictOf(failed.result)).toEqual({
      verdict: "undetermined",
      reason: "replay-failed",
      detail: "frame-missing",
    });
    // 再生の絵が無くても、1 度目が違った事は残る
    expect(failed.result.pictures.replayed).toBeUndefined();
    expect(failed.result.report.attempts).toMatchObject([
      { verdict: { verdict: "differs" } },
      { verdict: { verdict: "undetermined" } },
    ]);
  });

  it("2 度とも違えば「違いあり」で、どちらの順でも、違いの小さい方を見せる", async () => {
    const corner = shown(await cornerDiffers());
    const all = shown(await allDiffers());

    for (const answers of [
      [corner, all],
      [all, corner],
    ]) {
      const { result, calls } = await checkWith(...answers);

      expect(calls).toHaveLength(2);
      expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "pixels" });
      expect(result.report.numbers?.different).toBe(16);
      expect(result.pictures.replayed).toEqual(corner.webp);
    }
  });

  it("「記録に無い」は、絵の違いより大きい違いとして扱う", async () => {
    const missing = shown(await picture(WHITE), { notFound: true });
    const all = shown(await allDiffers());

    const mixed = [await checkWith(missing, all), await checkWith(all, missing)];
    const both = await checkWith(missing, missing);

    for (const { result } of mixed) {
      expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "pixels" });
    }
    expect(verdictOf(both.result)).toEqual({ verdict: "differs", reason: "not-found" });
  });

  it("2 度目の途中で繋ぎが切れたら、1 度目の「違いあり」を答えにせず、投げる", async () => {
    await expect(checkWith(shown(await allDiffers()), new Error("Target closed"))).rejects.toThrow(
      "Target closed",
    );
  });
});

describe("checkWacz: 待ちが延びた再生は数えない", () => {
  // 作り物の WACZ の最長は 3000 ms。尾の 100 ms と、許しの 300 ms を足した 3400 ms までは数える
  const LATE = { settle: { endedBy: "deadline", waitedMs: 3401 } } as const;
  const ON_TIME = { settle: { endedBy: "deadline", waitedMs: 3400 } } as const;
  const LATE_DIFFERS = { verdict: { verdict: "differs", reason: "pixels" }, late: true };
  const white = () => picture(WHITE);
  const red = () => picture(RED);
  const corner = () => picture(WHITE, RED);
  const checkWith = async (...answers: ReplayResult[]) => {
    const replayer = replayerOf(answers);
    const result = await checkWacz(waczWith(await white()), replayer, THRESHOLDS);
    return { result, replays: replayer.calls.length };
  };

  it("線のちょうどまでは数え、越えたら数えずにし直す", async () => {
    const onTime = await checkWith(shown(await white(), ON_TIME));
    const late = await checkWith(shown(await red(), LATE), shown(await white(), ON_TIME));

    expect(onTime.replays).toBe(1);
    expect(late.replays).toBe(2);
    expect(verdictOf(late.result)).toEqual({ verdict: "same" });
    expect(late.result.report.attempts).toMatchObject([
      LATE_DIFFERS,
      { verdict: { verdict: "same" }, late: false },
    ]);
  });

  it("延びた回は、「同じ」でも数えない", async () => {
    const broken = shown(await red());

    const { result, replays } = await checkWith(shown(await white(), LATE), broken, broken);

    expect(replays).toBe(3);
    expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "pixels" });
  });

  it("延びた回を挟んでも、数えた 2 度とも違えば「違いあり」で、数えた内の小さい方を見せる", async () => {
    const small = shown(await corner());
    const { result, replays } = await checkWith(
      shown(await red()),
      shown(await white(), { ...LATE, notFound: true }),
      shown(await corner(), LATE),
      small,
    );

    expect(replays).toBe(4);
    expect(verdictOf(result)).toEqual({ verdict: "differs", reason: "pixels" });
    expect(result.pictures.replayed).toEqual(small.webp);
  });

  it("4 度とも延びたら「判じられない」で、最後の回の絵と数を添える", async () => {
    const late = shown(await red(), LATE);
    const last = shown(await corner(), LATE);

    const { result, replays } = await checkWith(late, late, late, last);

    expect(replays).toBe(4);
    expect(verdictOf(result)).toEqual({
      verdict: "undetermined",
      reason: "replay-late",
      detail: "4 度の内 4 度の待ちが延びた",
    });
    expect(result.pictures.replayed).toEqual(last.webp);
    expect(result.report.numbers?.different).toBe(16);
    expect(result.report.attempts).toMatchObject([
      LATE_DIFFERS,
      LATE_DIFFERS,
      LATE_DIFFERS,
      LATE_DIFFERS,
    ]);
  });

  it("数えた「違いあり」が 1 つだけなら「判じられない」で、その回の絵と数を添える", async () => {
    const late = shown(await red(), LATE);
    const counted = shown(await corner());

    const { result, replays } = await checkWith(late, counted, late, late);

    expect(replays).toBe(4);
    expect(verdictOf(result)).toMatchObject({
      verdict: "undetermined",
      reason: "replay-late",
      detail: "4 度の内 3 度の待ちが延びた",
    });
    expect(result.pictures.replayed).toEqual(counted.webp);
  });
});
