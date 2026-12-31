import type { Browser } from "puppeteer-core";
import { describe, expect, it } from "vitest";
import type { ReplayHost } from "../src/replay/host.js";
import { ReplayError, replayerFor, type ReplayRequest } from "../src/replay/replayer.js";

const ADDRESS = { host: "127.0.0.1", port: 18513 };
const ORIGIN = "http://127.0.0.1:18513";

const REQUEST: ReplayRequest = {
  wacz: new Uint8Array([1, 2, 3]),
  pageUrl: "http://fixtures.test/",
  timestamp: "20261226183533",
  viewport: { width: 1280, height: 800 },
  devicePixelRatio: 1,
  limits: { minMs: 0, maxMs: 100, quietMs: 0, networkConcurrency: 0 },
};

/** 開いた試行と、閉じた試行を数える、作り物の待ち受け。 */
const fakeHost = (): ReplayHost & { opened: number; closed: number } => {
  const host = {
    port: ADDRESS.port,
    opened: 0,
    closed: 0,
    open: () => {
      host.opened += 1;
      return {
        path: "/token/",
        waczPath: "/token/wacz/archive.wacz",
        close: () => {
          host.closed += 1;
        },
      };
    },
    close: () => Promise.resolve(),
  };
  return host;
};

/**
 * 作り物の Chromium。`goto` の答えだけを決める (開けたら HTTP の状態、開けなければ誤りの字)。
 * 本物の Chromium に当てる試験は、e2e に在る。ここで見るのは、確かめと後始末の順だけ。
 */
const fakeBrowser = (goto: (url: string) => number | string): Browser & { visited: string[] } => {
  const visited: string[] = [];
  const page = {
    goto: (url: string) => {
      visited.push(url);
      const answer = goto(url);
      return typeof answer === "number"
        ? Promise.resolve({ status: () => answer })
        : Promise.reject(new Error(answer));
    },
    evaluate: () => Promise.resolve(undefined),
    on: () => undefined,
    setViewport: () => Promise.resolve(),
    createCDPSession: () =>
      Promise.resolve({ send: () => Promise.resolve({}), on: () => undefined }),
    frames: () => [],
  };
  const browser = {
    visited,
    version: () => Promise.resolve("Chrome/0.0.0.0"),
    createBrowserContext: () =>
      Promise.resolve({ newPage: () => Promise.resolve(page), close: () => Promise.resolve() }),
    disconnect: () => Promise.resolve(),
  };
  return browser as unknown as Browser & { visited: string[] };
};

const optionsFor = (host: ReplayHost): Parameters<typeof replayerFor>[1] => ({
  host,
  address: ADDRESS,
  listenHost: "127.0.0.1",
  timings: { stepMs: 200, webrtcMs: 10 },
});

const PROXY_REFUSED = "net::ERR_PROXY_CONNECTION_FAILED at the url";

/** 外へ出られない Chromium の答え方。ビューアを開いた時の答えは、引数で決める。 */
const isolatedAnswers =
  (viewer: number | string) =>
  (url: string): number | string => {
    if (url === `${ORIGIN}/`) return 404;
    if (url.startsWith(`${ORIGIN}/token/`)) return viewer;
    return PROXY_REFUSED;
  };

const problemOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => "resolved",
    (error: unknown) => (error instanceof ReplayError ? error.problem : error),
  );

describe("replayerFor", () => {
  it("外へ出られる Chromium では、確かめを呼ばなくても、1 本も再生しない", async () => {
    const host = fakeHost();
    // どの URL も開ける (proxy に止められない)
    const browser = fakeBrowser(() => 200);
    const replayer = await replayerFor(browser, optionsFor(host));

    expect(await problemOf(replayer.replay(REQUEST))).toBe("not-isolated");
    // 1 度断られた後も、通るようにはならない
    expect(await problemOf(replayer.replay(REQUEST))).toBe("not-isolated");
    expect(host.opened).toBe(0);
    expect(browser.visited.some((url) => url.includes("/token/"))).toBe(false);
  });

  it("proxy でない訳で止まった Chromium (繋ぎに行って断られた) も、通さない", async () => {
    const host = fakeHost();
    const browser = fakeBrowser((url) =>
      url === `${ORIGIN}/` ? 404 : "net::ERR_CONNECTION_REFUSED at the url",
    );
    const replayer = await replayerFor(browser, optionsFor(host));

    expect(await problemOf(replayer.assertIsolated())).toBe("not-isolated");
    expect(host.opened).toBe(0);
  });

  it("名指しの、届いてはいけない待ち受けに届く Chromium は、通さない (再生もしない)", async () => {
    const FORBIDDEN = "http://192.0.2.9:18600/healthz";
    const host = fakeHost();
    // ほかは外へ出られない形のとおりだが、名指しの待ち受けにだけ届く
    const browser = fakeBrowser((url) => (url === FORBIDDEN ? 200 : isolatedAnswers(200)(url)));
    const replayer = await replayerFor(browser, { ...optionsFor(host), forbidden: [FORBIDDEN] });

    expect(await problemOf(replayer.replay(REQUEST))).toBe("not-isolated");
    expect(browser.visited).toContain(FORBIDDEN);
    expect(host.opened).toBe(0);
  });

  it("名指しの待ち受けに届かなければ、確かめは通る", async () => {
    const FORBIDDEN = "http://192.0.2.9:18600/healthz";
    const host = fakeHost();
    const browser = fakeBrowser(isolatedAnswers(200));
    const replayer = await replayerFor(browser, { ...optionsFor(host), forbidden: [FORBIDDEN] });

    expect(await problemOf(replayer.assertIsolated())).toBe("resolved");
    expect(browser.visited).toContain(FORBIDDEN);
  });

  it("繋ぎを切る時は、途中の試行の context を閉じてから切る (context は、切っても Chromium に残る)", async () => {
    const events: string[] = [];
    const host = fakeHost();
    // 確かめは通り、ビューアを開く所で、いつまでも返らない (再生の途中)
    let hang: (() => void) | undefined;
    const page = {
      goto: (url: string) => {
        const answer = isolatedAnswers(200)(url);
        if (url.startsWith(`${ORIGIN}/token/`)) {
          return new Promise((_resolve, reject) => {
            hang = () => {
              reject(new Error("Target closed"));
            };
          });
        }
        return typeof answer === "number"
          ? Promise.resolve({ status: () => answer })
          : Promise.reject(new Error(answer));
      },
      evaluate: () => Promise.resolve(undefined),
      on: () => undefined,
      setViewport: () => Promise.resolve(),
      createCDPSession: () =>
        Promise.resolve({ send: () => Promise.resolve({}), on: () => undefined }),
      frames: () => [],
    };
    let contexts = 0;
    const browser = {
      version: () => Promise.resolve("Chrome/0.0.0.0"),
      createBrowserContext: () => {
        contexts += 1;
        const id = contexts;
        return Promise.resolve({
          newPage: () => Promise.resolve(page),
          close: () => {
            events.push(`context ${String(id)} を閉じた`);
            hang?.();
            return Promise.resolve();
          },
        });
      },
      disconnect: () => {
        events.push("繋ぎを切った");
        return Promise.resolve();
      },
    } as unknown as Browser;
    const replayer = await replayerFor(browser, optionsFor(host));

    const running = problemOf(replayer.replay(REQUEST));
    await expect.poll(() => hang !== undefined).toBe(true);
    await replayer.close();

    // 確かめの context (1 つ目) は、確かめの終わりに閉じてある。再生の context (2 つ目) を、切る前に閉じる
    expect(events).toEqual(["context 1 を閉じた", "context 2 を閉じた", "繋ぎを切った"]);
    expect(await running).toBe("host-unreachable");
    expect(host.closed).toBe(1);
  });

  it("頼まれた時は、繋いだ時に残っていた context を閉じる (既定の context は残す)", async () => {
    const closed: string[] = [];
    const context = (name: string) => ({
      close: () => {
        closed.push(name);
        return Promise.resolve();
      },
    });
    const kept = context("既定");
    const browser = {
      version: () => Promise.resolve("Chrome/0.0.0.0"),
      defaultBrowserContext: () => kept,
      browserContexts: () => [kept, context("残り 1"), context("残り 2")],
      disconnect: () => Promise.resolve(),
    } as unknown as Browser;

    await replayerFor(browser, { ...optionsFor(fakeHost()), disposeLeftovers: true });

    expect(closed).toEqual(["残り 1", "残り 2"]);
  });

  it("再生用の待ち受けに届かない Chromium は host-unreachable", async () => {
    const host = fakeHost();
    const browser = fakeBrowser(() => PROXY_REFUSED);
    const replayer = await replayerFor(browser, optionsFor(host));

    expect(await problemOf(replayer.assertIsolated())).toBe("host-unreachable");
  });

  it("確かめが通れば再生に進み、ビューアを開けなければ、試行を閉じて host-unreachable", async () => {
    const host = fakeHost();
    const browser = fakeBrowser(isolatedAnswers("net::ERR_ABORTED at the url"));
    const replayer = await replayerFor(browser, optionsFor(host));

    expect(await problemOf(replayer.replay(REQUEST))).toBe("host-unreachable");
    expect(host.opened).toBe(1);
    expect(host.closed).toBe(1);
  });

  it("ビューアが再生の枠を出さなければ、試行を閉じて frame-missing", async () => {
    const host = fakeHost();
    const browser = fakeBrowser(isolatedAnswers(200));
    const replayer = await replayerFor(browser, optionsFor(host));

    expect(await problemOf(replayer.replay(REQUEST))).toBe("frame-missing");
    expect(host.opened).toBe(1);
    expect(host.closed).toBe(1);
  });

  it("確かめは、通った後は繰り返さない", async () => {
    const host = fakeHost();
    const browser = fakeBrowser(isolatedAnswers("net::ERR_ABORTED at the url"));
    const replayer = await replayerFor(browser, optionsFor(host));

    await replayer.assertIsolated();
    await problemOf(replayer.replay(REQUEST));
    await problemOf(replayer.replay(REQUEST));

    expect(browser.visited.filter((url) => url.endsWith("/canary"))).toHaveLength(1);
    expect(host.opened).toBe(2);
    expect(host.closed).toBe(2);
  });
});
