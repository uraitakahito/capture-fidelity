/**
 * WACZ の `datapackage.json` から、撮った時の事 (どのページを・どの窓で・どう待って・絵を残したか) を読む。
 *
 * 読むのは BrowserHive の WACZ の欄 (`browserhive:capture`)。この欄が無い WACZ は、撮った時の絵も環境も
 * 持たないので、受けない。
 */

/** WACZ として読めない・BrowserHive の WACZ でない。字は、そのまま人に出す。 */
export class WaczError extends Error {
  override name = "WaczError";
}

/** 読み込みの後の絵の時点の名。再生と比べるのは、この時点の絵。 */
export const AFTER_LOAD = "after-load";

/**
 * 絵の時点 1 つ (`browserhive:capture.screenshots[]` の 1 項目)。
 * - kept: 絵を残した (絵のレコードの名・時刻・Record-ID・長さ)
 * - skipped: BrowserHive が残さなかった (訳は `disabled`・`secret`・`withheld`・`task-budget`・`failed`)
 * - invalid: 項目の形が半端 (どちらとも読めない)
 */
export type ScreenshotEntry =
  | { stage: string; kind: "kept"; url: string; date: string; record: string; bytes: number }
  | { stage: string; kind: "skipped"; reason: string }
  | { stage: string; kind: "invalid" };

/** 撮った時の、読み込みの後の待ち方と、待ちの終わり方。 */
export interface Settle {
  /** quiet = 静まった・deadline = 最長まで待っても、ページがまだ動いていた。 */
  endedBy: "quiet" | "deadline";
  minMs: number;
  maxMs: number;
  quietMs: number;
  networkConcurrency: number;
}

export interface CaptureFacts {
  /** BrowserHive のバージョン (`35.7.0`)。 */
  build: string | undefined;
  /**
   * 撮った Chromium (`Chrome/156.0.8078.79`)。読めない時は undefined ——
   * 判じる側は、バージョンが違う時と同じに「判じられない」にする (同じバージョンで撮ったとは言えないため)。
   */
  browser: string | undefined;
  /** 撮ったページ。再生で開くのは、この URL と時刻。 */
  page: { url: string; date: string };
  viewport: { width: number; height: number };
  /** 撮った倍率。1 つ以上。 */
  devicePixelRatios: number[];
  /** 待ち方の記録。古いバージョンの WACZ には無い。 */
  settle: Settle | undefined;
  /** 絵の時点ごとの項目。欄が無ければ空。 */
  screenshots: ScreenshotEntry[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;

const nonNegative = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const readScreenshot = (item: unknown): ScreenshotEntry | undefined => {
  if (!isRecord(item)) return undefined;
  const stage = text(item["stage"]);
  if (stage === undefined) return undefined;
  const reason = text(item["skipped"]);
  if (reason !== undefined) return { stage, kind: "skipped", reason };
  const url = text(item["url"]);
  const date = text(item["date"]);
  const record = text(item["record"]);
  const bytes = positive(item["bytes"]);
  if (url === undefined || date === undefined || record === undefined || bytes === undefined) {
    return { stage, kind: "invalid" };
  }
  return { stage, kind: "kept", url, date, record, bytes };
};

const readSettle = (value: unknown): Settle | undefined => {
  if (!isRecord(value)) return undefined;
  const limits = value["limits"];
  const endedBy = value["endedBy"];
  if (!isRecord(limits) || (endedBy !== "quiet" && endedBy !== "deadline")) return undefined;
  const minMs = nonNegative(limits["minMs"]);
  const maxMs = nonNegative(limits["maxMs"]);
  const quietMs = nonNegative(limits["quietMs"]);
  const networkConcurrency = nonNegative(limits["networkConcurrency"]);
  if (
    minMs === undefined ||
    maxMs === undefined ||
    quietMs === undefined ||
    networkConcurrency === undefined
  ) {
    return undefined;
  }
  return { endedBy, minMs, maxMs, quietMs, networkConcurrency };
};

/** `datapackage.json` の字から、撮った時の事を読む。要る欄が無ければ WaczError。 */
export const readCaptureFacts = (datapackageJson: string): CaptureFacts => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(datapackageJson);
  } catch {
    throw new WaczError("datapackage.json が JSON として読めない");
  }
  if (!isRecord(parsed)) throw new WaczError("datapackage.json が object でない");
  const capture = parsed["browserhive:capture"];
  if (!isRecord(capture)) {
    throw new WaczError(
      "BrowserHive の WACZ でない (datapackage.json に browserhive:capture が無い)",
    );
  }

  const url = text(parsed["mainPageURL"]);
  const date = text(parsed["mainPageDate"]);
  if (url === undefined || date === undefined) {
    throw new WaczError("datapackage.json に mainPageURL か mainPageDate が無い");
  }

  const settings = capture["settings"];
  const viewport = isRecord(settings) ? settings["viewport"] : undefined;
  const width = isRecord(viewport) ? positive(viewport["width"]) : undefined;
  const height = isRecord(viewport) ? positive(viewport["height"]) : undefined;
  if (width === undefined || height === undefined) {
    throw new WaczError("datapackage.json に、撮った時の窓の大きさ (settings.viewport) が無い");
  }
  const ratios = isRecord(settings) ? settings["devicePixelRatios"] : undefined;
  const devicePixelRatios = Array.isArray(ratios) ? ratios.map(positive) : [];
  if (devicePixelRatios.length === 0 || devicePixelRatios.includes(undefined)) {
    throw new WaczError("datapackage.json に、撮った時の倍率 (settings.devicePixelRatios) が無い");
  }

  const build = capture["build"];
  const browser = capture["browser"];
  const screenshots = capture["screenshots"];
  return {
    build: isRecord(build) ? text(build["version"]) : undefined,
    browser: isRecord(browser) ? text(browser["product"]) : undefined,
    page: { url, date },
    viewport: { width, height },
    devicePixelRatios: devicePixelRatios as number[],
    settle: readSettle(capture["settle"]),
    screenshots: Array.isArray(screenshots)
      ? screenshots.map(readScreenshot).filter((entry) => entry !== undefined)
      : [],
  };
};
