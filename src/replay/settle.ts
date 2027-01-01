/**
 * 再生の読み込みの後の待ち。撮った時 (BrowserHive の waitForQuiet) と同じ形で待つ。
 *
 * - 時計は、文書が読める所まで来た時 (domcontentloaded) から数える。load も、最長も、この時計の中。
 * - load を待ち、最短 (`minMs`) まで待つ。**静かな間は、その後から数える**: 最短より前に通信も DOM も
 *   止まっていても、静まったと見るのは、早くて最短 + `quietMs`。
 * - 通信と DOM が `quietMs` の間静かなら「静まった」。最長 (`maxMs`) に当たれば、動いていても終える。
 *   load が最長までに来なければ、静まったとは言わない。
 * - どちらで終えても、その後に尾 (`TAIL_MS`) を置く。
 *
 * 長さは、撮った時の WACZ に在る値 (`settle.limits`) を使う。尾は WACZ に載らないので、BrowserHive の
 * 既定の値を定数で持つ。
 *
 * 撮った時と違う所: CPU の静止 (long task が `quietMs` の間無い事) は見ない。再生は記録から答えるので
 * 通信が速く、撮った時と同じ瞬間にはならない —— 揃えるのは、待ちの順と、静かな間の数え方。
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

/** ある時点の観測。時刻は、時計の始まり (domcontentloaded) からの ms。 */
export interface SettleSample {
  elapsedMs: number;
  /** load が済んだ時。まだなら undefined。 */
  loadedAtMs: number | undefined;
  /** いま動いている要求の数。 */
  inflight: number;
  /** 通信が最後に動いた時 (要求の始まり・終わり)。動いていなければ 0。 */
  lastNetworkMs: number;
  /** DOM が最後に変わった時。変わっていなければ 0。読めなければ undefined。 */
  lastDomMs: number | undefined;
}

/** まだ待つ・静まった・最長に当たった。 */
export type SettleState = "wait" | "quiet" | "deadline";

/** 観測 1 つから、待ちを終えるかを決める。 */
export const settleState = (limits: SettleLimits, sample: SettleSample): SettleState => {
  if (sample.elapsedMs >= limits.maxMs) return "deadline";
  if (sample.loadedAtMs === undefined) return "wait";
  // 静かな間を数え始める時: load と最短の、遅い方
  const windowStart = Math.max(limits.minMs, sample.loadedAtMs);
  const quietSince = (last: number): boolean =>
    sample.elapsedMs - Math.max(windowStart, last) >= limits.quietMs;
  const networkQuiet =
    sample.inflight <= limits.networkConcurrency && quietSince(sample.lastNetworkMs);
  // DOM を読めない時 (ページが応えない・文書が替わった直後) は、静かとは見ない
  const domQuiet = sample.lastDomMs !== undefined && quietSince(sample.lastDomMs);
  return networkQuiet && domQuiet ? "quiet" : "wait";
};

export interface SettleResult {
  endedBy: "quiet" | "deadline";
  /** 時計の始まりから、待ちを終えるまで (ms)。尾を含む。 */
  waitedMs: number;
}

/** 観測を取る間隔 (ms)。 */
export const POLL_MS = 100;

/** 合図の後に置く尾 (ms)。BrowserHive の既定 (`tailMs`)。 */
export const TAIL_MS = 100;

/**
 * 最長に当たってから、待ちを終えるまでの遅れの許し (ms)。観測は `POLL_MS` ごとに取るので、ふつうは
 * 0.1〜0.2 秒の内に終わる。これを越えるのは、観測 1 つに時間がかかった時 (ページか機械が忙しい)。
 */
export const LATE_MS = 300;

/**
 * 待ちが延びたか。延びた再生は、撮った時より後の画面を撮っているので、ひとりでに変わるページでは、
 * 崩れていなくても違って見える。静まって終えた待ちは、最長より短いので、延びた事にならない。
 */
export const isLate = (limits: SettleLimits, { waitedMs }: SettleResult): boolean =>
  waitedMs > limits.maxMs + TAIL_MS + LATE_MS;

/** 静まるか、最長に当たるまで、観測を取り続ける。終えたら、尾を置く。 */
export const waitSettled = async (
  limits: SettleLimits,
  observe: () => Promise<SettleSample>,
  sleep: (ms: number) => Promise<void>,
): Promise<SettleResult> => {
  for (;;) {
    const sample = await observe();
    const state = settleState(limits, sample);
    if (state !== "wait") {
      await sleep(TAIL_MS);
      return { endedBy: state, waitedMs: sample.elapsedMs + TAIL_MS };
    }
    await sleep(POLL_MS);
  }
};
