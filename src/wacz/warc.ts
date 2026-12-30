/**
 * WARC のレコード 1 つを読む。
 *
 * BrowserHive の WARC は、レコード 1 つを gzip の member 1 つにして並べる。索引 (CDXJ) の `offset`・`length` は
 * その member 1 つを指すので、切り出した member を解いて、見出しと本体に分ける。
 */
import { gunzipSync } from "node:zlib";

/** レコードとして読めない。字は、そのまま人に出す。 */
export class WarcError extends Error {
  override name = "WarcError";
}

export interface WarcRecord {
  /** 見出し。名は小文字にしてある (`warc-type`・`content-length`)。 */
  headers: ReadonlyMap<string, string>;
  /** レコードの本体 (`Content-Length` の長さ)。 */
  body: Uint8Array;
}

const CRLF_CRLF = Buffer.from("\r\n\r\n");

/** 解いた後の長さの、既定の上限。絵 1 枚と見出しには、十分に大きい。 */
export const RECORD_MAX_BYTES = 64 * 1024 * 1024;

/** gzip の member 1 つを解く。解いた物が maxBytes を超えるなら、解かずに断る (小さな member が大きく膨らむ形を止める)。 */
export const gunzipMember = (member: Uint8Array, maxBytes = RECORD_MAX_BYTES): Uint8Array => {
  try {
    return gunzipSync(member, { maxOutputLength: maxBytes });
  } catch {
    throw new WarcError("gzip として解けない (か、解いた物が上限を超える)");
  }
};

/** 解いたレコード 1 つを、見出しと本体に分ける。 */
export const parseWarcRecord = (bytes: Uint8Array): WarcRecord => {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headEnd = buffer.indexOf(CRLF_CRLF);
  if (headEnd < 0) throw new WarcError("見出しの終わりが無い");
  const [version, ...lines] = buffer.subarray(0, headEnd).toString("utf8").split("\r\n");
  if (version?.startsWith("WARC/") !== true) throw new WarcError("WARC のレコードでない");

  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) throw new WarcError("見出しの行の形が違う");
    headers.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
  }

  const declared = headers.get("content-length");
  if (declared === undefined || !/^\d+$/.test(declared)) {
    throw new WarcError("Content-Length が無い");
  }
  const start = headEnd + CRLF_CRLF.length;
  const end = start + Number(declared);
  if (end > buffer.length) throw new WarcError("本体が Content-Length より短い");
  return { headers, body: new Uint8Array(buffer.subarray(start, end)) };
};
