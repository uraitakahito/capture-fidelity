/**
 * 命令 `serve` の中身: 再生用の待ち受けと、制御用の待ち受けを起こし、頼まれた WACZ を確かめる。
 *
 * Chromium には、頼みのたびに繋ぎ直す。繋ぐたびに、外へ出られない形を確かめる (Chromium が、
 * 起こし直されて形が変わっていても、確かめずに再生する事が無い)。確かめには、このサービスの
 * 制御用の待ち受けに、ページから届かない事も含む。
 */
import { createServer } from "node:net";
import { type CheckResult, checkWacz } from "../check/check.js";
import { DEFAULT_THRESHOLDS, JUDGE_VERSION } from "../check/judge.js";
import type { ReplayAddress } from "../replay/chromium.js";
import { startReplayHost } from "../replay/host.js";
import { connectReplayer, ReplayError } from "../replay/replayer.js";
import { WaczError } from "../wacz/facts.js";
import type { FidelityVersion } from "./answer.js";
import { CheckUnavailable, startControl } from "./control.js";

export interface ServeOptions {
  /** Chromium の CDP の待ち受け。 */
  cdpUrl: string;
  /** Chromium から見た、再生用の待ち受けの住所。 */
  replay: ReplayAddress;
  /** 再生用の待ち受けを置く host (手元の口)。 */
  replayListen: string;
  /**
   * Chromium から見た、このサービスの住所 (確かめ用の待ち受けを置く口)。この機械の口の住所である事が要る
   * (起きる時に、置けるかを見る)。
   */
  self: string;
  /** 制御用の待ち受けを置く住所。 */
  control: { host: string; port: number };
  /** `POST /checks` に要る token。 */
  token: string;
  /** WACZ を取ってよい宛先 (`http://host:port`)。 */
  waczOrigin: string;
  maxWaczBytes: number;
  fetchTimeoutMs: number;
  viewerDir: string;
  /** ビューアの固定 (viewer.lock.json)。 */
  viewer: { tag: string; commit: string };
  /** 自分のバージョン (package.json) と、build の時の tag・revision。 */
  build: { version: string; tag: string | undefined; revision: string | undefined };
  log: (line: string) => void;
  /** Chromium への繋ぎ方。試験が差し替える。 */
  connect?: typeof connectReplayer;
}

export interface Service {
  controlPort: number;
  replayPort: number;
  close: () => Promise<void>;
}

/** CDP の待ち受けの、バージョンを答える URL (`--cdp` の終わりに `/` が付いていても、同じ URL になる)。 */
export const versionUrl = (cdpUrl: string): string => new URL("/json/version", cdpUrl).href;

/** CDP の待ち受けに聞いた、Chromium のバージョン (`Chrome/156.0.0.0`)。届かなければ undefined。 */
export const chromiumProduct = async (cdpUrl: string): Promise<string | undefined> => {
  try {
    const response = await fetch(versionUrl(cdpUrl), { signal: AbortSignal.timeout(3_000) });
    if (!response.ok) return undefined;
    const body = (await response.json()) as { Browser?: unknown };
    return typeof body.Browser === "string" ? body.Browser : undefined;
  } catch {
    return undefined;
  }
};

/** その住所に、待ち受けを置けるか (この機械の口の住所か)。 */
const canListenOn = (host: string): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => {
      resolve(false);
    });
    probe.listen(0, host, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });

/** どの口でも待ち受ける、の書き方か。 */
const isWildcard = (host: string): boolean => host === "0.0.0.0" || host === "::" || host === "";

export const startService = async (options: ServeOptions): Promise<Service> => {
  const connect = options.connect ?? connectReplayer;
  // 確かめ用の待ち受けを置けない住所では、どの頼みも確かめられない。起きる時に断る
  if (!(await canListenOn(options.self))) {
    throw new RangeError(
      `このサービスの住所 (${options.self}) に、待ち受けを置けない。Chromium から見た、この機械の口の住所を --self で渡すこと`,
    );
  }
  const version: FidelityVersion = { viewer: options.viewer.tag, judge: JUDGE_VERSION };
  const host = await startReplayHost({
    viewerDir: options.viewerDir,
    host: options.replayListen,
    port: options.replay.port,
  });

  /** 制御用の待ち受けの番号。待ち受けを起こした後に決まる。 */
  let controlPort = options.control.port;
  /** ページから見た、制御用の待ち受けの host。どの口でも待ち受ける時は、このサービスの住所。 */
  const controlHost = isWildcard(options.control.host) ? options.self : options.control.host;

  const check = async (wacz: Uint8Array, signal: AbortSignal): Promise<CheckResult> => {
    let replayer: Awaited<ReturnType<typeof connectReplayer>>;
    try {
      replayer = await connect({
        cdpUrl: options.cdpUrl,
        host,
        address: options.replay,
        listenHost: options.self,
        probeHost: options.self,
        // ページから届いてはいけない所: 頼みを受ける待ち受けと、Chromium の CDP (このサービスが繋ぐ住所)
        forbidden: [
          `http://${controlHost}:${String(controlPort)}/healthz`,
          versionUrl(options.cdpUrl),
        ],
        // この Chromium は、このサービスだけが使う。前の繋ぎの閉じ損ねた試行が在れば、先に片付ける
        disposeLeftovers: true,
      });
    } catch {
      throw new CheckUnavailable("chromium-unavailable");
    }
    // 頼む側がやめたら、試行の context を閉じて、Chromium との繋ぎを切る (再生の途中でも止まる)
    const stop = (): void => {
      void replayer.close().catch(() => undefined);
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      // 繋いでいる間に、もうやめていた時 (後から付けた受け手は、呼ばれない)
      signal.throwIfAborted();
      try {
        await replayer.assertIsolated();
      } catch (error) {
        if (!(error instanceof ReplayError)) throw error;
        throw new CheckUnavailable(
          error.problem === "host-unreachable" ? "replay-unreachable" : "not-isolated",
        );
      }
      let result: CheckResult;
      try {
        result = await checkWacz(wacz, replayer, DEFAULT_THRESHOLDS);
      } catch (error) {
        // 再生の途中で Chromium が居なくなると、繋ぎの誤りが、そのまま出てくる事が在る。
        // 読めない WACZ・頼む側がやめた、でなければ、Chromium に届くかを見て、やり直せる誤りにする
        if (
          !(error instanceof WaczError) &&
          !signal.aborted &&
          (await chromiumProduct(options.cdpUrl)) === undefined
        ) {
          throw new CheckUnavailable("chromium-unavailable");
        }
        throw error;
      }
      // 再生が開けなかった訳が、Chromium が居なくなった事なら、判定にしない (やり直せる誤りにする)
      const { verdict } = result.report;
      if (
        verdict.verdict === "undetermined" &&
        verdict.reason === "replay-failed" &&
        (await chromiumProduct(options.cdpUrl)) === undefined
      ) {
        throw new CheckUnavailable("chromium-unavailable");
      }
      return result;
    } finally {
      signal.removeEventListener("abort", stop);
      await replayer.close().catch(() => undefined);
    }
  };

  let control: Awaited<ReturnType<typeof startControl>>;
  try {
    control = await startControl({
      host: options.control.host,
      port: options.control.port,
      version,
      token: options.token,
      describe: async () => ({
        name: "capture-fidelity",
        version: options.build.version,
        tag: options.build.tag ?? null,
        revision: options.build.revision ?? null,
        fidelity: version,
        viewer: options.viewer,
        thresholds: DEFAULT_THRESHOLDS,
        chromium: (await chromiumProduct(options.cdpUrl)) ?? null,
      }),
      fetch: {
        allowedOrigin: options.waczOrigin,
        maxBytes: options.maxWaczBytes,
        timeoutMs: options.fetchTimeoutMs,
      },
      check,
      log: options.log,
    });
  } catch (error) {
    await host.close();
    throw error;
  }
  controlPort = control.port;
  return {
    controlPort,
    replayPort: host.port,
    close: async () => {
      await control.close();
      await host.close();
    },
  };
};
