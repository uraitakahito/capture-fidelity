import { describe, expect, it } from "vitest";
import type { CheckResult } from "../src/check/check.js";
import { MAX_FAILED_LISTED, stripQuery, toAnswer } from "../src/service/answer.js";

const CONTEXT = { attemptId: "a-1", version: { viewer: "v0.14.0", judge: 1 }, elapsedMs: 1234 };
const THRESHOLDS = { tolerance: 64, maxDifferentRatio: 0.0003, minComparedRatio: 0.5 };
const BASE = {
  judgeVersion: 1,
  thresholds: THRESHOLDS,
  page: { url: "https://site.example/page?session=abc#top", date: "2026-12-30T00:00:00.000Z" },
  browser: { captured: "Chrome/156.0.0.0", replayed: "Chrome/156.0.0.0" },
};
const NUMBERS = {
  total: 100,
  compared: 100,
  different: 5,
  comparedRatio: 1,
  differentRatio: 0.05,
  rows: { top: 1, bottom: 2 },
};
const replayWith = (
  failed: { status: number; url: string; recordedStatus: number | undefined }[],
) => ({
  settle: { endedBy: "quiet" as const, waitedMs: 2100 },
  capturedEndedBy: "quiet" as const,
  moving: [],
  notFound: false,
  requests: { total: 10, failed },
  outside: ["https://other.example/a?key=1", "https://other.example/a?key=2"],
});
const ATTEMPTS = [0.35, 0.05].map((differentRatio) => ({
  verdict: { verdict: "differs" as const, reason: "pixels" as const },
  differentRatio,
}));
const WEBP = new Uint8Array([1, 2, 3]);

describe("stripQuery", () => {
  it("query・fragment・名乗りを落とす", () => {
    expect(stripQuery("https://user:pass@site.example:8443/a/b?x=1#y")).toBe(
      "https://site.example:8443/a/b",
    );
  });

  it("URL として読めなければ、空の字 (元の字を、そのまま出さない)", () => {
    expect(stripQuery("not a url?token=1")).toBe("");
  });
});

describe("toAnswer", () => {
  it("「違いあり」は、再生の絵と差の絵を base64 で入れ、URL から query を落とす", () => {
    const result: CheckResult = {
      report: {
        ...BASE,
        verdict: { verdict: "differs", reason: "pixels" },
        replay: replayWith([
          { status: 404, url: "https://site.example/a.css?v=1&token=x", recordedStatus: undefined },
        ]),
        numbers: NUMBERS,
        attempts: ATTEMPTS,
      },
      pictures: { captured: WEBP, replayed: WEBP, diff: WEBP },
      captured: { recordId: "urn:uuid:1", bytes: 3, waczOffset: 100, waczLength: 50 },
    };

    const answer = toAnswer(result, CONTEXT);

    expect(answer).toMatchObject({
      attemptId: "a-1",
      version: { viewer: "v0.14.0", judge: 1 },
      verdict: { verdict: "differs", reason: "pixels" },
      page: { url: "https://site.example/page" },
      numbers: { different: 5 },
      attempts: ATTEMPTS,
      capturedPicture: { recordId: "urn:uuid:1", waczOffset: 100, waczLength: 50 },
      pictures: { replayed: "AQID", diff: "AQID" },
      elapsedMs: 1234,
    });
    expect(answer.replay?.requests).toEqual({
      total: 10,
      failedCount: 1,
      failed: [{ status: 404, url: "https://site.example/a.css", recordedStatus: undefined }],
    });
    // 同じ宛先は、query を落とすと 1 つになる
    expect(answer.replay?.outside).toEqual(["https://other.example/a"]);
    // 答えのどこにも、query の字が残っていない
    expect(JSON.stringify(answer)).not.toMatch(/token|session|key=/);
    // 撮った時の絵そのものは、答えに入れない (WACZ の中の位置で指す)
    expect(Object.keys(answer.pictures)).toEqual(["replayed", "diff"]);
  });

  it("「同じ」は、再生の絵だけ (差の絵は入れない)", () => {
    const answer = toAnswer(
      {
        report: { ...BASE, verdict: { verdict: "same" }, replay: replayWith([]), numbers: NUMBERS },
        pictures: { captured: WEBP, replayed: WEBP, diff: WEBP },
      },
      CONTEXT,
    );

    expect(answer.pictures).toEqual({ replayed: "AQID" });
  });

  it("撮った時の絵が無い WACZ は、絵を 1 枚も入れない", () => {
    const answer = toAnswer(
      {
        report: {
          ...BASE,
          verdict: { verdict: "undetermined", reason: "no-picture", detail: "secret" },
        },
        pictures: {},
      },
      CONTEXT,
    );

    expect(answer.pictures).toEqual({});
    expect(answer.capturedPicture).toBeUndefined();
    expect(answer.replay).toBeUndefined();
  });

  it("誤りで返った要求が多い時は、頭から上限までを載せ、総数を別に載せる", () => {
    const failed = Array.from({ length: MAX_FAILED_LISTED + 5 }, (_, i) => ({
      status: 404,
      url: `https://site.example/${String(i)}`,
      recordedStatus: undefined,
    }));

    const answer = toAnswer(
      {
        report: {
          ...BASE,
          verdict: { verdict: "same" },
          replay: replayWith(failed),
          numbers: NUMBERS,
        },
        pictures: { replayed: WEBP },
      },
      CONTEXT,
    );

    expect(answer.replay?.requests.failedCount).toBe(MAX_FAILED_LISTED + 5);
    expect(answer.replay?.requests.failed).toHaveLength(MAX_FAILED_LISTED);
  });
});
