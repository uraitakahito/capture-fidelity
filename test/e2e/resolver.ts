/**
 * 対照の Chromium (stack.ts の open) に渡す、決まった答えだけを返す小さな resolver。
 *
 * 対照は「守りを外すと、名前を引く」事を見るので、resolver が要る。network が配る resolver は名前を外へ
 * 回すので、ページの出す名前も、Chromium が自分で引く名前 (更新の確かめなど) も、host の外へ問い合わせが出る。
 * ここは、どこへも回さない: 試験の 2 つの名前だけに答え、ほかは全て「無い」(NXDOMAIN)。
 *
 * 使い捨ての container の中で、node がこの file をそのまま動かす (型を消すだけで動く書き方にする。import は
 * node の物だけ)。
 */
import { createSocket } from "node:dgram";

/**
 * 答える名前と番地。番地は説明用の範囲 (RFC 5737 の 192.0.2.0/24) で、どこにも繋がらない。
 * 「名前は引けたが、届かない」と「名前が引けなかった」を、試験が見分けられる。
 */
export const ANSWERS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  "example.com": [192, 0, 2, 1],
  "fidelity-egress.example.test": [192, 0, 2, 2],
};

const HEADER = 12;
const TYPE_A = 1;
const CLASS_IN = 1;
const NXDOMAIN = 3;

/** DNS の問い 1 つ (UDP の中身) への答え。読めない物には答えない (undefined)。 */
export const answerTo = (query: Uint8Array): Uint8Array | undefined => {
  const message = Buffer.from(query);
  // 頭が無い・答えである・問いが 1 つでない物は読まない
  if (message.length < HEADER || (message.readUInt8(2) & 0x80) !== 0) return undefined;
  if (message.readUInt16BE(4) !== 1) return undefined;

  const labels: string[] = [];
  let at = HEADER;
  for (;;) {
    const length = message[at];
    // 63 より長い label は無い (それより上は、前の名前を指す印。問いの名前には出ない)
    if (length === undefined || length > 63) return undefined;
    at += 1;
    if (length === 0) break;
    labels.push(message.toString("latin1", at, at + length));
    at += length;
  }
  if (message.length < at + 4) return undefined;
  const type = message.readUInt16BE(at);
  const klass = message.readUInt16BE(at + 2);
  const question = message.subarray(HEADER, at + 4);

  const name = labels.join(".").toLowerCase();
  const address = Object.hasOwn(ANSWERS, name) ? ANSWERS[name] : undefined;
  // 在る名前でも、番地 (A) のほか (AAAA・HTTPS など) は「その種類は無い」(NOERROR で答え 0)
  const record =
    address !== undefined && type === TYPE_A && klass === CLASS_IN
      ? Buffer.from([0xc0, HEADER, 0, TYPE_A, 0, CLASS_IN, 0, 0, 0, 0, 0, 4, ...address])
      : Buffer.alloc(0);

  const header = Buffer.alloc(HEADER);
  message.copy(header, 0, 0, 2);
  // 答え・この名前の持ち主。RD は問いのまま返す。RA は立てる (無いと、使えない resolver と見る物が在る)
  header.writeUInt8(0x84 | (message.readUInt8(2) & 0x01), 2);
  header.writeUInt8(0x80 | (address === undefined ? NXDOMAIN : 0), 3);
  header.writeUInt16BE(1, 4);
  header.writeUInt16BE(record.length > 0 ? 1 : 0, 6);
  return Buffer.concat([header, question, record]);
};

if (import.meta.main) {
  const socket = createSocket("udp4");
  socket.on("message", (query, from) => {
    const answer = answerTo(query);
    if (answer !== undefined) socket.send(answer, from.port, from.address);
  });
  socket.bind(53, "0.0.0.0");
}
