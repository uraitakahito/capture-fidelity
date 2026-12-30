/**
 * 再生の読み込みの後の待ち。撮った時 (BrowserHive) と同じ順で待つ:
 * load → 最短 (`minMs`) → 通信と DOM が `quietMs` の間静か → 最長 (`maxMs`) で切り上げ。
 *
 * 待ちの長さは、撮った時の WACZ に在る値 (`settle.limits`) を使う。撮った時と違う所: CPU の
 * 静止 (long task) は見ない。再生は記録から答えるので通信が速く、CPU の合図まで揃えても、
 * 撮った時と同じ瞬間にはならない —— 揃えるのは「静まってから撮る」という順だけ。
 */

export interface SettleLimits {
  /** 合図が来ても待つ最短 (ms)。 */
  minMs: number;
  /** 合図が来なくても切り上げる最長 (ms)。 */
  maxMs: number;
  /** 静かと見るのに要る長さ (ms)。 */
  quietMs: number;
  /** この数までの要求は、動いていても静かと見る。 */
  networkConcurrency: number;
}

/** ある時点の観測。時刻は、load からの ms。 */
export interface SettleSample {
  /** load からの経過。 */
  elapsedMs: number;
  /** いま動いている要求の数。 */
  inflight: number;
  /** 通信が最後に動いた時 (要求の始まり・終わり)。load からの ms。load より前なら 0。 */
  lastNetworkMs: number;
  /** DOM が最後に変わった時。load からの ms。変わっていなければ 0。読めなければ undefined。 */
  lastDomMs: number | undefined;
}

/** まだ待つ・静まった・最長に当たった。 */
export type SettleState = "wait" | "quiet" | "deadline";

/** 観測 1 つから、待ちを終えるかを決める。 */
export const settleState = (limits: SettleLimits, sample: SettleSample): SettleState => {
  if (sample.elapsedMs >= limits.maxMs) return "deadline";
  if (sample.elapsedMs < limits.minMs) return "wait";
  const networkQuiet =
    sample.inflight <= limits.networkConcurrency &&
    sample.elapsedMs - sample.lastNetworkMs >= limits.quietMs;
  // DOM を読めない時 (ページが応えない・文書が替わった直後) は、静かとは見ない
  const domQuiet =
    sample.lastDomMs !== undefined && sample.elapsedMs - sample.lastDomMs >= limits.quietMs;
  return networkQuiet && domQuiet ? "quiet" : "wait";
};

export interface SettleResult {
  endedBy: "quiet" | "deadline";
  /** load から、待ちを終えるまで (ms)。 */
  waitedMs: number;
}

/** 観測を取る間隔 (ms)。 */
export const POLL_MS = 100;

/** 静まるか、最長に当たるまで、観測を取り続ける。 */
export const waitSettled = async (
  limits: SettleLimits,
  observe: () => Promise<SettleSample>,
  sleep: (ms: number) => Promise<void>,
): Promise<SettleResult> => {
  for (;;) {
    const sample = await observe();
    const state = settleState(limits, sample);
    if (state !== "wait") return { endedBy: state, waitedMs: sample.elapsedMs };
    await sleep(POLL_MS);
  }
};
