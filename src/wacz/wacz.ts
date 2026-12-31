/**
 * WACZ 1 本を開いて、撮った時の事・索引・レコード・撮った時の絵を読む。
 *
 * WACZ は ZIP。開く時に読むのは `datapackage.json`・`indexes/index.cdxj`・`archive/` の下の WARC だけ。
 * 絵は、`datapackage.json` の項目 → 索引の行 → WARC のレコード、の順に辿り、辿った先が名指しの絵かを
 * 確かめてから返す (Record-ID・名・形式・長さ)。合わなければ、絵を返さずに訳を返す ——
 * 違う絵と比べるより、比べられないと言うほうがよい。
 */
import { unzipSync } from "fflate";
import { type CdxjEntry, CdxjError, parseCdxj, timestampOf } from "./cdxj.js";
import { type CaptureFacts, readCaptureFacts, WaczError } from "./facts.js";
import { gunzipMember, parseWarcRecord, WarcError, type WarcRecord } from "./warc.js";
import { locateZipEntry } from "./zip-entry.js";

const DATAPACKAGE_PATH = "datapackage.json";
const INDEX_PATH = "indexes/index.cdxj";
const ARCHIVE_DIR = "archive/";

/** 絵のレコードを解く時の上限は、項目が言う絵の長さに、見出しのぶんを足した値。 */
const PICTURE_HEAD_ROOM = 64 * 1024;

/**
 * 絵を辿れなかった訳 (capture-ledger が絵の在り処を記録する時の訳と、同じ名)。
 *
 *   entry-invalid    datapackage.json の項目の形が半端 (欄が足りない・時刻が UTC の ISO の形でない)
 *   no-index-line    索引に、その名と時刻の行が無い (長さ 0 の行は、無い物として扱う)
 *   warc-missing     索引が言う WARC の file が WACZ に無い
 *   out-of-bounds    索引の位置が WARC の file の外
 *   record-mismatch  位置のレコードが、名指しの絵でない (解けない・Record-ID・名・形式・長さが違う)
 */
export type PictureProblem =
  "entry-invalid" | "no-index-line" | "warc-missing" | "out-of-bounds" | "record-mismatch";

/**
 * ある時点の、撮った時の絵。
 * - picture: 絵 (WebP)
 * - skipped: BrowserHive が残さなかった (訳つき)
 * - none: その時点の項目が、datapackage.json に無い
 * - problem: 項目は在るのに、絵を辿れなかった
 */
export type StagePicture =
  | {
      kind: "picture";
      webp: Uint8Array;
      date: string;
      /** その絵のレコードの id (`urn:uuid:…`)。 */
      record: string;
      /**
       * 絵のレコード (gzip の member) が、WACZ の file のどこに在るか。WARC が ZIP の中で圧縮されて
       * いる時・ZIP の目次を読めない時は undefined (位置では読めない)。
       */
      location: { waczOffset: number; waczLength: number } | undefined;
    }
  | { kind: "skipped"; reason: string }
  | { kind: "none" }
  | { kind: "problem"; problem: PictureProblem };

export interface Wacz {
  facts: CaptureFacts;
  index: readonly CdxjEntry[];
  /** 索引の行が指すレコードを読む。辿れなければ RecordUnreachable を投げる。maxBytes は、解いた後の長さの上限。 */
  readRecord: (entry: CdxjEntry, maxBytes?: number) => WarcRecord;
  stagePicture: (stage: string) => StagePicture;
}

/** 索引の行が指すレコードを読めなかった。 */
export class RecordUnreachable extends Error {
  override name = "RecordUnreachable";
  constructor(readonly problem: "warc-missing" | "out-of-bounds" | "record-mismatch") {
    super(`レコードを読めない (${problem})`);
  }
}

/** WebP の入れ物の頭 (`RIFF` … `WEBP`) か。中の画素までは見ない。 */
export const isWebp = (bytes: Uint8Array): boolean =>
  bytes.length >= 12 &&
  Buffer.from(bytes.subarray(0, 4)).toString("latin1") === "RIFF" &&
  Buffer.from(bytes.subarray(8, 12)).toString("latin1") === "WEBP";

const decode = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

export const openWacz = (bytes: Uint8Array): Wacz => {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (file) =>
        file.name === DATAPACKAGE_PATH ||
        file.name === INDEX_PATH ||
        file.name.startsWith(ARCHIVE_DIR),
    });
  } catch (error) {
    throw new WaczError("ZIP として開けない", { cause: error });
  }

  const datapackage = files[DATAPACKAGE_PATH];
  if (datapackage === undefined) throw new WaczError("WACZ に datapackage.json が無い");
  const facts = readCaptureFacts(decode(datapackage));

  const indexFile = files[INDEX_PATH];
  if (indexFile === undefined) throw new WaczError(`WACZ に ${INDEX_PATH} が無い`);
  let index: CdxjEntry[];
  try {
    index = parseCdxj(decode(indexFile));
  } catch (error) {
    if (error instanceof CdxjError) throw new WaczError(error.message);
    throw error;
  }

  const readRecord = (entry: CdxjEntry, maxBytes?: number): WarcRecord => {
    const warc = files[`${ARCHIVE_DIR}${entry.filename}`];
    if (warc === undefined) throw new RecordUnreachable("warc-missing");
    if (entry.length === 0 || entry.offset + entry.length > warc.length) {
      throw new RecordUnreachable("out-of-bounds");
    }
    try {
      return parseWarcRecord(
        gunzipMember(warc.subarray(entry.offset, entry.offset + entry.length), maxBytes),
      );
    } catch (error) {
      if (error instanceof WarcError) throw new RecordUnreachable("record-mismatch");
      throw error;
    }
  };

  const stagePicture = (stage: string): StagePicture => {
    const entry = facts.screenshots.find((item) => item.stage === stage);
    if (entry === undefined) return { kind: "none" };
    if (entry.kind === "skipped") return { kind: "skipped", reason: entry.reason };
    if (entry.kind === "invalid") return { kind: "problem", problem: "entry-invalid" };

    const timestamp = timestampOf(entry.date);
    if (timestamp === undefined) return { kind: "problem", problem: "entry-invalid" };
    // 同じ名と秒の行が 2 本在っても、名指しの絵と確かめられた行を採る (capture-ledger の辿り方と同じ)
    const lines = index.filter(
      (item) => item.url === entry.url && item.timestamp === timestamp && item.length > 0,
    );
    let problem: PictureProblem = "no-index-line";
    for (const line of lines) {
      let record: WarcRecord;
      try {
        record = readRecord(line, entry.bytes + PICTURE_HEAD_ROOM);
      } catch (error) {
        if (!(error instanceof RecordUnreachable)) throw error;
        problem = error.problem;
        continue;
      }
      const named =
        record.headers.get("warc-type") === "resource" &&
        record.headers.get("warc-record-id") === `<${entry.record}>` &&
        record.headers.get("warc-target-uri") === entry.url &&
        record.headers.get("content-type") === "image/webp" &&
        record.body.length === entry.bytes &&
        isWebp(record.body);
      if (named) {
        const warc = locateZipEntry(bytes, `${ARCHIVE_DIR}${line.filename}`);
        return {
          kind: "picture",
          webp: record.body,
          date: entry.date,
          record: entry.record,
          location:
            warc?.method === 0
              ? { waczOffset: warc.start + line.offset, waczLength: line.length }
              : undefined,
        };
      }
      problem = "record-mismatch";
    }
    return { kind: "problem", problem };
  };

  return { facts, index, readRecord, stagePicture };
};
