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

describe("試行の隔て", () => {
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

  it("2 つの試行を続けて流しても、前の試行の物は残らない", async () => {
    const contextsBefore = browser.browserContexts().length;

    const first = await checkWacz(await fixture("static"), replayer, STRICT);
    const second = await checkWacz(await fixture("video"), replayer, STRICT);
    const third = await checkWacz(await fixture("static"), replayer, STRICT);

    // どの試行も、再生できている
    expect(first.report.verdict).toEqual({ verdict: "same" });
    expect(second.report.numbers).toBeDefined();
    expect(third.report.verdict).toEqual({ verdict: "same" });
    // 試行の context は、閉じてある
    expect(browser.browserContexts()).toHaveLength(contextsBefore);
    // 新しい context からは、前の試行の service worker も IndexedDB も見えない
    const context = await browser.createBrowserContext();
    try {
      expect(await leftoversIn(context)).toEqual({ workers: 0, databases: [] });
    } finally {
      await context.close();
    }
  });
});
