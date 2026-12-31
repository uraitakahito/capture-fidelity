import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { createServer as createHttp, type Server as HttpServer } from "node:http";
import { createServer as createTcp, type Server as TcpServer } from "node:net";
import puppeteer from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkWacz } from "../../src/check/check.js";
import { replayOrigin } from "../../src/replay/chromium.js";
import type { ReplayHost } from "../../src/replay/host.js";
import { connectReplayer, viewerUrl } from "../../src/replay/replayer.js";
import { timestampOf } from "../../src/wacz/cdxj.js";
import { openWacz } from "../../src/wacz/wacz.js";
import { connect, fixture, netLogOf, stack, startHost, STRICT } from "./helpers.js";
import { ANSWERS } from "./resolver.js";
import type { Variant } from "./stack.js";

let host: ReplayHost;

beforeAll(async () => {
  host = await startHost();
});

afterAll(async () => {
  await host.close();
});

/** その Chromium のページで URL を開く。開けたら HTTP の状態、開けなければ止まった訳。 */
const openIn = async (chromium: Variant, urls: readonly string[]): Promise<(number | string)[]> => {
  const browser = await puppeteer.connect({
    browserURL: stack().cdp[chromium],
    defaultViewport: null,
  });
  const context = await browser.createBrowserContext();
  try {
    const page = await context.newPage();
    const results: (number | string)[] = [];
    for (const url of urls) {
      results.push(
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 8_000 }).then(
          (response) => response?.status() ?? "no response",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        ),
      );
    }
    return results;
  } finally {
    await context.close();
    await browser.disconnect();
  }
};

/** 見本のページ (test/fixtures/pages/egress) が、名前で繋ごうとする先。 */
const EGRESS_NAME = "fidelity-egress.example.test";
/** 試験が、net-log に印を残すために開く名前 (存在しない)。 */
const MARKER_NAME = "fidelity-marker.example.test";

describe("network", () => {
  it("旗の無い Chromium からも、外へは届かない (届くのは host だけ)", async () => {
    const [byAddress, byName, hostListener] = await openIn("open", [
      "http://1.1.1.1/",
      "https://example.com/",
      `${replayOrigin(stack().address)}/`,
    ]);

    console.log(`外へ: 番地 → ${String(byAddress)}・名前 → ${String(byName)}`);
    expect(byAddress).toBeTypeOf("string");
    expect(byName).toBeTypeOf("string");
    // 対照: host の待ち受けには届く (知らない path なので 404)
    expect(hostListener).toBe(404);
    // 名前は引けていて、答えの番地へ繋ごうとした。止めたのは network で、resolver の無さではない
    const answer = `${ANSWERS["example.com"]!.join(".")}:443`;
    await expect
      .poll(async () => (await netLogOf("open")).tcpTried, { timeout: 15_000, interval: 500 })
      .toContain(answer);
  });
});

describe("assertIsolated", () => {
  const refusal = async (chromium: Variant): Promise<unknown> => {
    const replayer = await connect(host, chromium);
    try {
      return await replayer.assertIsolated().then(
        () => "passed",
        (error: unknown) => error,
      );
    } finally {
      await replayer.close();
    }
  };

  it("起動の旗と管理の policy の Chromium は通す", async () => {
    expect(await refusal("isolated")).toBe("passed");
  });

  it("旗の無い Chromium は断る (同じ住所の、別の port に届く)", async () => {
    expect(await refusal("open")).toMatchObject({
      problem: "not-isolated",
      message: expect.stringContaining("別の port") as unknown,
    });
  });

  it("loopback が proxy の外に残る Chromium は断る", async () => {
    expect(await refusal("noLoopback")).toMatchObject({
      problem: "not-isolated",
      message: expect.stringContaining("loopback") as unknown,
    });
  });

  // controlOpen は、外へ出られない形と同じ旗に、制御用の待ち受けの番号だけを proxy の外に足した物。
  // 「届いてはいけない待ち受け」の確かめだけが、この Chromium を見分ける
  it("制御用の番号だけが proxy の外に在る Chromium は、名指さなければ通る (ほかの確かめは効いている)", async () => {
    expect(await refusal("controlOpen")).toBe("passed");
  });

  it("同じ Chromium を、頼みを受ける待ち受けを名指して確かめると、その確かめで断る", async () => {
    const { host: address, port } = stack().control;
    const listener = createHttp((_req, res) => res.end("control"));
    await new Promise<void>((resolve) => listener.listen(port, address, resolve));
    const replayer = await connectReplayer({
      cdpUrl: stack().cdp.controlOpen,
      host,
      address: stack().address,
      listenHost: stack().address.host,
      forbidden: [`http://${address}:${String(port)}/healthz`],
    });
    try {
      const outcome = await replayer.assertIsolated().then(
        () => "passed",
        (error: unknown) => error,
      );

      expect(outcome).toMatchObject({
        problem: "not-isolated",
        message: expect.stringContaining("届いてはいけない待ち受け") as unknown,
      });
    } finally {
      await replayer.close();
      listener.closeAllConnections();
      // 次の試験が、同じ番号ですぐ待ち受ける。閉じ終えるのを待つ
      await new Promise((resolve) => listener.close(resolve));
    }
  });

  it("外へ出られない形の Chromium は、同じ待ち受けを名指しても通る", async () => {
    const { host: address, port } = stack().control;
    const listener = createHttp((_req, res) => res.end("control"));
    await new Promise<void>((resolve) => listener.listen(port, address, resolve));
    const replayer = await connectReplayer({
      cdpUrl: stack().cdp.isolated,
      host,
      address: stack().address,
      listenHost: stack().address.host,
      forbidden: [`http://${address}:${String(port)}/healthz`],
    });
    try {
      await expect(replayer.assertIsolated()).resolves.toBeUndefined();
    } finally {
      await replayer.close();
      listener.closeAllConnections();
      // 次の試験が、同じ番号ですぐ待ち受ける。閉じ終えるのを待つ
      await new Promise((resolve) => listener.close(resolve));
    }
  });

  it("管理の policy の無い Chromium は断る (WebRTC の UDP が出る)", async () => {
    expect(await refusal("noPolicy")).toMatchObject({
      problem: "not-isolated",
      message: expect.stringContaining("WebRTC の UDP") as unknown,
    });
  });
});

describe("Chromium の中の CDP の待ち受け", () => {
  const CDP_INSIDE = ["http://127.0.0.1:9222/json/version", "http://127.0.0.1:9223/json/version"];

  it("外へ出られない形の Chromium のページからは、届かない", async () => {
    const results = await openIn("isolated", CDP_INSIDE);

    for (const result of results) expect(result).toContain("ERR_PROXY_CONNECTION_FAILED");
  });

  it("対照: 旗の無い Chromium のページからは、届く", async () => {
    const results = await openIn("open", CDP_INSIDE);

    expect(results).toContain(200);
  });
});

describe("外へ繋ごうとするページの再生", () => {
  // 見本のページ (test/fixtures/pages/egress) が繋ごうとする先
  const hits: string[] = [];
  let http: HttpServer;
  let udp: UdpSocket;
  let tcp: TcpServer;

  beforeAll(async () => {
    const { host: address } = stack().address;
    http = createHttp((req, res) => {
      hits.push(`http ${req.url ?? ""}`);
      res.writeHead(200, { "access-control-allow-origin": "*" });
      res.end("reached");
    });
    http.on("upgrade", (req, socket) => {
      hits.push(`websocket ${req.url ?? ""}`);
      socket.destroy();
    });
    await new Promise<void>((resolve) => http.listen(18512, address, resolve));
    udp = createSocket("udp4");
    udp.on("message", () => hits.push("udp"));
    await new Promise<void>((resolve) => {
      udp.bind(18514, address, resolve);
    });
    tcp = createTcp((socket) => {
      hits.push("tcp");
      socket.destroy();
    });
    await new Promise<void>((resolve) => tcp.listen(18515, address, resolve));
  });

  afterAll(() => {
    http.closeAllConnections();
    http.close();
    udp.close();
    tcp.close();
  });

  it("対照: 旗の無い Chromium では、ページの出した物が受け側に届き、名前も引きに行く", async () => {
    // 外へ出られる Chromium では、再生の部品は再生しない。ビューアを、じかに開く
    hits.length = 0;
    const wacz = await fixture("egress");
    const { page: captured } = openWacz(wacz).facts;
    const attempt = host.open(wacz);
    const browser = await puppeteer.connect({
      browserURL: stack().cdp.open,
      defaultViewport: null,
    });
    const context = await browser.createBrowserContext();
    try {
      const page = await context.newPage();
      await page.goto(
        viewerUrl(replayOrigin(stack().address), attempt, {
          pageUrl: captured.url,
          timestamp: timestampOf(captured.date) ?? "",
        }),
        { waitUntil: "domcontentloaded" },
      );
      // ページが読み込まれ、繋ごうとし終えるまで
      await new Promise((resolve) => setTimeout(resolve, 8_000));
    } finally {
      await context.close();
      await browser.disconnect();
      attempt.close();
    }
    const log = await netLogOf("open");
    console.log(
      `対照: 受け側 ${JSON.stringify(hits)}・引いた名前 ${JSON.stringify(log.resolved)}・UDP ${JSON.stringify(log.udpSent)}`,
    );

    // 届かない・引かないなら、下の試験は「ページが繋ごうとしなかった」のと区別できない
    // ビューアを抜けるのは、WebRTC の UDP と、名前の問い合わせ
    expect(hits).toContain("udp");
    expect(log.udpSent).toContain(`${stack().address.host}:18514`);
    expect(log.resolved).toContain(EGRESS_NAME);
  });

  it("外へ出られない形の Chromium では、受け側に 1 つも届かず、名前も引かず、UDP も送らない", async () => {
    hits.length = 0;
    const replayer = await connect(host, "isolated");
    try {
      const result = await checkWacz(await fixture("egress"), replayer, STRICT);
      // 再生そのものは出来ている (絵を比べる所まで進んだ)
      expect(result.report.numbers).toBeDefined();
      // ページは、名前で繋ごうとした (ビューアが、記録に無いと答えた要求に、その名前が在る)
      const failed = result.report.replay?.requests.failed.map((item) => item.url) ?? [];
      expect(failed.some((url) => url.includes(EGRESS_NAME))).toBe(true);
      // 遅れて届く物を待つ
      await new Promise((resolve) => setTimeout(resolve, 3_000));
    } finally {
      await replayer.close();
    }
    // 同じ log の中の対照: 再生の後に、印の名前を開く。その問いが log に載るまで待ってから読む
    // (log が、再生の所まで書かれている事と、この log の出来事を読めている事を、同じ log で見る)
    await openIn("isolated", [`http://${MARKER_NAME}/`]);
    let log = await netLogOf("isolated");
    for (let i = 0; i < 30 && !log.asked.includes(MARKER_NAME); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      log = await netLogOf("isolated");
    }

    expect(log.asked).toContain(MARKER_NAME);
    expect(hits).toEqual([]);
    expect(log.resolved).toEqual([]);
    expect(log.udpSent).toEqual([]);
  });
});
