/**
 * `POST /checks` の答え (判定が出た時の JSON) を、確かめの結果から組む。
 *
 * 外へ出す答えなので、URL から query と fragment を落とす (query には、利用者の名乗りや鍵が入りうる)。
 * 絵は base64 で入れる。頼む側が、受けて保管庫に置く。
 */
import type { Attempt, CapturedPictureLocation, CheckResult, Numbers } from "../check/check.js";
import type { Thresholds, Verdict } from "../check/judge.js";
import type { MovingRegion } from "../replay/replayer.js";
import type { SettleResult } from "../replay/settle.js";

/** 検収のバージョン。この組が変わると、頼む側は確かめ直す。 */
export interface FidelityVersion {
  /** ビューア (capture-player) の tag。 */
  viewer: string;
  /** 判定の決まりのバージョン。 */
  judge: number;
}

/** 答えに載せる、誤りで返った要求の数の上限 (答えの大きさを抑える。総数は別に載せる)。 */
export const MAX_FAILED_LISTED = 200;

export interface CheckAnswer {
  attemptId: string;
  version: FidelityVersion;
  verdict: Verdict;
  thresholds: Thresholds;
  /** 撮ったページ (URL は query を落とした物)。 */
  page: { url: string; date: string };
  browser: { captured: string | undefined; replayed: string };
  numbers?: Numbers;
  /** 再生した順の、回ごとの結果。再生しなかった時は無い。 */
  attempts?: Attempt[];
  replay?: {
    settle: SettleResult;
    capturedEndedBy: "quiet" | "deadline";
    moving: MovingRegion[];
    notFound: boolean;
    requests: {
      total: number;
      /** 誤りで返った要求の総数。 */
      failedCount: number;
      /** その内、頭から `MAX_FAILED_LISTED` 本まで。 */
      failed: { status: number; url: string; recordedStatus: number | undefined }[];
    };
    /** 外へ出そうとした要求の宛先 (query を落とし、重なりを除いた物)。 */
    outside: string[];
  };
  /** 撮った時の絵の在り処。絵が無ければ無い。 */
  capturedPicture?: CapturedPictureLocation;
  /** 判定に要る絵 (WebP の base64)。 */
  pictures: { replayed?: string; diff?: string };
  elapsedMs: number;
}

/** URL から、query と fragment と名乗りを落とす。URL として読めなければ、空の字。 */
export const stripQuery = (text: string): string => {
  try {
    const url = new URL(text);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return "";
  }
};

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

export const toAnswer = (
  result: CheckResult,
  context: { attemptId: string; version: FidelityVersion; elapsedMs: number },
): CheckAnswer => {
  const { report, pictures } = result;
  const answer: CheckAnswer = {
    attemptId: context.attemptId,
    version: context.version,
    verdict: report.verdict,
    thresholds: report.thresholds,
    page: { url: stripQuery(report.page.url), date: report.page.date },
    browser: report.browser,
    pictures: {},
    elapsedMs: context.elapsedMs,
  };
  if (report.numbers !== undefined) answer.numbers = report.numbers;
  if (report.attempts !== undefined) answer.attempts = report.attempts;
  if (report.replay !== undefined) {
    const { requests, outside, ...rest } = report.replay;
    answer.replay = {
      ...rest,
      requests: {
        total: requests.total,
        failedCount: requests.failed.length,
        failed: requests.failed
          .slice(0, MAX_FAILED_LISTED)
          .map((item) => ({ ...item, url: stripQuery(item.url) })),
      },
      outside: [...new Set(outside.map(stripQuery))],
    };
  }
  if (result.captured !== undefined) answer.capturedPicture = result.captured;
  // 絵: 「同じ」は再生の絵だけ。ほかは、在る物 (再生の絵・差の絵)。再生しなかった時は、1 枚も無い
  if (pictures.replayed !== undefined) answer.pictures.replayed = base64(pictures.replayed);
  if (pictures.diff !== undefined && report.verdict.verdict !== "same") {
    answer.pictures.diff = base64(pictures.diff);
  }
  return answer;
};
