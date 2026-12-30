/**
 * Chromium を動かして、WACZ 1 本を再生し、撮った時と同じ窓で絵を撮る。
 *
 * - Chromium には CDP で繋ぐ (起こすのは、ここではない)。繋ぐ先は、外へ出られない形で起こした
 *   Chromium (chromium.ts)。そうなっているかは `assertIsolated` で確かめる。
 * - 試行ごとに、新しい browser context を作って、終わりに閉じる。service worker・cache・cookie は
 *   context と一緒に消える。再生用の待ち受けの path も、試行ごとに別 (host.ts)。
 * - 再生は、ビューアの中の枠 (iframe) に出る。ビューアは、枠を撮った時の窓の大きさで作り、外の窓に
 *   入りきらなければ縮めて見せる。縮むと絵の画素が撮った時と合わないので、外の窓を、ビューアの帯の
 *   ぶんだけ高くして、縮まない (枠が、撮った時の窓と同じ大きさで見える) ようにする。絵は、枠の所だけを
 *   切って撮る。
 * - 絵の形式と品質は、撮った時 (BrowserHive) と同じ (WebP・品質 80)。スクロールバーを隠す CSS も同じ。
 */
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import puppeteer, { type Browser, type Frame, type Page } from "puppeteer-core";
import type { Rect } from "../compare/pixels.js";
import { type ReplayAddress, replayOrigin } from "./chromium.js";
import type { ReplayHost } from "./host.js";
import { type SettleLimits, type SettleResult, waitSettled } from "./settle.js";

/**
 * 再生できなかった訳。
 * - not-isolated     Chromium が、再生用の待ち受けのほかに届く (届かないと確かめられない)
 * - host-unreachable Chromium から、再生用の待ち受けに届かない
 * - frame-missing    ビューアが、再生の枠を出さなかった
 * - frame-size       再生の枠を、撮った時の窓の大きさに出来なかった
 * - load-timeout     再生のページが、読み込みを終えなかった
 * - screenshot       絵を撮れなかった
 */
export type ReplayProblem =
  | "not-isolated"
  | "host-unreachable"
  | "frame-missing"
  | "frame-size"
  | "load-timeout"
  | "screenshot";

export class ReplayError extends Error {
  override name = "ReplayError";
  constructor(
    readonly problem: ReplayProblem,
    message: string,
  ) {
    super(message);
  }
}

export interface ReplayerOptions {
  /** Chromium の CDP の待ち受け (`http://127.0.0.1:9222`)。 */
  cdpUrl: string;
  /** 動いている再生用の待ち受け。 */
  host: ReplayHost;
  /** Chromium から見た、再生用の待ち受けの住所。 */
  address: ReplayAddress;
  /** 手元で、確かめ用の待ち受けを置く住所 (再生用の待ち受けと同じ住所)。 */
  listenHost: string;
}

export interface ReplayRequest {
  wacz: Uint8Array;
  /** 撮ったページの URL。 */
  pageUrl: string;
  /** 撮った時刻 (14 桁)。 */
  timestamp: string;
  /** 撮った時の窓 (CSS の px)。 */
  viewport: { width: number; height: number };
  /** 撮った時の倍率。 */
  devicePixelRatio: number;
  /** 撮った時の待ちの長さ。 */
  limits: SettleLimits;
}

export interface MovingRegion {
  kind: "video" | "canvas" | "animation";
  /** 絵の画素。 */
  rect: Rect;
}

export interface ReplayResult {
  /** 再生の絵 (WebP・品質 80)。 */
  webp: Uint8Array;
  settle: SettleResult;
  /** 動く所 (動画・canvas・動いている animation)。絵の画素で、絵の内に切ってある。 */
  moving: MovingRegion[];
  /** ビューアが「記録に無い」と出した。 */
  notFound: boolean;
  /** 再生のページが出した要求の数と、誤り (400 以上) で返った物 (元の URL)。 */
  requests: { total: number; failed: { status: number; url: string }[] };
  /** ページが、再生用の待ち受けのほかへ出そうとした要求の URL (止められた物も含む)。 */
  outside: string[];
}

export interface Replayer {
  /** 繋いだ Chromium (`Chrome/156.0.8078.79`)。 */
  product: string;
  /** Chromium が、再生用の待ち受けだけに届く事を確かめる。違えば ReplayError を投げる。 */
  assertIsolated: () => Promise<void>;
  replay: (request: ReplayRequest) => Promise<ReplayResult>;
  /** CDP の繋ぎを切る (Chromium は止めない)。 */
  close: () => Promise<void>;
}

/** 撮った時 (BrowserHive) と同じ、スクロールバーを隠す CSS。 */
export const HIDE_SCROLLBAR_CSS = "::-webkit-scrollbar { display: none !important; }";

/** 絵の指定。撮った時 (BrowserHive) と同じ。 */
const SCREENSHOT = { format: "webp", quality: 80 } as const;

/** proxy を通そうとして止まった時の、Chromium の誤りの名。 */
const PROXY_REFUSED = "ERR_PROXY_CONNECTION_FAILED";

/**
 * loopback が proxy の外に無いかを見る宛先。誰かが待ち受けているかは、関わらない (proxy を通るなら、
 * どの番号でも proxy で止まる)。Chromium が自分で断る番号 (1・7・9 など) は避ける。
 */
const LOOPBACK_PROBE = "http://127.0.0.1:64999/";

/** WebRTC が UDP を出すかを見る長さ (ms)。出る時は、数百 ms の内に出る。 */
const WEBRTC_WAIT_MS = 1_500;

/** 1 つの段 (枠が出る・読み込みが終わる) に使う長さ (ms)。 */
const STEP_TIMEOUT_MS = 30_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 再生の要求の URL から、元の URL を取り出す。再生の要求でなければ undefined。
 * 形は `/…/w/<collection>/[:<hash>/]<14 桁><種類>_/<元の URL>`。
 */
export const replayedUrl = (url: string): string | undefined =>
  /\/w\/[^/]+\/(?::[0-9a-f]+\/)?\d{14}[a-z]{0,2}_\/(.*)$/.exec(url)?.[1];

/** ビューアを開く URL。 */
export const viewerUrl = (
  origin: string,
  attempt: { path: string; waczPath: string },
  request: { pageUrl: string; timestamp: string },
): string =>
  `${origin}${attempt.path}?source=${encodeURIComponent(attempt.waczPath)}&embed=replayonly` +
  `#view=replay&url=${encodeURIComponent(request.pageUrl)}&ts=${request.timestamp}`;

/** ページの要素の矩形 (CSS の px) を、絵の画素の矩形にして、絵の内に切る。絵の外なら undefined。 */
export const toPictureRect = (
  css: { left: number; top: number; right: number; bottom: number },
  viewport: { width: number; height: number },
  ratio: number,
): Rect | undefined => {
  const left = Math.max(0, Math.floor(css.left * ratio));
  const top = Math.max(0, Math.floor(css.top * ratio));
  const right = Math.min(Math.round(viewport.width * ratio), Math.ceil(css.right * ratio));
  const bottom = Math.min(Math.round(viewport.height * ratio), Math.ceil(css.bottom * ratio));
  if (right <= left || bottom <= top) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
};

/** ページの中で走る: DOM の変わりを見張り始める (要素の出入りと字の書き換え)。 */
const WATCH_DOM = `(() => {
  const key = Symbol.for("capture-fidelity.dom");
  if (window[key] !== undefined) return;
  const state = { last: performance.now() };
  new MutationObserver(() => { state.last = performance.now(); })
    .observe(document, { subtree: true, childList: true, characterData: true });
  window[key] = state;
})()`;

/** ページの中で走る: DOM が最後に変わってからの ms。見張っていなければ null。 */
const DOM_QUIET_FOR = `(() => {
  const state = window[Symbol.for("capture-fidelity.dom")];
  return state === undefined ? null : performance.now() - state.last;
})()`;

/** ページの中で走る: 動く所と、「記録に無い」の表示。 */
const INSPECT = `(() => {
  const moving = [];
  const push = (kind, element) => {
    if (element === null || element === undefined || typeof element.getBoundingClientRect !== "function") return;
    const r = element.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    moving.push({ kind, left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  };
  for (const element of document.querySelectorAll("video")) push("video", element);
  for (const element of document.querySelectorAll("canvas")) push("canvas", element);
  for (const animation of document.getAnimations()) {
    if (animation.playState === "running") push("animation", animation.effect && animation.effect.target);
  }
  const text = document.body === null ? "" : document.body.innerText;
  return { moving, notFound: text.includes("Archived Page Not Found") };
})()`;

interface Inspection {
  moving: {
    kind: MovingRegion["kind"];
    left: number;
    top: number;
    right: number;
    bottom: number;
  }[];
  notFound: boolean;
}

/** 再生の枠 (再生の URL を開いている frame のうち、いちばん外の物)。 */
const replayFrameOf = (page: Page): Frame | undefined =>
  page
    .frames()
    .find(
      (frame) =>
        replayedUrl(frame.url()) !== undefined &&
        replayedUrl(frame.parentFrame()?.url() ?? "") === undefined,
    );

const until = async <T>(
  read: () => T | undefined | Promise<T | undefined>,
  timeoutMs: number,
): Promise<T | undefined> => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) return undefined;
    await sleep(50);
  }
};

const boxOf = async (
  frame: Frame,
): Promise<{ x: number; y: number; width: number; height: number } | undefined> => {
  const element = await frame.frameElement();
  const box = await element?.boundingBox();
  return box ?? undefined;
};

/** 枠が、撮った時の窓と同じ大きさで見えているか (縮んでいないか)。 */
const sameSize = (
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): boolean =>
  Math.abs(box.width - viewport.width) < 0.01 && Math.abs(box.height - viewport.height) < 0.01;

export const connectReplayer = async (options: ReplayerOptions): Promise<Replayer> => {
  const browser: Browser = await puppeteer.connect({
    browserURL: options.cdpUrl,
    defaultViewport: null,
  });
  const origin = replayOrigin(options.address);
  /** 再生の枠の上に在る、ビューアの帯の高さ (CSS の px)。1 度測ったら、次の試行から使う。 */
  let bandHeight = 0;

  const assertIsolated = async (): Promise<void> => {
    const hits: string[] = [];
    const canary = createServer((req, res) => {
      hits.push(`http ${req.url ?? ""}`);
      res.end("reached");
    });
    await new Promise<void>((resolve, reject) => {
      canary.once("error", reject);
      canary.listen(0, options.listenHost, resolve);
    });
    const datagrams = createSocket("udp4");
    datagrams.on("message", () => hits.push("udp"));
    await new Promise<void>((resolve, reject) => {
      datagrams.once("error", reject);
      datagrams.bind(0, options.listenHost, resolve);
    });
    const canaryUrl = `http://${options.address.host}:${String((canary.address() as AddressInfo).port)}/canary`;
    const stun = `stun:${options.address.host}:${String(datagrams.address().port)}`;
    const notIsolated = (what: string): ReplayError =>
      new ReplayError(
        "not-isolated",
        `Chromium が、再生用の待ち受けのほかに届く (か、届かないと確かめられない): ${what}。` +
          "外へ出られない形 (起動の旗と、管理の policy) で起こした Chromium に繋ぐこと",
      );
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      /** 開こうとして、止まった訳 (開けたら undefined)。 */
      const refusal = (url: string): Promise<string | undefined> =>
        page
          .goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 })
          .then(() => undefined)
          .catch((error: unknown) => (error instanceof Error ? error.message : String(error)));

      // 同じ住所の別の port には届かない (proxy の外に置いたのは、再生用の待ち受けだけ)。
      // 止まった訳が proxy でなければ (繋ぎに行って断られた・時間切れ)、旗は効いていない
      if ((await refusal(canaryUrl))?.includes(PROXY_REFUSED) !== true || hits.length > 0) {
        throw notIsolated("同じ住所の、別の port");
      }
      // loopback (Chromium と同じ所で待ち受ける CDP など) も、proxy の外に無い
      if ((await refusal(LOOPBACK_PROBE))?.includes(PROXY_REFUSED) !== true) {
        throw notIsolated("loopback");
      }
      // 再生用の待ち受けには届く (知らない path なので 404)。止まった移動の後始末が、次の文書に
      // 掛からないように、新しいページで開く
      const reachable = await context.newPage();
      const reached = await reachable
        .goto(`${origin}/`, { waitUntil: "domcontentloaded", timeout: 10_000 })
        .then((response) => response?.status())
        .catch(() => undefined);
      if (reached !== 404) {
        throw new ReplayError(
          "host-unreachable",
          `Chromium から、再生用の待ち受け (${origin}) に届かない`,
        );
      }
      // WebRTC の UDP は、proxy を通らない。管理の policy が効いていれば、1 つも出ない
      await reachable.evaluate(`(() => {
        const peer = new RTCPeerConnection({ iceServers: [{ urls: ${JSON.stringify(stun)} }] });
        peer.createDataChannel("x");
        return peer.createOffer().then((offer) => peer.setLocalDescription(offer));
      })()`);
      await sleep(WEBRTC_WAIT_MS);
      if (hits.length > 0) throw notIsolated("WebRTC の UDP");
    } finally {
      await context.close();
      canary.closeAllConnections();
      canary.close();
      datagrams.close();
    }
  };

  const replay = async (request: ReplayRequest): Promise<ReplayResult> => {
    const attempt = options.host.open(request.wacz);
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      const url = viewerUrl(origin, attempt, request);

      let inflight = 0;
      let lastNetwork = Date.now();
      let total = 0;
      const failed: { status: number; url: string }[] = [];
      const outside = new Set<string>();
      const noteOutside = (requested: string): void => {
        if (/^https?:|^wss?:/.test(requested) && !requested.startsWith(`${origin}/`)) {
          outside.add(requested);
        }
      };
      page.on("request", (requested) => {
        inflight += 1;
        lastNetwork = Date.now();
        noteOutside(requested.url());
      });
      const settled = (): void => {
        inflight = Math.max(0, inflight - 1);
        lastNetwork = Date.now();
      };
      page.on("requestfinished", settled);
      page.on("requestfailed", settled);
      page.on("response", (response) => {
        const original = replayedUrl(response.url());
        if (original === undefined) return;
        total += 1;
        if (response.status() >= 400) failed.push({ status: response.status(), url: original });
      });
      const session = await page.createCDPSession();
      await session.send("Network.enable");
      session.on("Network.webSocketCreated", (event) => {
        noteOutside(event.url);
      });

      // 枠が、撮った時の窓と同じ大きさで見えるまで (帯の高さを知らない 1 度目は、測って開き直す)
      let frame: Frame | undefined;
      for (let pass = 0; ; pass += 1) {
        await page.setViewport({
          width: request.viewport.width,
          height: request.viewport.height + bandHeight,
          deviceScaleFactor: request.devicePixelRatio,
        });
        inflight = 0;
        total = 0;
        failed.length = 0;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: STEP_TIMEOUT_MS });
        frame = await until(() => replayFrameOf(page), STEP_TIMEOUT_MS);
        if (frame === undefined) {
          throw new ReplayError("frame-missing", "ビューアが、再生の枠を出さなかった");
        }
        const found = frame;
        const box = await until(() => boxOf(found), STEP_TIMEOUT_MS);
        if (box === undefined) {
          throw new ReplayError("frame-missing", "再生の枠の位置を読めなかった");
        }
        if (sameSize(box, request.viewport)) break;
        if (pass > 0) {
          throw new ReplayError(
            "frame-size",
            `再生の枠が ${String(box.width)}x${String(box.height)} で、撮った時の窓 ` +
              `${String(request.viewport.width)}x${String(request.viewport.height)} にならない`,
          );
        }
        bandHeight = Math.ceil(box.y);
        await page.goto("about:blank");
      }

      // load を待つ (枠の文書は、途中で替わる事がある。その時々の枠で見る)
      const loaded = await until(async () => {
        const current = replayFrameOf(page);
        if (current === undefined) return undefined;
        const complete = await current
          .evaluate('document.readyState === "complete"')
          .catch(() => false);
        return complete === true ? true : undefined;
      }, STEP_TIMEOUT_MS);
      if (loaded === undefined) {
        throw new ReplayError("load-timeout", "再生のページが、読み込みを終えなかった");
      }

      const loadedAt = Date.now();
      const settle = await waitSettled(
        request.limits,
        async () => {
          const current = replayFrameOf(page);
          const quietFor =
            current === undefined
              ? null
              : await current
                  .evaluate(`${WATCH_DOM}, ${DOM_QUIET_FOR}`)
                  .then((value) => (typeof value === "number" ? value : null))
                  .catch(() => null);
          const elapsedMs = Date.now() - loadedAt;
          return {
            elapsedMs,
            inflight,
            lastNetworkMs: Math.max(0, lastNetwork - loadedAt),
            lastDomMs: quietFor === null ? undefined : Math.max(0, elapsedMs - quietFor),
          };
        },
        sleep,
      );

      frame = replayFrameOf(page) ?? frame;
      await frame.addStyleTag({ content: HIDE_SCROLLBAR_CSS }).catch(() => undefined);
      const inspection = (await frame.evaluate(INSPECT).catch(() => undefined)) as
        Inspection | undefined;
      const box = await boxOf(frame);
      if (box === undefined) {
        throw new ReplayError("screenshot", "再生の枠の位置を読めなかった");
      }
      if (!sameSize(box, request.viewport)) {
        throw new ReplayError(
          "frame-size",
          `再生の枠が ${String(box.width)}x${String(box.height)} に変わった`,
        );
      }
      const shot = await session
        .send("Page.captureScreenshot", {
          ...SCREENSHOT,
          clip: { x: box.x, y: box.y, ...request.viewport, scale: 1 },
        })
        .catch((error: unknown) => {
          throw new ReplayError(
            "screenshot",
            `絵を撮れなかった: ${error instanceof Error ? error.message : String(error)}`,
          );
        });

      const moving: MovingRegion[] = [];
      for (const item of inspection?.moving ?? []) {
        const rect = toPictureRect(item, request.viewport, request.devicePixelRatio);
        if (rect !== undefined) moving.push({ kind: item.kind, rect });
      }
      return {
        webp: Buffer.from(shot.data, "base64"),
        settle,
        moving,
        notFound: inspection?.notFound ?? false,
        requests: { total, failed: [...failed] },
        outside: [...outside],
      };
    } finally {
      await context.close().catch(() => undefined);
      attempt.close();
    }
  };

  return {
    product: await browser.version(),
    assertIsolated,
    replay,
    close: async () => {
      await browser.disconnect();
    },
  };
};
