/**
 * 頼まれた URL (署名つきの URL) から、WACZ を取る。
 *
 * 頼む側が渡す URL を、そのまま取りに行くと、内の宛先を読ませる道になる。そこで:
 * - 取ってよい宛先は、設定の origin 1 つだけ (scheme・host・port の完全な一致)。
 * - 転送には従わない (転送の先は、設定の宛先でないかもしれない)。
 * - 大きさの上限を、見出しの長さと、読みながらの数えの両方で見る。
 * - 誤りの文に、URL を載せない (URL は署名を含む。log にも、答えにも出さない)。
 */

/**
 * 取れなかった訳。
 * - url-not-allowed   URL として読めない・http(s) でない・設定の宛先でない・名乗りを含む
 * - wacz-redirected   宛先が転送を返した
 * - wacz-forbidden    宛先が 403 を返した (署名の期限が切れた・署名が合わない)
 * - wacz-not-found    宛先が 404 を返した
 * - wacz-unreachable  宛先に届かない・ほかの状態で返った・読んでいる途中で切れた
 * - wacz-timeout      時間切れ
 * - wacz-too-large    大きさの上限を超えた
 * - aborted           頼む側がやめた
 */
export type FetchProblem =
  | "url-not-allowed"
  | "wacz-redirected"
  | "wacz-forbidden"
  | "wacz-not-found"
  | "wacz-unreachable"
  | "wacz-timeout"
  | "wacz-too-large"
  | "aborted";

export class FetchError extends Error {
  override name = "FetchError";
  constructor(readonly problem: FetchProblem) {
    super(`WACZ を取れない (${problem})`);
  }
}

export interface FetchOptions {
  /** 取ってよい宛先 (`http://host:port`)。 */
  allowedOrigin: string;
  /** 大きさの上限 (byte)。 */
  maxBytes: number;
  /** 取り終えるまでの時間切れ (ms)。 */
  timeoutMs: number;
  /** 頼む側がやめた合図。 */
  signal?: AbortSignal;
}

/** URL が、取ってよい宛先か。 */
export const isAllowedUrl = (text: string, allowedOrigin: string): boolean => {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username !== "" || url.password !== "") return false;
  return url.origin === allowedOrigin;
};

export const fetchWacz = async (text: string, options: FetchOptions): Promise<Uint8Array> => {
  if (!isAllowedUrl(text, options.allowedOrigin)) throw new FetchError("url-not-allowed");
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal =
    options.signal === undefined ? timeout : AbortSignal.any([timeout, options.signal]);
  /** 途中で止まった訳を、合図から決める。 */
  const stopped = (): FetchProblem | undefined =>
    options.signal?.aborted === true ? "aborted" : timeout.aborted ? "wacz-timeout" : undefined;
  let response: Response;
  try {
    response = await fetch(text, { redirect: "manual", signal });
  } catch {
    throw new FetchError(stopped() ?? "wacz-unreachable");
  }
  try {
    if (response.status >= 300 && response.status < 400) throw new FetchError("wacz-redirected");
    if (response.status === 403) throw new FetchError("wacz-forbidden");
    if (response.status === 404) throw new FetchError("wacz-not-found");
    if (response.status !== 200 || response.body === null) {
      throw new FetchError("wacz-unreachable");
    }
    const declared = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(declared) && declared > options.maxBytes) {
      throw new FetchError("wacz-too-large");
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
        total += chunk.length;
        if (total > options.maxBytes) throw new FetchError("wacz-too-large");
        chunks.push(chunk);
      }
    } catch (error) {
      if (error instanceof FetchError) throw error;
      throw new FetchError(stopped() ?? "wacz-unreachable");
    }
    return Buffer.concat(chunks, total);
  } finally {
    // 読み残した本文を捨てる (繋ぎを残さない)
    await response.body?.cancel().catch(() => undefined);
  }
};
