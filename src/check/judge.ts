/**
 * 再生の確かめの判定。比べた数から、「同じ」「違いあり」「判じられない」を決める。
 *
 * 決めるのは数だけで、ここでは絵も Chromium も触らない。線 (許し・割合) は、呼ぶ側が渡す。
 */
import type { Comparison } from "../compare/pixels.js";

/** 判定の決まりの版。線の意味や、訳の分け方を変えたら上げる。 */
export const JUDGE_VERSION = 1;

/** 判定の線。 */
export interface Thresholds {
  /** 色の差の許し (1 画素の R・G・B の差の絶対値の和が、これを超えたら「違う」)。 */
  tolerance: number;
  /** 比べた画素の内、違った割合が、これを超えたら「違いあり」。 */
  maxDifferentRatio: number;
  /** 絵の内、比べられた割合が、これより小さければ「判じられない」(動く所が広すぎる)。 */
  minComparedRatio: number;
}

/**
 * 判じられない訳。
 * - no-picture          撮った時の絵が無い (BrowserHive が残さなかった)
 * - picture-unreadable  絵の項目は在るが、絵を取り出せない
 * - browser-mismatch    撮った Chromium と、再生する Chromium の版が違う (か、撮った版が読めない)
 * - settle-unknown      撮った時の待ち方の記録が無い (同じ待ち方で再生できない)
 * - page-date-unreadable 撮った時刻を読めない (再生で開く時点を決められない)
 * - replay-failed       再生できなかった (枠が出ない・読み込みが終わらない など)
 * - size-mismatch       2 枚の絵の大きさが違う
 * - too-little-compared 動く所を外すと、比べられる所が少なすぎる
 */
export type UndeterminedReason =
  | "no-picture"
  | "picture-unreadable"
  | "browser-mismatch"
  | "settle-unknown"
  | "page-date-unreadable"
  | "replay-failed"
  | "size-mismatch"
  | "too-little-compared";

/**
 * 違いありの訳。
 * - not-found  ビューアが「記録に無い」と出した (ページそのものを再生できない)
 * - pixels     比べた画素の内、違った割合が線を超えた
 */
export type DiffersReason = "not-found" | "pixels";

export type Verdict =
  | { verdict: "same" }
  | { verdict: "differs"; reason: DiffersReason }
  | { verdict: "undetermined"; reason: UndeterminedReason; detail?: string };

export const undetermined = (reason: UndeterminedReason, detail?: string): Verdict =>
  detail === undefined
    ? { verdict: "undetermined", reason }
    : { verdict: "undetermined", reason, detail };

/** 線が、判定に使える値か (どれも、有限の 0 以上の数。割合は 1 以下)。 */
export const checkThresholds = (thresholds: Thresholds): void => {
  const ratio = (value: number): boolean => Number.isFinite(value) && value >= 0 && value <= 1;
  if (!Number.isFinite(thresholds.tolerance) || thresholds.tolerance < 0) {
    throw new RangeError("色の差の許し (tolerance) が、0 以上の数でない");
  }
  if (!ratio(thresholds.maxDifferentRatio)) {
    throw new RangeError("違いの割合の線 (maxDifferentRatio) が、0〜1 の数でない");
  }
  if (!ratio(thresholds.minComparedRatio)) {
    throw new RangeError("比べられた割合の線 (minComparedRatio) が、0〜1 の数でない");
  }
};

/**
 * 再生できて、2 枚を比べられた後の判定。
 *
 * 順: 「記録に無い」の表示は、絵を見るまでもなく違いあり。次に、比べられた広さが足りなければ、
 * 違いが 0 でも判じられない (比べた所が同じでも、外した所が同じとは言えない)。その後に、違いの割合。
 */
export const judge = (
  thresholds: Thresholds,
  replay: { notFound: boolean },
  comparison: Pick<Comparison, "comparedRatio" | "differentRatio">,
): Verdict => {
  checkThresholds(thresholds);
  if (replay.notFound) return { verdict: "differs", reason: "not-found" };
  if (comparison.comparedRatio < thresholds.minComparedRatio) {
    return undetermined("too-little-compared");
  }
  if (comparison.differentRatio > thresholds.maxDifferentRatio) {
    return { verdict: "differs", reason: "pixels" };
  }
  return { verdict: "same" };
};
