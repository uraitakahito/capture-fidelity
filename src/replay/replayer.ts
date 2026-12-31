/**
 * Chromium を動かして、WACZ 1 本を再生し、撮った時と同じ窓で絵を撮る。
 *
 * - Chromium には CDP で繋ぐ (起こすのは、ここではない)。繋ぐ先は、外へ出られない形で起こした
 *   Chromium (chromium.ts)。そうなっているかは `assertIsolated` で確かめる。**確かめが通るまで、
 *   `replay` は 1 本も再生しない** (呼ぶ側が確かめを飛ばしても、初めの `replay` が自分で確かめる)。
 * - 試行ごとに、新しい browser context を作って、終わりに閉じる。service worker・cache・cookie は
 *   context と一緒に消える。再生用の待ち受けの path も、試行ごとに別 (host.ts)。
 * - 再生は、ビューアの中の枠 (iframe) に出る。ビューアは、枠を撮った時の窓の大きさで作り、外の窓に
 *   入りきらなければ縮めて見せる。縮むと絵の画素が撮った時と合わないので、外の窓を、ビューアの帯の
 *   ぶんだけ高くして、縮まない (枠が、撮った時の窓と同じ大きさで見える) ようにする。絵は、枠の所だけを
 *   切って撮る。
 * - 絵の形式と品質は、撮った時 (BrowserHive) と同じ (WebP・品質 80)。スクロールバーを隠す CSS も同じ。
 * - 絵の大きさは、倍率に依らず、撮った時の窓の大きさ (CSS の px)。BrowserHive が残す絵がそうなので、
 *   揃える。倍率 1 では、枠の所を切って (`clip`) 撮る。`clip` は倍率を落とす事が在る (BrowserHive が
 *   Chrome 156 で測った) ので、倍率が 1 でなければ、BrowserHive と同じに `clip` を渡さず、帯ごと PNG で撮り、
 *   枠の所を切り出してから圧縮する (先に圧縮すると、圧縮の升が帯のぶんずれる)。
 */
import { createSocket } from "node:dgram";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import puppeteer, {
  type Browser,
  type BrowserContext,
  type Frame,
  type Page,
} from "puppeteer-core";
import { cropToWebp, imageSize } from "../compare/image.js";
import type { Rect } from "../compare/pixels.js";
import { type ReplayAddress, replayOrigin } from "./chromium.js";
import { VIEWER_FILES } from "../viewer/lock.js";
import type { ReplayHost } from "./host.js";
import { type SettleLimits, type SettleResult, waitSettled } from "./settle.js";

/**
 * 再生できなかった訳。
 * - not-isolated     Chromium が、再生用の待ち受けのほかに届く (届かないと確かめられない)
 * - host-unreachable Chromium から、再生用の待ち受けに届かない (ビューアを開けない)
 * - frame-missing    ビューアが、再生の枠を出さなかった
 * - frame-size       再生の枠を、撮った時の窓の大きさに出来なかった
 * - load-timeout     再生のページの文書が、読める所まで来なかった
 * - screenshot       絵を撮れなかった (撮れた絵の大きさが、窓と合わない時も)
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
  /** 手元で、確かめ用の待ち受けを置く住所。 */
  listenHost: string;
  /**
   * Chromium から見た、確かめ用の待ち受けの住所。渡さなければ、再生用の待ち受けの host (`address.host`)。
   * 再生用の待ち受けを、別の住所 (network の gateway) に出している時は、このサービスの口の住所を渡す
   * (確かめ用の待ち受けに、Chromium が network の上で届きうる事が要る。src/service/self-address.ts)。
   */
  probeHost?: string;
  /**
   * ページから届いてはいけない URL (頼みを受ける待ち受けなど)。外へ出られない形の確かめで、
   * どれにも届かない事を見る。届く物が在れば、再生しない。
   */
  forbidden?: readonly string[];
  /**
   * 繋いだ時に Chromium に残っている context (前の繋ぎの、閉じ損ねた試行) を、先に閉じる。
   * その Chromium を、このサービスだけが使う時にだけ渡す。
   */
  disposeLeftovers?: boolean;
  /** 待つ長さ (ms)。渡さなければ既定。短くするのは、試験だけ。 */
  timings?: Partial<Timings>;
}

export interface Timings {
  /** 1 つの段 (ビューアが開く・枠が出る・文書が読める所まで来る) に使う長さ。 */
  stepMs: number;
  /** WebRTC が UDP を出すかを見る長さ。出る時は、数百 ms の内に出る。 */
  webrtcMs: number;
}

const DEFAULT_TIMINGS: Timings = { stepMs: 30_000, webrtcMs: 1_500 };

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
  /** 再生の絵 (WebP)。窓と同じ大きさ。 */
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
  /** スクロールバーを隠す CSS を、ページに入れられたか (ページの CSP が断る事が在る)。 */
  scrollbarsHidden: boolean;
}

export interface Replayer {
  /** 繋いだ Chromium (`Chrome/156.0.8078.79`)。 */
  product: string;
  /** Chromium が、再生用の待ち受けだけに届く事を確かめる。違えば ReplayError を投げる。 */
  assertIsolated: () => Promise<void>;
  /** 再生して絵を撮る。確かめがまだ通っていなければ、先に確かめる (通らなければ、再生しない)。 */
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

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 再生の要求の URL から、元の URL を取り出す。再生の要求でなければ undefined。
 * 形は `/…/w/<collection>/[:<hash>/]<14 桁><種類>_/<元の URL>`。
 */
export const replayedUrl = (url: string): string | undefined =>
  /\/w\/[^/]+\/(?::[0-9a-f]+\/)?\d{14}[a-z]{0,2}_\/(.*)$/.exec(url)?.[1];

/**
 * その要求を、「通信が静まったか」の数えに入れるか。
 *
 * **ビューア自身の要求は数えない**: ビューアは、再生用の待ち受けへ、集まりの情報を聞く要求 (`…/w/api/c/…`)
 * を出し、それが終わらないまま残る事が在る (Chromium 156・capture-player v0.14.0 で見た。残ると、動かない
 * ページでも通信が静まらず、待ちが、いつも最長で終わる)。撮った時 (BrowserHive) には、ビューアは居ない。
 *
 * 外すのは、ビューアの物だと知っている形だけ (ビューアの file・その試行の WACZ・`w/api/`)。知らない形は
 * 数える: 書き換えの漏れたページの要求かもしれず、落とすと、読み込みの途中で絵を撮る。
 *
 * `base` は、その試行の URL の頭 (`http://host:port/<token>/`)。
 */
export const countsForSettle = (url: string, base: string): boolean => {
  if (!url.startsWith(base)) return true;
  const path = url.slice(base.length).split(/[?#]/)[0] ?? "";
  const viewerFile = path === "" || (VIEWER_FILES as readonly string[]).includes(path);
  return !viewerFile && !path.startsWith("wacz/") && !path.startsWith("w/api/");
};

/** ビューアを開く URL。 */
export const viewerUrl = (
  origin: string,
  attempt: { path: string; waczPath: string },
  request: { pageUrl: string; timestamp: string },
): string =>
  `${origin}${attempt.path}?source=${encodeURIComponent(attempt.waczPath)}&embed=replayonly` +
  `#view=replay&url=${encodeURIComponent(request.pageUrl)}&ts=${request.timestamp}`;

/**
 * ページの要素の矩形 (CSS の px) を、絵の画素の矩形にして、絵の内に切る。絵の外なら undefined。
 * 絵は窓と同じ大きさなので、倍率は掛けない。
 */
export const toPictureRect = (
  css: { left: number; top: number; right: number; bottom: number },
  viewport: { width: number; height: number },
): Rect | undefined => {
  const left = Math.max(0, Math.floor(css.left));
  const top = Math.max(0, Math.floor(css.top));
  const right = Math.min(viewport.width, Math.ceil(css.right));
  const bottom = Math.min(viewport.height, Math.ceil(css.bottom));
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

/** その枠の、子・孫の frame。 */
const descendantsOf = (frame: Frame): Frame[] =>
  frame.childFrames().flatMap((child) => [child, ...descendantsOf(child)]);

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

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** frame を入れている要素の、ページの中の位置。読めなければ (枠が外れた など) undefined。 */
const boxOf = async (frame: Frame): Promise<Box | undefined> => {
  try {
    const element = await frame.frameElement();
    return (await element?.boundingBox()) ?? undefined;
  } catch {
    return undefined;
  }
};

/** 枠が、撮った時の窓と同じ大きさで見えているか (縮んでいないか)。 */
const sameSize = (
  box: { width: number; height: number },
  viewport: { width: number; height: number },
): boolean =>
  Math.abs(box.width - viewport.width) < 0.01 && Math.abs(box.height - viewport.height) < 0.01;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** URL の origin。読めなければ undefined。 */
const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/** 繋いである Chromium から、再生の部品を作る。 */
export const replayerFor = async (
  browser: Browser,
  options: Omit<ReplayerOptions, "cdpUrl">,
): Promise<Replayer> => {
  const origin = replayOrigin(options.address);
  /** 再生の枠の上に在る、ビューアの帯の高さ (CSS の px)。1 度測ったら、次の試行から使う。 */
  let bandHeight = 0;
  /** この繋ぎで、外へ出られない事を確かめたか。 */
  let isolated = false;
  const timings = { ...DEFAULT_TIMINGS, ...options.timings };
  /**
   * この繋ぎで開いていて、まだ閉じていない context。context は、繋ぎを切っても Chromium に残る
   * (中のページは、記録したサイトの script を走らせ続ける)。繋ぎを切る前に、みな閉じる。
   */
  const open = new Set<BrowserContext>();
  const openContext = async (): Promise<BrowserContext> => {
    const context = await browser.createBrowserContext();
    open.add(context);
    return context;
  };
  /** 1 度だけ閉じる (繋ぎを切る時に閉じた物を、試行の終わりにもう 1 度閉じに行かない)。 */
  const closeContext = async (context: BrowserContext): Promise<void> => {
    if (open.delete(context)) await context.close().catch(() => undefined);
  };
  if (options.disposeLeftovers === true) {
    const keep = browser.defaultBrowserContext();
    for (const context of browser.browserContexts()) {
      if (context !== keep) await context.close().catch(() => undefined);
    }
  }

  const assertIsolated = async (): Promise<void> => {
    const hits: string[] = [];
    const canary = createServer((req, res) => {
      hits.push(`http ${req.url ?? ""}`);
      res.end("reached");
    });
    const datagrams = createSocket("udp4");
    datagrams.on("message", () => hits.push("udp"));
    const notIsolated = (what: string): ReplayError =>
      new ReplayError(
        "not-isolated",
        `Chromium が、再生用の待ち受けのほかに届く (か、届かないと確かめられない): ${what}。` +
          "外へ出られない形 (起動の旗と、管理の policy) で起こした Chromium に繋ぐこと",
      );
    let context: BrowserContext | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        canary.once("error", reject);
        canary.listen(0, options.listenHost, resolve);
      });
      await new Promise<void>((resolve, reject) => {
        datagrams.once("error", reject);
        datagrams.bind(0, options.listenHost, resolve);
      });
      const probeHost = options.probeHost ?? options.address.host;
      const canaryUrl = `http://${probeHost}:${String((canary.address() as AddressInfo).port)}/canary`;
      const stun = `stun:${probeHost}:${String(datagrams.address().port)}`;
      context = await openContext();
      const page = await context.newPage();
      /** 開こうとして、止まった訳 (開けたら undefined)。 */
      const refusal = (url: string): Promise<string | undefined> =>
        page
          .goto(url, { waitUntil: "domcontentloaded", timeout: 10_000 })
          .then(() => undefined)
          .catch(messageOf);

      // 同じ住所の別の port には届かない (proxy の外に置いたのは、再生用の待ち受けだけ)。
      // 止まった訳が proxy でなければ (繋ぎに行って断られた・時間切れ)、旗は効いていない
      if ((await refusal(canaryUrl))?.includes(PROXY_REFUSED) !== true || hits.length > 0) {
        throw notIsolated("このサービスの、別の port");
      }
      // loopback (Chromium と同じ所で待ち受ける CDP など) も、proxy の外に無い
      if ((await refusal(LOOPBACK_PROBE))?.includes(PROXY_REFUSED) !== true) {
        throw notIsolated("loopback");
      }
      // 名指しの、届いてはいけない所 (頼みを受ける待ち受けなど) にも、届かない
      for (const url of options.forbidden ?? []) {
        if ((await refusal(url))?.includes(PROXY_REFUSED) !== true) {
          throw notIsolated("届いてはいけない待ち受け");
        }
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
      await sleep(timings.webrtcMs);
      if (hits.length > 0) throw notIsolated("WebRTC の UDP");
      isolated = true;
    } finally {
      if (context !== undefined) await closeContext(context);
      canary.closeAllConnections();
      // 待ち受ける前に落ちた時は、閉じる物が無い
      if (canary.listening) canary.close();
      try {
        datagrams.close();
      } catch {
        // bind の前に落ちた
      }
    }
  };

  /** 動く所を、枠と、その中の frame から集める (絵の画素の矩形)。 */
  const inspect = async (
    frame: Frame,
    frameBox: Box,
    request: ReplayRequest,
  ): Promise<{ moving: MovingRegion[]; notFound: boolean }> => {
    const moving: MovingRegion[] = [];
    let notFound = false;
    for (const inner of [frame, ...descendantsOf(frame)]) {
      // 中の frame の位置は、枠の左上からの差で直す
      const innerBox = inner === frame ? frameBox : await boxOf(inner);
      if (innerBox === undefined) continue;
      const inspection = (await inner.evaluate(INSPECT).catch(() => undefined)) as
        Inspection | undefined;
      if (inspection === undefined) continue;
      if (inner === frame) notFound = inspection.notFound;
      const dx = innerBox.x - frameBox.x;
      const dy = innerBox.y - frameBox.y;
      for (const item of inspection.moving) {
        const rect = toPictureRect(
          {
            // 中の frame からはみ出す分は、見えていない
            left: dx + Math.max(0, item.left),
            top: dy + Math.max(0, item.top),
            right: dx + Math.min(innerBox.width, item.right),
            bottom: dy + Math.min(innerBox.height, item.bottom),
          },
          request.viewport,
        );
        if (rect !== undefined) moving.push({ kind: item.kind, rect });
      }
    }
    return { moving, notFound };
  };

  const replay = async (request: ReplayRequest): Promise<ReplayResult> => {
    if (!isolated) await assertIsolated();
    const context = await openContext();
    // 試行を開くのは、閉じる所 (finally) に入れる所まで来てから
    let attempt: ReturnType<ReplayHost["open"]> | undefined;
    try {
      const opened = options.host.open(request.wacz);
      attempt = opened;
      const page = await context.newPage();
      const url = viewerUrl(origin, opened, request);

      /** 動いている要求。開き直すたびに作り直す (前の回の要求の終わりが、次の回の数を減らさない)。 */
      let inflight = new Set<unknown>();
      let lastNetwork = performance.now();
      let total = 0;
      let failed: { status: number; url: string }[] = [];
      const outside = new Set<string>();
      const noteOutside = (requested: string): void => {
        if (/^https?:|^wss?:/.test(requested) && originOf(requested) !== originOf(origin)) {
          outside.add(requested);
        }
      };
      page.on("request", (requested) => {
        noteOutside(requested.url());
        if (!countsForSettle(requested.url(), `${origin}${opened.path}`)) return;
        inflight.add(requested);
        lastNetwork = performance.now();
      });
      const ended = (requested: unknown): void => {
        if (inflight.delete(requested)) lastNetwork = performance.now();
      };
      page.on("requestfinished", ended);
      page.on("requestfailed", ended);
      page.on("response", (response) => {
        const original = replayedUrl(response.url());
        if (original === undefined || !inflight.has(response.request())) return;
        total += 1;
        if (response.status() >= 400) failed.push({ status: response.status(), url: original });
      });
      const session = await page.createCDPSession();
      await session.send("Network.enable");
      session.on("Network.webSocketCreated", (event) => {
        noteOutside(event.url);
      });

      // 枠が、撮った時の窓と同じ大きさで見えるまで (帯の高さを知らない 1 度目は、測って開き直す)
      for (let pass = 0; ; pass += 1) {
        await page.setViewport({
          width: request.viewport.width,
          height: request.viewport.height + bandHeight,
          deviceScaleFactor: request.devicePixelRatio,
        });
        inflight = new Set();
        total = 0;
        failed = [];
        await page
          .goto(url, { waitUntil: "domcontentloaded", timeout: timings.stepMs })
          .catch((error: unknown) => {
            throw new ReplayError(
              "host-unreachable",
              `ビューアを開けなかった: ${messageOf(error)}`,
            );
          });
        const frame = await until(() => replayFrameOf(page), timings.stepMs);
        if (frame === undefined) {
          throw new ReplayError("frame-missing", "ビューアが、再生の枠を出さなかった");
        }
        const box = await until(() => boxOf(frame), timings.stepMs);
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
        // 帯の高さが小数なら、切り上げたぶん枠が高くなり、次の周の sameSize が断る (frame-size)。
        // なので、ここを通った枠の上端は画素の境に在り、絵を切り出してもページは半画素ずれない
        bandHeight = Math.ceil(box.y);
        await page.goto("about:blank").catch(() => undefined);
      }

      /** 枠の文書の状態 (`loading`・`interactive`・`complete`)。枠は途中で替わるので、その時々の枠で読む。 */
      const readyState = async (): Promise<string | undefined> => {
        const current = replayFrameOf(page);
        if (current === undefined) return undefined;
        const state = await current.evaluate("document.readyState").catch(() => undefined);
        return typeof state === "string" ? state : undefined;
      };
      // 時計の始まり: 文書が読める所まで来た時 (撮った時の、goto が返った時に当たる)
      const readable = await until(async () => {
        const state = await readyState();
        return state === undefined || state === "loading" ? undefined : true;
      }, timings.stepMs);
      if (readable === undefined) {
        throw new ReplayError("load-timeout", "再生のページの文書が、読める所まで来なかった");
      }
      const startedAt = performance.now();
      let loadedAtMs: number | undefined;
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
          const complete = loadedAtMs !== undefined || (await readyState()) === "complete";
          const elapsedMs = performance.now() - startedAt;
          if (complete) loadedAtMs ??= elapsedMs;
          return {
            elapsedMs,
            loadedAtMs,
            inflight: inflight.size,
            lastNetworkMs: Math.max(0, lastNetwork - startedAt),
            lastDomMs: quietFor === null ? undefined : Math.max(0, elapsedMs - quietFor),
          };
        },
        sleep,
      );

      const frame = replayFrameOf(page);
      const box = frame === undefined ? undefined : await boxOf(frame);
      if (frame === undefined || box === undefined) {
        throw new ReplayError("frame-missing", "待ちの後に、再生の枠が無い");
      }
      if (!sameSize(box, request.viewport)) {
        throw new ReplayError(
          "frame-size",
          `再生の枠が ${String(box.width)}x${String(box.height)} に変わった`,
        );
      }
      const scrollbarsHidden = await frame.addStyleTag({ content: HIDE_SCROLLBAR_CSS }).then(
        () => true,
        () => false,
      );
      const { moving, notFound } = await inspect(frame, box, request);
      const clipped = request.devicePixelRatio === 1;
      const shot = await session
        .send("Page.captureScreenshot", {
          ...(clipped
            ? { ...SCREENSHOT, clip: { x: box.x, y: box.y, ...request.viewport, scale: 1 } }
            : { format: "png" }),
        })
        .catch((error: unknown) => {
          throw new ReplayError("screenshot", `絵を撮れなかった: ${messageOf(error)}`);
        });
      const taken = Buffer.from(shot.data, "base64");
      // 切り出す前に、撮れた絵が窓の CSS の px と同じ大きさかを見る (違えば、切る所がずれる)
      const wanted = clipped
        ? request.viewport
        : { width: request.viewport.width, height: request.viewport.height + bandHeight };
      const size = await imageSize(taken).catch(() => undefined);
      if (size?.width !== wanted.width || size.height !== wanted.height) {
        throw new ReplayError(
          "screenshot",
          `撮れた絵が ${size === undefined ? "開けない" : `${String(size.width)}x${String(size.height)}`} で、` +
            `窓の ${String(wanted.width)}x${String(wanted.height)} と合わない`,
        );
      }
      const webp = clipped
        ? taken
        : await cropToWebp(
            taken,
            { x: Math.round(box.x), y: Math.round(box.y), ...request.viewport },
            SCREENSHOT.quality,
          ).catch((error: unknown) => {
            throw new ReplayError("screenshot", messageOf(error));
          });
      return {
        webp,
        settle,
        moving,
        notFound,
        requests: { total, failed: [...failed] },
        outside: [...outside],
        scrollbarsHidden,
      };
    } finally {
      await closeContext(context);
      attempt?.close();
    }
  };

  return {
    product: await browser.version(),
    assertIsolated,
    replay,
    close: async () => {
      // 途中の試行が在れば、その context を閉じてから切る (切った後では、閉じる手が届かない)
      for (const context of [...open]) await closeContext(context);
      await browser.disconnect();
    },
  };
};

/** Chromium に CDP で繋いで、再生の部品を作る。 */
export const connectReplayer = async (options: ReplayerOptions): Promise<Replayer> =>
  replayerFor(
    await puppeteer.connect({ browserURL: options.cdpUrl, defaultViewport: null }),
    options,
  );
