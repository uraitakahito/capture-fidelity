/**
 * WACZ 1 本の、再生の確かめ。撮った時の絵を取り出し、再生して絵を撮り、比べて、判定を出す。
 *
 * 再生するのは、比べられると分かった時だけ: 撮った時の絵が無い・撮った Chromium の版が違う・
 * 待ち方の記録が無い WACZ は、再生せずに「判じられない」にする (再生しても、比べる相手が無い)。
 */
import { decodeImage, encodeLosslessWebp, ImageError } from "../compare/image.js";
import { type Comparison, comparePixels, type Pixels, SizeMismatch } from "../compare/pixels.js";
import {
  type MovingRegion,
  ReplayError,
  type Replayer,
  type ReplayResult,
} from "../replay/replayer.js";
import type { SettleResult } from "../replay/settle.js";
import { timestampOf } from "../wacz/cdxj.js";
import { AFTER_LOAD } from "../wacz/facts.js";
import { openWacz } from "../wacz/wacz.js";
import { judge, JUDGE_VERSION, type Thresholds, undetermined, type Verdict } from "./judge.js";

/** 誤り (400 以上) で返った、再生の要求 1 つ。 */
export interface FailedRequest {
  status: number;
  /** 元の URL。 */
  url: string;
  /**
   * その URL を記録した時の HTTP の状態 (WACZ の索引から)。索引に無ければ undefined。
   * - undefined: 撮った時に無かった要求 (再生で初めて出た)
   * - 再生と同じ誤りの状態: 撮った時も誤りで、再生はそのとおりに答えた
   * - 400 より小さい: 記録は在るのに、再生が答えられていない
   */
  recordedStatus: number | undefined;
}

/** 比べた数。 */
export interface Numbers {
  total: number;
  compared: number;
  different: number;
  comparedRatio: number;
  differentRatio: number;
  rows: Comparison["rows"];
}

export interface CheckReport {
  judgeVersion: number;
  thresholds: Thresholds;
  /** 撮ったページ。 */
  page: { url: string; date: string };
  /** 撮った Chromium と、再生した Chromium。 */
  browser: { captured: string | undefined; replayed: string };
  verdict: Verdict;
  /** 再生した時だけ在る。 */
  replay?: {
    settle: SettleResult;
    /** 撮った時の、待ちの終わり方。 */
    capturedEndedBy: "quiet" | "deadline";
    moving: MovingRegion[];
    notFound: boolean;
    requests: { total: number; failed: FailedRequest[] };
    outside: string[];
  };
  /** 2 枚を比べられた時だけ在る。 */
  numbers?: Numbers;
}

/** 報告と、報告に添える絵 (どれも WebP)。 */
export interface CheckResult {
  report: CheckReport;
  pictures: { captured?: Uint8Array; replayed?: Uint8Array; diff?: Uint8Array };
}

export const checkWacz = async (
  bytes: Uint8Array,
  replayer: Pick<Replayer, "product" | "replay">,
  thresholds: Thresholds,
): Promise<CheckResult> => {
  const wacz = openWacz(bytes);
  const { facts } = wacz;
  const base = {
    judgeVersion: JUDGE_VERSION,
    thresholds,
    page: facts.page,
    browser: { captured: facts.browser, replayed: replayer.product },
  };
  const stop = (verdict: Verdict, captured?: Uint8Array): CheckResult => ({
    report: { ...base, verdict },
    pictures: captured === undefined ? {} : { captured },
  });

  const picture = wacz.stagePicture(AFTER_LOAD);
  if (picture.kind === "skipped") return stop(undetermined("no-picture", picture.reason));
  if (picture.kind === "none") return stop(undetermined("no-picture"));
  if (picture.kind === "problem") return stop(undetermined("picture-unreadable", picture.problem));
  if (facts.browser !== replayer.product) {
    return stop(undetermined("browser-mismatch"), picture.webp);
  }
  const timestamp = timestampOf(facts.page.date);
  const [devicePixelRatio] = facts.devicePixelRatios;
  if (facts.settle === undefined || timestamp === undefined || devicePixelRatio === undefined) {
    return stop(undetermined("settle-unknown"), picture.webp);
  }

  // 絵として開けない物は、再生する前に断る
  let capturedPixels: Pixels;
  try {
    capturedPixels = await decodeImage(picture.webp);
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    return stop(undetermined("picture-unreadable", "not-an-image"));
  }

  let replayed: ReplayResult;
  try {
    replayed = await replayer.replay({
      wacz: bytes,
      pageUrl: facts.page.url,
      timestamp,
      viewport: facts.viewport,
      devicePixelRatio,
      limits: facts.settle,
    });
  } catch (error) {
    if (!(error instanceof ReplayError)) throw error;
    return stop(undetermined("replay-failed", error.problem), picture.webp);
  }

  const recorded = new Map<string, number>();
  for (const line of wacz.index) {
    const status = Number(line.status);
    // 同じ URL の記録がいくつも在れば、誤りでない物を採る
    if (Number.isInteger(status) && (recorded.get(line.url) ?? 1000) >= 400) {
      recorded.set(line.url, status);
    }
  }
  const replay = {
    settle: replayed.settle,
    capturedEndedBy: facts.settle.endedBy,
    moving: replayed.moving,
    notFound: replayed.notFound,
    requests: {
      total: replayed.requests.total,
      failed: replayed.requests.failed.map((item) => ({
        ...item,
        recordedStatus: recorded.get(item.url),
      })),
    },
    outside: replayed.outside,
  };
  const pictures = { captured: picture.webp, replayed: replayed.webp };
  // 撮った時の絵は、スクロールバーを隠して撮ってある。隠せなかった再生の絵とは、比べない
  if (!replayed.scrollbarsHidden) {
    return {
      report: { ...base, verdict: undetermined("replay-failed", "scrollbars-not-hidden"), replay },
      pictures,
    };
  }

  let comparison: Comparison;
  try {
    comparison = comparePixels(capturedPixels, await decodeImage(replayed.webp), {
      tolerance: thresholds.tolerance,
      exclude: replayed.moving.map((region) => region.rect),
    });
  } catch (error) {
    if (!(error instanceof SizeMismatch)) throw error;
    return {
      report: { ...base, verdict: undetermined("size-mismatch", error.message), replay },
      pictures,
    };
  }
  const { diff, ...numbers } = comparison;
  return {
    report: { ...base, verdict: judge(thresholds, replayed, comparison), replay, numbers },
    pictures: { ...pictures, diff: await encodeLosslessWebp(diff) },
  };
};
