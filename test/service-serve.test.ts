import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { JUDGE_VERSION } from "../src/check/judge.js";
import { type connectReplayer, ReplayError } from "../src/replay/replayer.js";
import { type Service, startService, versionUrl } from "../src/service/serve.js";
import { VIEWER_FILES } from "../src/viewer/lock.js";
import { startStore, type Store } from "./helpers/store.js";
import { makeWacz } from "./helpers/wacz.js";

type Connect = typeof connectReplayer;
type ConnectOptions = Parameters<Connect>[0];

const VIEWER = { tag: "v0.14.0", commit: "0".repeat(40) };
const VERSION = { viewer: VIEWER.tag, judge: JUDGE_VERSION };
/** ZIP でない中身 (WACZ として読めない)。 */
const NOT_A_WACZ = new Uint8Array(100).fill(1);

let store: Store;
let viewerDir: string;
let service: Service | undefined;

const TOKEN = "test-only";
const AUTH = { authorization: `Bearer ${TOKEN}` };

beforeAll(async () => {
  store = await startStore({ "bad.wacz": NOT_A_WACZ, "good.wacz": makeWacz() });
  viewerDir = await mkdtemp(join(tmpdir(), "capture-fidelity-serve-"));
  // 再生用の待ち受けは、起きる時にビューアの file を読む (中身は、この試験では使わない)
  for (const name of VIEWER_FILES) await writeFile(join(viewerDir, name), name);
});

afterAll(async () => {
  await store.close();
  await rm(viewerDir, { recursive: true, force: true });
});

afterEach(async () => {
  await service?.close();
  service = undefined;
});

const start = async (connect: Connect): Promise<string> => {
  service = await startService({
    // 誰も待ち受けていない CDP (バージョンは聞けない)
    cdpUrl: "http://127.0.0.1:9",
    replay: { host: "127.0.0.1", port: 0 },
    replayListen: "127.0.0.1",
    self: "127.0.0.1",
    control: { host: "127.0.0.1", port: 0 },
    token: TOKEN,
    waczOrigin: store.origin,
    maxWaczBytes: 1_000_000,
    fetchTimeoutMs: 2_000,
    viewerDir,
    viewer: VIEWER,
    build: { version: "0.1.0", tag: "v0.1.0", revision: undefined },
    log: () => undefined,
    connect,
  });
  return `http://127.0.0.1:${String(service.controlPort)}`;
};

const post = (origin: string, name = "bad.wacz"): Promise<Response> =>
  fetch(`${origin}/checks`, {
    method: "POST",
    headers: AUTH,
    body: JSON.stringify({ waczUrl: store.urlFor(name), attemptId: "a-1", version: VERSION }),
  });

/** 作り物の再生の部品。確かめの答えだけを決める。 */
const fakeReplayer = (assertIsolated: () => Promise<void>) => {
  const state = { closed: 0, replays: 0 };
  const replayer = {
    product: "Chrome/156.0.0.0",
    assertIsolated,
    replay: () => {
      state.replays += 1;
      return Promise.reject(new Error("再生まで来ないはず"));
    },
    close: () => {
      state.closed += 1;
      return Promise.resolve();
    },
  };
  return { state, replayer: replayer as unknown as Awaited<ReturnType<Connect>> };
};

describe("startService", () => {
  it("/__version は、自分のバージョン・検収のバージョン・ビューア・線を答える (Chromium に届かなければ null)", async () => {
    const origin = await start(() => Promise.reject(new Error("繋がない")));

    const body = (await (await fetch(`${origin}/__version`)).json()) as Record<string, unknown>;

    expect(body).toMatchObject({
      name: "capture-fidelity",
      version: "0.1.0",
      tag: "v0.1.0",
      revision: null,
      fidelity: VERSION,
      viewer: VIEWER,
      thresholds: { tolerance: 64, maxDifferentRatio: 0.0003, minComparedRatio: 0.5 },
      chromium: null,
    });
  });

  it("Chromium に繋げなければ 503 chromium-unavailable", async () => {
    const origin = await start(() => Promise.reject(new Error("ECONNREFUSED")));

    const response = await post(origin);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "chromium-unavailable" });
  });

  it.each([
    ["not-isolated", "not-isolated"],
    ["host-unreachable", "replay-unreachable"],
  ] as const)(
    "確かめが %s で止まれば、再生せずに 503 %s で、繋ぎを閉じる",
    async (problem, error) => {
      const fake = fakeReplayer(() => Promise.reject(new ReplayError(problem, "止まった")));
      const origin = await start(() => Promise.resolve(fake.replayer));

      const response = await post(origin);

      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error });
      expect(fake.state).toEqual({ closed: 1, replays: 0 });
    },
  );

  it("繋ぐたびに確かめ、頼みを受ける待ち受けを「届いてはいけない所」として渡す", async () => {
    const seen: ConnectOptions[] = [];
    let asserted = 0;
    const fakes: ReturnType<typeof fakeReplayer>[] = [];
    const origin = await start((options) => {
      seen.push(options);
      const fake = fakeReplayer(() => {
        asserted += 1;
        return Promise.resolve();
      });
      fakes.push(fake);
      return Promise.resolve(fake.replayer);
    });

    // 確かめは通り、WACZ として読めない所で止まる (再生までは行かない)
    const first = await post(origin);
    const second = await post(origin);

    expect(first.status).toBe(422);
    expect(await first.json()).toEqual({ error: "wacz-unreadable" });
    expect(second.status).toBe(422);
    // 頼みごとに繋ぎ直し、そのたびに確かめ、終わったら閉じる
    expect(seen).toHaveLength(2);
    expect(asserted).toBe(2);
    expect(fakes.map((fake) => fake.state.closed)).toEqual([1, 1]);
    expect(seen[0]).toMatchObject({
      cdpUrl: "http://127.0.0.1:9",
      listenHost: "127.0.0.1",
      probeHost: "127.0.0.1",
      // ページから届いてはいけない所: 頼みを受ける待ち受けと、Chromium の CDP
      forbidden: [
        `http://127.0.0.1:${String(service?.controlPort)}/healthz`,
        "http://127.0.0.1:9/json/version",
      ],
      disposeLeftovers: true,
    });
  });

  it("繋いでいる間に頼む側が切ったら、確かめも再生もせずに、繋ぎを閉じる", async () => {
    let asserted = 0;
    const fake = fakeReplayer(() => {
      asserted += 1;
      return Promise.resolve();
    });
    let connecting: (() => void) | undefined;
    let release: ((replayer: Awaited<ReturnType<Connect>>) => void) | undefined;
    let connects = 0;
    const origin = await start(() => {
      connects += 1;
      // 2 度目からは、すぐ繋がる
      if (connects > 1) return Promise.resolve(fake.replayer);
      return new Promise((resolve) => {
        release = resolve;
        connecting?.();
      });
    });
    const reached = new Promise<void>((resolve) => {
      connecting = resolve;
    });
    const body = JSON.stringify({
      waczUrl: store.urlFor("bad.wacz"),
      attemptId: "cut",
      version: VERSION,
    });
    const request = httpRequest(`${origin}/checks`, {
      method: "POST",
      headers: { "content-length": Buffer.byteLength(body), ...AUTH },
    });
    request.on("error", () => undefined);
    request.end(body);

    // 繋ぎに行った所で切り、その後で繋ぎが出来上がる
    await reached;
    request.destroy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    release?.(fake.replayer);

    await expect.poll(() => fake.state.closed).toBe(1);
    expect(asserted).toBe(0);
    expect(fake.state.replays).toBe(0);
    // 塞がったままにならない (次の頼みは、確かめまで進む)
    await expect.poll(async () => (await post(origin)).status).toBe(422);
    expect(asserted).toBe(1);
  });

  it("--cdp の終わりに / が付いていても、バージョンを聞く URL は同じ", () => {
    expect(versionUrl("http://192.0.2.5:9222")).toBe("http://192.0.2.5:9222/json/version");
    expect(versionUrl("http://192.0.2.5:9222/")).toBe("http://192.0.2.5:9222/json/version");
  });

  it("確かめの途中で繋ぎの誤りが出て、Chromium に届かなければ、503 chromium-unavailable", async () => {
    // 確かめは通るが、再生の部品が、訳に包まれていない誤り (繋ぎが切れた) を投げる。CDP には届かない
    const fake = fakeReplayer(() => Promise.resolve());
    const broken = {
      ...fake.replayer,
      get product(): string {
        throw new Error("Protocol error: Connection closed");
      },
    };
    const origin = await start(() => Promise.resolve(broken));

    const response = await post(origin, "good.wacz");

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "chromium-unavailable" });
  });

  it("このサービスの住所に待ち受けを置けなければ、起きる時に断る", async () => {
    await expect(
      startService({
        cdpUrl: "http://127.0.0.1:9",
        replay: { host: "127.0.0.1", port: 0 },
        replayListen: "127.0.0.1",
        // この機械の口でない住所 (例に使う番地)
        self: "192.0.2.77",
        control: { host: "127.0.0.1", port: 0 },
        token: TOKEN,
        waczOrigin: store.origin,
        maxWaczBytes: 1_000_000,
        fetchTimeoutMs: 2_000,
        viewerDir,
        viewer: VIEWER,
        build: { version: "0.1.0", tag: undefined, revision: undefined },
        log: () => undefined,
      }),
    ).rejects.toThrow("待ち受けを置けない");
  });
});
