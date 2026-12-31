/**
 * ZIP の中の 1 つの項目が、ZIP の file のどこに在るかを読む (項目の中身は解かない)。
 *
 * 撮った時の絵の在り処を、WACZ の file の中の位置 (頭からの byte と長さ) で答えるために使う。位置で
 * 答えられるのは、項目が無圧縮 (stored) で入っている時だけ (BrowserHive の WACZ は、WARC を無圧縮で
 * 入れる)。
 *
 * 読むのは、終わりの目次 (central directory) と、項目の頭 (local file header) の長さの欄だけ。
 * 4 GiB を超える ZIP (ZIP64) は読まない (undefined を返す)。
 */

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
/** 終わりの目次の、決まった長さ (注釈を除く)。 */
const EOCD_SIZE = 22;
/** 注釈の長さの上限 (16 bit)。 */
const MAX_COMMENT = 0xffff;
/** ZIP64 に逃がした欄の印。 */
const ZIP64_MARK = 0xffffffff;

export interface ZipEntryLocation {
  /** 項目の中身が始まる位置 (ZIP の file の頭から)。 */
  start: number;
  /** 項目の中身の長さ (入っている形のまま)。 */
  length: number;
  /** 入れ方。0 は無圧縮 (stored)、8 は deflate。 */
  method: number;
}

/** 名指しの項目の在り処。項目が無い・ZIP として読めない・ZIP64 なら undefined。 */
export const locateZipEntry = (zip: Uint8Array, name: string): ZipEntryLocation | undefined => {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // 終わりの目次を、後ろから探す
  let eocd = -1;
  const lowest = Math.max(0, zip.length - EOCD_SIZE - MAX_COMMENT);
  for (let at = zip.length - EOCD_SIZE; at >= lowest; at -= 1) {
    if (view.getUint32(at, true) === EOCD_SIGNATURE) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) return undefined;
  const count = view.getUint16(eocd + 10, true);
  const directorySize = view.getUint32(eocd + 12, true);
  const directoryStart = view.getUint32(eocd + 16, true);
  if (count === 0xffff || directorySize === ZIP64_MARK || directoryStart === ZIP64_MARK) {
    return undefined;
  }
  if (directoryStart + directorySize > eocd) return undefined;

  const wanted = Buffer.from(name, "utf8");
  let at = directoryStart;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > eocd || view.getUint32(at, true) !== CENTRAL_SIGNATURE) return undefined;
    const method = view.getUint16(at + 10, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localHeader = view.getUint32(at + 42, true);
    const entryName = zip.subarray(at + 46, at + 46 + nameLength);
    if (Buffer.compare(entryName, wanted) === 0) {
      if (compressedSize === ZIP64_MARK || localHeader === ZIP64_MARK) return undefined;
      // 項目の頭の、名と追加の欄の長さは、目次の物と違いうる。頭の側を読む
      if (localHeader + 30 > zip.length) return undefined;
      if (view.getUint32(localHeader, true) !== LOCAL_SIGNATURE) return undefined;
      const start =
        localHeader +
        30 +
        view.getUint16(localHeader + 26, true) +
        view.getUint16(localHeader + 28, true);
      if (start + compressedSize > zip.length) return undefined;
      return { start, length: compressedSize, method };
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return undefined;
};
