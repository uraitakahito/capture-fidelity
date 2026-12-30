/**
 * WACZ から、名指した URL の記録を抜いた WACZ を作る (「記録が欠けた取り込み」の見本)。
 *
 * 抜くのは、WARC のレコード (応答と、その要求) と、索引の行。残りのレコードの位置は詰まるので、
 * 索引の位置を書き直し、datapackage.json の file の長さと hash、datapackage-digest.json も合わせる。
 * 出来た物は、中の字が食い違わない WACZ (索引は、在るレコードだけを、正しい位置で指す)。
 */
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import { strFromU8, strToU8, unzipSync, type Zippable, zipSync } from "fflate";

const INDEX = "indexes/index.cdxj";
const DATAPACKAGE = "datapackage.json";
const DIGEST = "datapackage-digest.json";

const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

interface Member {
  offset: number;
  length: number;
  targetUri: string | undefined;
}

/** WARC の gzip の member を、頭から 1 つずつ辿る。 */
const membersOf = (warc: Buffer): Member[] => {
  const members: Member[] = [];
  let offset = 0;
  while (offset < warc.length) {
    // BrowserHive の member は、飾りの無い 10 byte の頭を持つ
    if (warc[offset] !== 0x1f || warc[offset + 1] !== 0x8b || warc[offset + 3] !== 0) {
      throw new Error(`gzip の member の頭でない: ${String(offset)}`);
    }
    // info を付けると、解いた物と一緒に、読み進めた長さが返る (@types/node には、この形の型が無い)
    const { buffer, engine } = inflateRawSync(warc.subarray(offset + 10), {
      info: true,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
    const length = 10 + engine.bytesWritten + 8;
    const head = buffer.subarray(0, buffer.indexOf("\r\n\r\n")).toString("latin1");
    members.push({ offset, length, targetUri: /^WARC-Target-URI: (\S+)/m.exec(head)?.[1] });
    offset += length;
  }
  return members;
};

export const dropRecords = (wacz: Uint8Array, urls: readonly string[]): Uint8Array => {
  const files = unzipSync(wacz);
  const warcPath = Object.keys(files).find(
    (name) => name.startsWith("archive/") && name.endsWith(".warc.gz"),
  );
  const index = files[INDEX];
  const datapackage = files[DATAPACKAGE];
  if (warcPath === undefined || index === undefined || datapackage === undefined) {
    throw new Error("WARC・索引・datapackage.json のどれかが無い");
  }
  const warc = Buffer.from(files[warcPath] ?? new Uint8Array());

  // 残す member を詰め、古い位置 → 新しい位置を控える
  const moved = new Map<number, number>();
  const kept: Buffer[] = [];
  let next = 0;
  let dropped = 0;
  for (const member of membersOf(warc)) {
    if (member.targetUri !== undefined && urls.includes(member.targetUri)) {
      dropped += 1;
      continue;
    }
    moved.set(member.offset, next);
    kept.push(warc.subarray(member.offset, member.offset + member.length));
    next += member.length;
  }
  if (dropped === 0) throw new Error(`抜く記録が無い: ${urls.join(", ")}`);
  const newWarc = Buffer.concat(kept);

  const lines: string[] = [];
  for (const line of strFromU8(index).split("\n")) {
    if (line === "") continue;
    const at = line.indexOf(" {");
    const fields = JSON.parse(line.slice(at + 1)) as Record<string, string>;
    if (urls.includes(fields["url"] ?? "")) continue;
    const offset = moved.get(Number(fields["offset"]));
    if (offset === undefined) throw new Error(`索引の行が、member の頭を指していない: ${line}`);
    lines.push(`${line.slice(0, at)} ${JSON.stringify({ ...fields, offset: String(offset) })}`);
  }
  const newIndex = strToU8(`${lines.join("\n")}\n`);

  const data = JSON.parse(strFromU8(datapackage)) as {
    resources: { path: string; hash: string; bytes: number }[];
  };
  for (const resource of data.resources) {
    const bytes =
      resource.path === warcPath ? newWarc : resource.path === INDEX ? newIndex : undefined;
    if (bytes === undefined) continue;
    resource.hash = sha256(bytes);
    resource.bytes = bytes.length;
  }
  const newDatapackage = strToU8(JSON.stringify(data, null, 2));

  const zipped: Zippable = {};
  for (const [name, bytes] of Object.entries(files)) zipped[name] = bytes;
  // WARC は、もう gzip なので、縮めずに入れる (WACZ の決まり。範囲で読めるように)
  zipped[warcPath] = [newWarc, { level: 0 }];
  zipped[INDEX] = newIndex;
  zipped[DATAPACKAGE] = newDatapackage;
  zipped[DIGEST] = strToU8(
    JSON.stringify({ path: DATAPACKAGE, hash: sha256(newDatapackage) }, null, 2),
  );
  return zipSync(zipped);
};
