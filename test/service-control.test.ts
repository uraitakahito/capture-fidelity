import { request as httpRequest } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { CheckResult } from "../src/check/check.js";
import {
  CheckUnavailable,
  type Control,
  parseCheckRequest,
  startControl,
} from "../src/service/control.js";
import { WaczError } from "../src/wacz/facts.js";
import { startStore, type Store } from "./helpers/store.js";

const VERSION = { viewer: "v0.14.0", judge: 1 };
const TOKEN = "test-only";
const AUTH = { authorization: `Bearer ${TOKEN}` };
const WACZ = new Uint8Array(2000).fill(9);
const SAME: CheckResult = {
  report: {
    judgeVersion: 1,
    thresholds: { tolerance: 64, maxDifferentRatio: 0.0003, minComparedRatio: 0.5 },
    page: { url: "https://site.example/page?session=abc", date: "2026-12-30T00:00:00.000Z" },
    browser: { captured: "Chrome/156.0.0.0", replayed: "Chrome/156.0.0.0" },
    verdict: { verdict: "same" },
  },
  pictures: { replayed: new Uint8Array([1, 2, 3]) },
};

let store: Store;
let control: Control | undefined;
let logs: string[];
/** 確かめの代役。試験ごとに差し替える。 */
let check: (wacz: Uint8Array, signal: AbortSignal) => Promise<CheckResult>;

beforeAll(async () => {
  store = await startStore({ "a.wacz": WACZ });
});

afterAll(async () => {
  await store.close();
});

afterEach(async () => {
  await control?.close();
  control = undefined;
});

const start = async (maxBytes = 1_000_000): Promise<string> => {
  logs = [];
  check = () => Promise.resolve(SAME);
  control = await startControl({
    host: "127.0.0.1",
    port: 0,
    version: VERSION,
    token: TOKEN,
    describe: () => Promise.resolve({ name: "capture-fidelity", fidelity: VERSION }),
    fetch: { allowedOrigin: store.origin, maxBytes, timeoutMs: 2_000 },
    check: (wacz, signal) => check(wacz, signal),
    log: (line) => logs.push(line),
  });
  return `http://127.0.0.1:${String(control.port)}`;
};

const post = (origin: string, body: unknown): Promise<Response> =>
  fetch(`${origin}/checks`, {
    method: "POST",
    headers: { "content-type": "application/json", ...AUTH },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const ask = (waczUrl: string, attemptId = "attempt-1") => ({
  waczUrl,
  attemptId,
  version: VERSION,
});

/** 外から終わらせられる約束。 */
const deferred = <T>(): { promise: Promise<T>; resolve: (value: T) => void } => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("parseCheckRequest", () => {
  it("形の合う頼みだけを読む", () => {
    expect(parseCheckRequest(JSON.stringify(ask("http://s/a")))).toEqual(ask("http://s/a"));
    expect(parseCheckRequest("{")).toBeUndefined();
    expect(parseCheckRequest("[]")).toBeUndefined();
    expect(
      parseCheckRequest(JSON.stringify({ ...ask("http://s/a"), attemptId: "a b" })),
    ).toBeUndefined();
    expect(
      parseCheckRequest(JSON.stringify({ ...ask("http://s/a"), version: { viewer: 1 } })),
    ).toBeUndefined();
    expect(parseCheckRequest(JSON.stringify({ attemptId: "a", version: VERSION }))).toBeUndefined();
  });
});

describe("制御用の待ち受け", () => {
  it("/healthz は起きている事だけを答え、/__version はバージョンを答える", async () => {
    const origin = await start();

    const health = await fetch(`${origin}/healthz`);
    const version = await fetch(`${origin}/__version`);

    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });
    expect(await version.json()).toEqual({ name: "capture-fidelity", fidelity: VERSION });
  });

  it("知らない path は 404、違う method は 405", async () => {
    const origin = await start();

    expect((await fetch(`${origin}/other`)).status).toBe(404);
    expect((await fetch(`${origin}/checks`)).status).toBe(405);
    expect((await fetch(`${origin}/healthz`, { method: "POST" })).status).toBe(405);
  });

  it("token の無い頼み・違う頼みは 401 で、本文を待たずに断り、確かめに入らない", async () => {
    const origin = await start();
    let checked = 0;
    check = () => {
      checked += 1;
      return Promise.resolve(SAME);
    };
    const body = JSON.stringify(ask(store.urlFor("a.wacz")));
    const withHeader = (headers: Record<string, string>): Promise<Response> =>
      fetch(`${origin}/checks`, { method: "POST", headers, body });

    for (const authorization of ["", "Bearer", "Bearer other", `Basic ${TOKEN}`, TOKEN]) {
      const response = await withHeader(authorization === "" ? {} : { authorization });
      expect(response.status, authorization).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized" });
    }
    // 本文を送りきらない頼みにも、すぐ答える
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        `${origin}/checks`,
        { method: "POST", headers: { "content-length": 1000 } },
        (response) => {
          resolve(response.statusCode);
          request.destroy();
        },
      );
      request.on("error", reject);
      request.write("{");
    });
    expect(status).toBe(401);
    expect(checked).toBe(0);

    expect((await withHeader({ authorization: `bearer ${TOKEN}` })).status).toBe(200);
    expect(logs.join("\n")).not.toContain(TOKEN);
  });

  it("頼まれた URL から WACZ を取り、確かめて、判定を答える", async () => {
    const origin = await start();
    let received: Uint8Array | undefined;
    check = (wacz) => {
      received = wacz;
      return Promise.resolve(SAME);
    };

    const response = await post(origin, ask(store.urlFor("a.wacz")));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      attemptId: "attempt-1",
      version: VERSION,
      verdict: { verdict: "same" },
      page: { url: "https://site.example/page" },
      pictures: { replayed: "AQID" },
    });
    expect(received === undefined ? -1 : Buffer.compare(received, WACZ)).toBe(0);
  });

  it("log には、試行の id と結果だけが出る (URL も署名も出ない)", async () => {
    const origin = await start();

    await post(origin, ask(store.urlFor("a.wacz")));
    await post(origin, ask(store.urlFor("a.wacz", -1), "attempt-2"));

    expect(logs).toHaveLength(2);
    expect(logs[0]).toMatch(/^check attempt=attempt-1 status=200 outcome=same ms=\d+$/);
    expect(logs[1]).toMatch(/^check attempt=attempt-2 status=502 outcome=wacz-forbidden ms=\d+$/);
    expect(logs.join("\n")).not.toMatch(/signature|objects|127\.0\.0\.1/);
  });

  it("形の違う頼みは 400 bad-request", async () => {
    const origin = await start();

    const response = await post(origin, "{ not json");

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "bad-request" });
  });

  it("頼む側が見た検収のバージョンと違えば 409 で、自分のバージョンを添える (WACZ は取りに行かない)", async () => {
    const origin = await start();
    const before = store.requests.length;

    const response = await post(origin, {
      ...ask(store.urlFor("a.wacz")),
      version: { viewer: "v0.13.0", judge: 1 },
    });

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "version-mismatch", version: VERSION });
    expect(store.requests).toHaveLength(before);
  });

  it.each([
    ["設定の宛先でない URL", () => "http://127.0.0.1:1/objects/a.wacz", 400, "url-not-allowed"],
    ["期限の切れた URL", () => store.urlFor("a.wacz", -1), 502, "wacz-forbidden"],
    ["転送を返す宛先", () => `${store.origin}/redirect`, 422, "wacz-redirected"],
    ["無い物", () => store.urlFor("none.wacz"), 422, "wacz-not-found"],
  ])("%s は、判定でなく誤りで返る", async (_name, url, status, error) => {
    const origin = await start();
    let checked = 0;
    check = () => {
      checked += 1;
      return Promise.resolve(SAME);
    };

    const response = await post(origin, ask(url()));

    expect(response.status).toBe(status);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ error });
    // 誤りの本文に、URL は載らない
    expect(body).not.toMatch(/signature|objects|http/);
    expect(checked).toBe(0);
  });

  it("大きさの上限を超える WACZ は 422 wacz-too-large", async () => {
    const origin = await start(1999);

    const response = await post(origin, ask(store.urlFor("a.wacz")));

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "wacz-too-large" });
  });

  it("WACZ として読めなければ 422 wacz-unreadable", async () => {
    const origin = await start();
    check = () => Promise.reject(new WaczError("ZIP として開けない"));

    const response = await post(origin, ask(store.urlFor("a.wacz")));

    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ error: "wacz-unreadable" });
  });

  it("確かめる側の都合 (Chromium に繋げない・外へ出られない形でない) は 503", async () => {
    const origin = await start();
    check = () => Promise.reject(new CheckUnavailable("not-isolated"));

    const response = await post(origin, ask(store.urlFor("a.wacz")));

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "not-isolated" });
  });

  it("知らない誤りは 500 で、中身を答えにも log にも出さない", async () => {
    const origin = await start();
    check = () => Promise.reject(new TypeError(`失敗 ${store.urlFor("a.wacz")}`));

    const response = await post(origin, ask(store.urlFor("a.wacz")));

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal" });
    expect(logs[0]).toContain("outcome=internal:TypeError");
    expect(logs[0]).not.toContain("signature");
  });

  it("1 度に 1 件: 確かめている間の頼みは 429 で、済んだ後の頼みは通る", async () => {
    const origin = await start();
    const gate = deferred<CheckResult>();
    const entered = deferred<undefined>();
    check = () => {
      entered.resolve(undefined);
      return gate.promise;
    };

    const first = post(origin, ask(store.urlFor("a.wacz"), "first"));
    await entered.promise;
    const second = await post(origin, ask(store.urlFor("a.wacz"), "second"));

    expect(second.status).toBe(429);
    expect(second.headers.get("retry-after")).toBe("5");
    expect(await second.json()).toEqual({ error: "busy" });

    gate.resolve(SAME);
    expect((await first).status).toBe(200);
    check = () => Promise.resolve(SAME);
    expect((await post(origin, ask(store.urlFor("a.wacz"), "third"))).status).toBe(200);
  });

  it("頼む側が繋ぎを切ったら、確かめにやめる合図が届き、次の頼みを待たせない", async () => {
    const origin = await start();
    const entered = deferred<AbortSignal>();
    const stopped = deferred<undefined>();
    check = (_wacz, signal) => {
      entered.resolve(signal);
      return new Promise<CheckResult>((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          stopped.resolve(undefined);
          reject(new Error("やめた"));
        });
      });
    };
    const body = JSON.stringify(ask(store.urlFor("a.wacz"), "cut"));
    const request = httpRequest(`${origin}/checks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(body),
        ...AUTH,
      },
    });
    request.on("error", () => undefined);
    request.end(body);

    const signal = await entered.promise;
    expect(signal.aborted).toBe(false);
    request.destroy();
    await stopped.promise;

    // 済まない 1 件が、塞いだままにならない
    check = () => Promise.resolve(SAME);
    await expect
      .poll(async () => (await post(origin, ask(store.urlFor("a.wacz"), "next"))).status)
      .toBe(200);
    expect(logs[0]).toMatch(/^check attempt=cut status=499 outcome=aborted/);
  });
});
