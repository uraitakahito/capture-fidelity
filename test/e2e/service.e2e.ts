import { request as httpRequest } from "node:http";
import { gunzipSync } from "node:zlib";
import puppeteer from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JUDGE_VERSION } from "../../src/check/judge.js";
import type { CheckAnswer } from "../../src/service/answer.js";
import { type Service, startService } from "../../src/service/serve.js";
import { parseLock } from "../../src/viewer/lock.js";
import { startStore, type Store } from "../helpers/store.js";
import { dropRecords } from "./drop-records.js";
import { fixture, stack, viewerDir, viewerLock } from "./helpers.js";
import type { Variant } from "./stack.js";

// サービス (命令 serve の中身) を、本物の Chromium に当てる。保管庫は、代役の待ち受け。
// サービスは、試験と同じ process の中で起こす (image と、container で起こす一式は、scripts/stack.sh の側で見る)。

const TOKEN = "e2e-only";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const PAGES = "http://192.168.212.1:18520";

let store: Store;
let version: { viewer: string; judge: number };
const waczs: Record<string, Uint8Array> = {};

beforeAll(async () => {
  waczs["static.wacz"] = await fixture("static");
  waczs["static-no-picture.wacz"] = await fixture("static-no-picture");
  waczs["no-css.wacz"] = dropRecords(await fixture("static"), [`${PAGES}/static/style.css`]);
  waczs["video.wacz"] = await fixture("video");
  store = await startStore(waczs);
  version = { viewer: parseLock(await viewerLock()).tag, judge: JUDGE_VERSION };
});

afterAll(async () => {
  await store.close();
});

/** その Chromium に繋ぐサービスを起こす。制御用の待ち受けは、Chromium から network の上で届きうる住所に置く。 */
const serve = async (chromium: Variant): Promise<{ service: Service; origin: string }> => {
  const lock = parseLock(await viewerLock());
  const service = await startService({
    cdpUrl: stack().cdp[chromium],
    replay: stack().address,
    replayListen: stack().address.host,
    self: stack().address.host,
    control: stack().control,
    token: TOKEN,
    waczOrigin: store.origin,
    maxWaczBytes: 64 * 1024 * 1024,
    fetchTimeoutMs: 10_000,
    viewerDir,
    viewer: { tag: lock.tag, commit: lock.commit },
    build: { version: "0.0.0-e2e", tag: undefined, revision: undefined },
    log: () => undefined,
  });
  return { service, origin: `http://${stack().control.host}:${String(service.controlPort)}` };
};

const ask = (origin: string, name: string, ttlMs?: number): Promise<Response> =>
  fetch(`${origin}/checks`, {
    method: "POST",
    headers: AUTH,
    body: JSON.stringify({ waczUrl: store.urlFor(name, ttlMs), attemptId: `e2e-${name}`, version }),
  });

/** その Chromium に在る context の数 (どの繋ぎが作った物も)。 */
const contextCount = async (chromium: Variant): Promise<number> => {
  const browser = await puppeteer.connect({
    browserURL: stack().cdp[chromium],
    defaultViewport: null,
  });
  try {
    const session = await browser.target().createCDPSession();
    const { browserContextIds } = await session.send("Target.getBrowserContexts");
    return browserContextIds.length;
  } finally {
    await browser.disconnect();
  }
};

describe("サービス (外へ出られない形の Chromium)", () => {
  let service: Service;
  let origin: string;

  beforeAll(async () => {
    ({ service, origin } = await serve("isolated"));
  });

  afterAll(async () => {
    await service.close();
  });

  it("/__version は、繋いでいる Chromium のバージョンを答える", async () => {
    const body = (await (await fetch(`${origin}/__version`)).json()) as Record<string, unknown>;

    expect(body).toMatchObject({ name: "capture-fidelity", fidelity: version });
    expect(body["chromium"]).toMatch(/^Chrome\/\d+\./);
  });

  it("動かないページの WACZ は「同じ」。再生の絵だけを返し、撮った時の絵は WACZ の中の位置で指す", async () => {
    const response = await ask(origin, "static.wacz");
    const answer = (await response.json()) as CheckAnswer;

    expect(response.status).toBe(200);
    expect(answer).toMatchObject({
      attemptId: "e2e-static.wacz",
      version,
      verdict: { verdict: "same" },
      numbers: { different: 0, comparedRatio: 1 },
    });
    expect(Object.keys(answer.pictures)).toEqual(["replayed"]);
    expect(
      Buffer.from(answer.pictures.replayed ?? "", "base64")
        .subarray(0, 4)
        .toString(),
    ).toBe("RIFF");
    // 位置を切って解くと、絵のレコード
    const { waczOffset, waczLength, recordId } = answer.capturedPicture ?? {};
    if (waczOffset === undefined || waczLength === undefined) throw new Error("位置が無い");
    const wacz = waczs["static.wacz"] ?? new Uint8Array();
    const record = gunzipSync(wacz.subarray(waczOffset, waczOffset + waczLength));
    expect(record.toString("latin1")).toContain(`WARC-Record-ID: <${String(recordId)}>`);
  });

  it("CSS の記録を抜いた WACZ は「違いあり」。差の絵も返し、誤りの要求の URL に query は無い", async () => {
    const answer = (await (await ask(origin, "no-css.wacz")).json()) as CheckAnswer;

    expect(answer.verdict).toEqual({ verdict: "differs", reason: "pixels" });
    expect(Object.keys(answer.pictures)).toEqual(["replayed", "diff"]);
    expect(answer.replay?.requests.failed).toContainEqual({
      status: 404,
      url: `${PAGES}/static/style.css`,
    });
  });

  it("撮った時の絵の無い WACZ は「判じられない」で、絵を 1 枚も返さない", async () => {
    const answer = (await (await ask(origin, "static-no-picture.wacz")).json()) as CheckAnswer;

    expect(answer.verdict).toMatchObject({ verdict: "undetermined", reason: "no-picture" });
    expect(answer.pictures).toEqual({});
    expect(answer.capturedPicture).toBeUndefined();
  });

  it("期限の切れた URL は、判定でなく 502 wacz-forbidden", async () => {
    const response = await ask(origin, "static.wacz", -1);

    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "wacz-forbidden" });
  });

  it("再生の途中で頼む側が切ると、試行の context は Chromium に残らず、次の頼みは通る", async () => {
    const before = await contextCount("isolated");
    const body = JSON.stringify({
      waczUrl: store.urlFor("video.wacz"),
      attemptId: "e2e-cut",
      version,
    });
    const request = httpRequest(`${origin}/checks`, {
      method: "POST",
      headers: { "content-length": Buffer.byteLength(body), ...AUTH },
    });
    request.on("error", () => undefined);
    request.end(body);
    // context が出来た事を見てから、確かめ (およそ 2 秒) が済んで再生に入った頃に切る
    await expect.poll(() => contextCount("isolated"), { timeout: 20_000 }).toBeGreaterThan(before);
    await new Promise((resolve) => setTimeout(resolve, 3_500));
    request.destroy();

    await expect.poll(() => contextCount("isolated"), { timeout: 20_000 }).toBe(before);
    // 後始末が済むまでの短い間は 429。その後の頼みは通る (塞がったままにならない)
    await expect
      .poll(async () => (await ask(origin, "static.wacz")).status, {
        timeout: 30_000,
        interval: 500,
      })
      .toBe(200);
    expect(await contextCount("isolated")).toBe(before);
  });
});

describe("サービス (欠けた形の Chromium)", () => {
  it("旗の無い Chromium では、確かめで止まり、503 not-isolated (再生しない)", async () => {
    const { service, origin } = await serve("open");
    try {
      const response = await ask(origin, "static.wacz");

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "not-isolated" });
    } finally {
      await service.close();
    }
  });

  it("ページから、頼みを受ける待ち受けに届く Chromium でも、503 not-isolated (ほかの旗は効いていても)", async () => {
    // controlOpen は、外へ出られない形と同じ旗に、制御用の待ち受けの番号だけを proxy の外に足した物
    const { service, origin } = await serve("controlOpen");
    try {
      const response = await ask(origin, "static.wacz");

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "not-isolated" });
    } finally {
      await service.close();
    }
  });
});
