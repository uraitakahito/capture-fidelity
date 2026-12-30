import puppeteer, { type Browser, type BrowserContext } from "puppeteer-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkWacz } from "../../src/check/check.js";
import { replayOrigin } from "../../src/replay/chromium.js";
import type { ReplayHost } from "../../src/replay/host.js";
import { type Replayer, viewerUrl } from "../../src/replay/replayer.js";
import { timestampOf } from "../../src/wacz/cdxj.js";
import { openWacz } from "../../src/wacz/wacz.js";
import { connect, fixture, stack, startHost, STRICT } from "./helpers.js";

let host: ReplayHost;
let replayer: Replayer;
let browser: Browser;

beforeAll(async () => {
  host = await startHost();
  replayer = await connect(host, "isolated");
  browser = await puppeteer.connect({ browserURL: stack().cdp.isolated, defaultViewport: null });
});

afterAll(async () => {
  await browser.disconnect();
  await replayer.close();
  await host.close();
});

/** その context で、再生用の待ち受けの origin に残っている物 (service worker の数と、IndexedDB の名)。 */
const leftoversIn = async (
  context: BrowserContext,
): Promise<{ workers: number; databases: string[] }> => {
  const page = await context.newPage();
  await page.goto(`${replayOrigin(stack().address)}/`, { waitUntil: "domcontentloaded" });
  const workers = (await page.evaluate(
    "navigator.serviceWorker.getRegistrations().then((found) => found.length)",
  )) as number;
  const databases = (await page.evaluate(
    "indexedDB.databases().then((found) => found.map((item) => item.name))",
  )) as string[];
  await page.close();
  return { workers, databases };
};

/**
 * Chromium に在る context の id (どの繋ぎが作った物も)。puppeteer の `browserContexts()` は、自分の
 * 繋ぎで作った物しか持たないので、再生の部品 (別の繋ぎ) が作った context は、CDP に聞く。
 */
const contextIds = async (): Promise<string[]> => {
  const session = await browser.target().createCDPSession();
  try {
    const { browserContextIds } = await session.send("Target.getBrowserContexts");
    return [...browserContextIds].sort();
  } finally {
    await session.detach();
  }
};

/** 再生用の待ち受けの origin を開いている target (ページ・枠・worker)。どの context の物も。 */
const replayTargets = async (): Promise<string[]> => {
  const session = await browser.target().createCDPSession();
  try {
    const { targetInfos } = await session.send("Target.getTargets");
    return targetInfos
      .filter((target) => target.url.startsWith(replayOrigin(stack().address)))
      .map((target) => `${target.type} ${target.url}`);
  } finally {
    await session.detach();
  }
};

describe("試行の隔て", () => {
  it("対照: ほかの繋ぎが作って閉じていない context は、数に出る", async () => {
    const before = await contextIds();
    const other = await puppeteer.connect({
      browserURL: stack().cdp.isolated,
      defaultViewport: null,
    });
    try {
      const context = await other.createBrowserContext();

      // 出なければ、下の「再生の後に、context が残っていない」は、見えていないだけになる
      expect(await contextIds()).toHaveLength(before.length + 1);

      await context.close();
      expect(await contextIds()).toEqual(before);
    } finally {
      await other.disconnect();
    }
  });

  it("対照: 同じ context の中では、前の再生の service worker と IndexedDB が見える", async () => {
    const wacz = await fixture("static");
    const { page: captured } = openWacz(wacz).facts;
    const attempt = host.open(wacz);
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
      await page.waitForFunction("navigator.serviceWorker.controller !== null", {
        timeout: 30_000,
      });

      const left = await leftoversIn(context);

      // 見えなければ、下の試験は「見る手が効いていない」のと区別できない
      expect(left.workers).toBeGreaterThan(0);
      expect(left.databases.length).toBeGreaterThan(0);
    } finally {
      await context.close();
      attempt.close();
    }
  });

  it("試行を続けて流しても、前の試行の context も、そのページや worker も残らない", async () => {
    const contextsBefore = await contextIds();

    const first = await checkWacz(await fixture("static"), replayer, STRICT);
    const second = await checkWacz(await fixture("video"), replayer, STRICT);
    const third = await checkWacz(await fixture("static"), replayer, STRICT);

    // どの試行も、再生できている
    expect(first.report.verdict).toEqual({ verdict: "same" });
    expect(second.report.numbers).toBeDefined();
    expect(third.report.verdict).toEqual({ verdict: "same" });
    // 試行の context は、どれも閉じてある (service worker と IndexedDB は、context と一緒に消える)
    expect(await contextIds()).toEqual(contextsBefore);
    // 再生用の待ち受けの origin を開いたままの物は、どの context にも無い (片付けが済むのを、少し待つ)
    let targets = await replayTargets();
    for (let i = 0; i < 20 && targets.length > 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
      targets = await replayTargets();
    }
    expect(targets).toEqual([]);
    // 再生の部品は、既定の context を使っていない (そこには、何も残っていない)
    expect(await leftoversIn(browser.defaultBrowserContext())).toEqual({
      workers: 0,
      databases: [],
    });
  });
});
