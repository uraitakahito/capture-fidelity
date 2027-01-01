/**
 * WACZ 1 本の、再生の確かめ。撮った時の絵を取り出し、再生して絵を撮り、比べて、判定を出す。
 *
 * 再生するのは、比べられると分かった時だけ: 撮った時の絵が無い・撮った Chromium のバージョンが違う・
 * 待ち方の記録が無い WACZ は、再生せずに「判じられない」にする (再生しても、比べる相手が無い)。
 *
 * 「違いあり」は、2 度とも違った時だけ出す。1 度目が違った時だけ、もう 1 度再生する。
 *
 * 待ちが延びた再生は、結果が何でも数えずに、し直す。写真がひとりでに切り替わるページは、待ちが延びると
 * 次の写真を撮ってしまい、崩れていなくても違って見える。再生は、合わせて `MAX_REPLAYS` 度まで。
 */
import { decodeImage, encodeLosslessWebp, ImageError } from "../compare/image.js";
import { type Comparison, comparePixels, type Pixels, SizeMismatch } from "../compare/pixels.js";
import {
  type MovingRegion,
  ReplayError,
  type Replayer,
  type ReplayResult,
} from "../replay/replayer.js";
import { isLate, type SettleResult } from "../replay/settle.js";
import { timestampOf } from "../wacz/cdxj.js";
import { AFTER_LOAD } from "../wacz/facts.js";
import { openWacz } from "../wacz/wacz.js";
import {
  checkThresholds,
  judge,
  JUDGE_VERSION,
  type Thresholds,
  undetermined,
  type Verdict,
} from "./judge.js";

/** 誤り (400 以上) で返った、再生の要求 1 つ。 */
export interface FailedRequest {
  status: number;
  /** 元の URL。 */
  url: string;
  /**
   * その URL を記録した時の HTTP の状態 (WACZ の索引から)。索引に、同じ URL が無ければ undefined。
   * URL は、どちらも URL の決まりで整えてから照らす (host の大小・符号にした字の違いを吸う)。
   * - undefined: 索引に同じ URL が無い (撮った時に無かった要求か、索引の側の字が違う ——
   *   BrowserHive が値を伏せた URL など)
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

/** 再生する回数の上限。数えなかった (待ちが延びた) 回も入る。 */
export const MAX_REPLAYS = 4;

/** 再生 1 度ぶんの、判定と数。 */
export interface Attempt {
  verdict: Verdict;
  /** 2 枚を比べられた時だけ在る。 */
  comparedRatio?: number;
  differentRatio?: number;
  /** 再生できた時だけ在る。 */
  settle?: SettleResult;
  /** 待ちが延びたか。延びた回は、答えを決める時に数えない。再生できた時だけ在る。 */
  late?: boolean;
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
  /**
   * 再生した順の、回ごとの結果 (1 つから `MAX_REPLAYS` まで)。再生しなかった時は無い。上の数と再生の
   * 事は、この内の 1 つの物。判定も同じだが、訳が replay-late の時だけは、回をまとめて見た物。
   */
  attempts?: Attempt[];
}

/** 撮った時の絵が、WACZ のどこに在るか。 */
export interface CapturedPictureLocation {
  /** 絵のレコードの id (`urn:uuid:…`)。 */
  recordId: string;
  /** 絵 (WebP) の長さ。 */
  bytes: number;
  /** 絵のレコード (gzip の member) の、WACZ の file の中の位置と長さ。位置で読めない WACZ では undefined。 */
  waczOffset: number | undefined;
  waczLength: number | undefined;
}

/** 報告と、報告に添える絵 (どれも WebP)。 */
export interface CheckResult {
  report: CheckReport;
  pictures: { captured?: Uint8Array; replayed?: Uint8Array; diff?: Uint8Array };
  /** 撮った時の絵を取り出せた時だけ在る。 */
  captured?: CapturedPictureLocation;
}

/** URL を、URL の決まりで整えた字にする。URL として読めなければ、そのまま。 */
const canonical = (url: string): string => {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
};

/**
 * 違いの大きさ。2 度とも違った時に、どちらを見せるかを決める。「記録に無い」の表示は、絵を比べていない
 * (ページそのものが出ていない) ので、いちばん大きい違いとして扱う。
 */
const differenceOf = (result: CheckResult): number =>
  result.report.numbers?.differentRatio ?? Number.POSITIVE_INFINITY;

const attemptOf = ({ report }: CheckResult, late: boolean): Attempt => ({
  verdict: report.verdict,
  ...(report.numbers !== undefined && {
    comparedRatio: report.numbers.comparedRatio,
    differentRatio: report.numbers.differentRatio,
  }),
  ...(report.replay !== undefined && { settle: report.replay.settle, late }),
});

/**
 * 答えが決まるまで再生し、回ごとの結果を添えて返す。
 *
 * - 待ちが延びた回は、数えない
 * - 数えた回が違わなければ (「同じ」か「判じられない」)、それが答え
 * - 数えた 2 度とも違えば、違いの小さい方 (並べば 1 度目) が答え
 * - `MAX_REPLAYS` 度で決まらなければ「判じられない」。絵と数は、数えた「違いあり」が在ればその回の物、
 *   無ければ最後の回の物
 */
const replayUntilDecided = async (
  attempt: () => Promise<CheckResult>,
  lateOf: (result: CheckResult) => boolean,
): Promise<CheckResult> => {
  const attempts: Attempt[] = [];
  const answer = (result: CheckResult, verdict = result.report.verdict): CheckResult => ({
    ...result,
    report: { ...result.report, verdict, attempts },
  });
  /** 数えた「違いあり」。 */
  let differed: CheckResult | undefined;
  for (;;) {
    const result = await attempt();
    const late = lateOf(result);
    attempts.push(attemptOf(result, late));
    if (!late) {
      if (result.report.verdict.verdict !== "differs") return answer(result);
      if (differed !== undefined) {
        return answer(differenceOf(differed) <= differenceOf(result) ? differed : result);
      }
      differed = result;
    }
    if (attempts.length >= MAX_REPLAYS) {
      const lates = attempts.filter((item) => item.late === true).length;
      return answer(
        differed ?? result,
        undetermined(
          "replay-late",
          `${String(attempts.length)} 度の内 ${String(lates)} 度の待ちが延びた`,
        ),
      );
    }
  }
};

export const checkWacz = async (
  bytes: Uint8Array,
  replayer: Pick<Replayer, "product" | "replay">,
  thresholds: Thresholds,
): Promise<CheckResult> => {
  // 使えない線では、再生する前に断る
  checkThresholds(thresholds);
  const wacz = openWacz(bytes);
  const { facts } = wacz;
  const base = {
    judgeVersion: JUDGE_VERSION,
    thresholds,
    page: facts.page,
    browser: { captured: facts.browser, replayed: replayer.product },
  };
  const picture = wacz.stagePicture(AFTER_LOAD);
  /** 撮った時の絵の在り処。絵を取り出せた時だけ在る。 */
  const located: CapturedPictureLocation | undefined =
    picture.kind === "picture"
      ? {
          recordId: picture.record,
          bytes: picture.webp.length,
          waczOffset: picture.location?.waczOffset,
          waczLength: picture.location?.waczLength,
        }
      : undefined;
  const stop = (verdict: Verdict, captured?: Uint8Array): CheckResult => ({
    report: { ...base, verdict },
    pictures: captured === undefined ? {} : { captured },
    ...(captured !== undefined && located !== undefined && { captured: located }),
  });

  if (picture.kind === "skipped") return stop(undetermined("no-picture", picture.reason));
  if (picture.kind === "none") return stop(undetermined("no-picture"));
  if (picture.kind === "problem") return stop(undetermined("picture-unreadable", picture.problem));
  if (facts.browser !== replayer.product) {
    return stop(undetermined("browser-mismatch"), picture.webp);
  }
  if (facts.settle === undefined) return stop(undetermined("settle-unknown"), picture.webp);
  const timestamp = timestampOf(facts.page.date);
  if (timestamp === undefined) return stop(undetermined("page-date-unreadable"), picture.webp);
  // BrowserHive は、倍率の数だけ読み込みを回し、絵も待ち方の記録も、最後の回の物を残す
  const devicePixelRatio = facts.devicePixelRatios.at(-1) ?? 1;

  // 絵として開けない物は、再生する前に断る
  let capturedPixels: Pixels;
  try {
    capturedPixels = await decodeImage(picture.webp);
  } catch (error) {
    if (!(error instanceof ImageError)) throw error;
    return stop(undetermined("picture-unreadable", "not-an-image"));
  }
  // 再生の絵は、倍率に依らず窓の大きさで撮る (BrowserHive の節目の絵がそう残るので、揃えてある)。
  // 撮った時の絵がその大きさでなければ、同じ窓で再生しても比べられない
  const { width, height } = facts.viewport;
  if (capturedPixels.width !== width || capturedPixels.height !== height) {
    return stop(
      undetermined(
        "size-mismatch",
        `撮った時の絵が ${String(capturedPixels.width)}×${String(capturedPixels.height)} で、` +
          `窓の ${String(width)}×${String(height)} と違う`,
      ),
      picture.webp,
    );
  }

  const recorded = new Map<string, number>();
  for (const line of wacz.index) {
    const status = Number(line.status);
    const url = canonical(line.url);
    // 同じ URL の記録がいくつも在れば、誤りでない物を採る
    if (Number.isInteger(status) && (recorded.get(url) ?? 1000) >= 400) {
      recorded.set(url, status);
    }
  }
  const limits = facts.settle;
  /** 再生して、比べて、判定を出す。1 度ぶん。 */
  const attempt = async (): Promise<CheckResult> => {
    let replayed: ReplayResult;
    try {
      replayed = await replayer.replay({
        wacz: bytes,
        pageUrl: facts.page.url,
        timestamp,
        viewport: facts.viewport,
        devicePixelRatio,
        limits,
      });
    } catch (error) {
      if (!(error instanceof ReplayError)) throw error;
      return stop(undetermined("replay-failed", error.problem), picture.webp);
    }

    const replay = {
      settle: replayed.settle,
      capturedEndedBy: limits.endedBy,
      moving: replayed.moving,
      notFound: replayed.notFound,
      requests: {
        total: replayed.requests.total,
        failed: replayed.requests.failed.map((item) => ({
          ...item,
          recordedStatus: recorded.get(canonical(item.url)),
        })),
      },
      outside: replayed.outside,
    };
    const pictures = { captured: picture.webp, replayed: replayed.webp };
    // 「記録に無い」の表示は、絵を見るまでもなく違いあり (下の、比べられない訳より先に見る)
    if (replayed.notFound) {
      return {
        report: { ...base, verdict: { verdict: "differs", reason: "not-found" }, replay },
        pictures,
        captured: located,
      };
    }
    // 撮った時の絵は、スクロールバーを隠して撮ってある。隠せなかった再生の絵とは、比べない
    if (!replayed.scrollbarsHidden) {
      return {
        report: {
          ...base,
          verdict: undetermined("replay-failed", "scrollbars-not-hidden"),
          replay,
        },
        pictures,
        captured: located,
      };
    }

    let replayedPixels: Pixels;
    try {
      replayedPixels = await decodeImage(replayed.webp);
    } catch (error) {
      if (!(error instanceof ImageError)) throw error;
      return {
        report: { ...base, verdict: undetermined("replay-failed", "not-an-image"), replay },
        pictures,
        captured: located,
      };
    }
    let comparison: Comparison;
    try {
      comparison = comparePixels(capturedPixels, replayedPixels, {
        tolerance: thresholds.tolerance,
        exclude: replayed.moving.map((region) => region.rect),
      });
    } catch (error) {
      if (!(error instanceof SizeMismatch)) throw error;
      return {
        report: { ...base, verdict: undetermined("size-mismatch", error.message), replay },
        pictures,
        captured: located,
      };
    }
    const { diff, ...numbers } = comparison;
    return {
      report: { ...base, verdict: judge(thresholds, replayed, comparison), replay, numbers },
      pictures: { ...pictures, diff: await encodeLosslessWebp(diff) },
      captured: located,
    };
  };

  return replayUntilDecided(
    attempt,
    ({ report }) => report.replay !== undefined && isLate(limits, report.replay.settle),
  );
};
