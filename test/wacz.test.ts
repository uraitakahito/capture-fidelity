import { gunzipSync } from "node:zlib";
import { unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { WaczError } from "../src/wacz/facts.js";
import { isWebp, openWacz, RecordUnreachable } from "../src/wacz/wacz.js";
import {
  capture,
  captureWithout,
  datapackage,
  fakeWebp,
  makeWacz,
  PAGE_URL,
  pageRecord,
  SHOT_DATE,
  SHOT_RECORD,
  SHOT_URL,
  shotRecord,
} from "./helpers/wacz.js";

const afterLoad = (wacz: Uint8Array) => openWacz(wacz).stagePicture("after-load");

describe("openWacz", () => {
  it("撮った時の事と、索引の行を読む", () => {
    const wacz = openWacz(makeWacz());

    expect(wacz.facts.page.url).toBe(PAGE_URL);
    expect(wacz.facts.viewport).toEqual({ width: 1280, height: 800 });
    expect(wacz.index.map((entry) => entry.url)).toEqual([PAGE_URL, SHOT_URL]);
  });

  it("索引の行が指すレコードを読む", () => {
    const wacz = openWacz(makeWacz());
    const page = wacz.index.find((entry) => entry.url === PAGE_URL)!;

    const record = wacz.readRecord(page);

    expect(record.headers.get("warc-type")).toBe("response");
    expect(Buffer.from(record.body).toString("utf8")).toContain("<p>ok</p>");
  });

  it("ZIP でない物は断る", () => {
    expect(() => openWacz(new Uint8Array(Buffer.from("WACZ ではない")))).toThrow(WaczError);
    expect(() => openWacz(new Uint8Array(Buffer.from("WACZ ではない")))).toThrow(/ZIP として/);
  });

  it("datapackage.json の無い ZIP は断る", () => {
    expect(() => openWacz(makeWacz({ datapackage: undefined }))).toThrow(
      /datapackage\.json が無い/,
    );
  });

  it("索引の無い ZIP は断る", () => {
    expect(() => openWacz(makeWacz({ index: undefined }))).toThrow(/index\.cdxj が無い/);
  });

  it("索引の行の形が違えば、何行目かを言って断る", () => {
    const index = `${PAGE_URL} 20261226183533 {"url":"${PAGE_URL}"}\n`;

    expect(() => openWacz(makeWacz({ index }))).toThrow(/索引の 1 行目に/);
  });

  it("BrowserHive の欄の無い WACZ は断る", () => {
    expect(() => openWacz(makeWacz({ datapackage: datapackage(null) }))).toThrow(
      /BrowserHive の WACZ でない/,
    );
  });
});

describe("stagePicture", () => {
  it("読み込みの後の絵を、名指しのレコードから返す", () => {
    const webp = fakeWebp();

    const picture = afterLoad(makeWacz({ records: [pageRecord(), shotRecord(webp)] }));

    expect(picture).toMatchObject({ kind: "picture", webp, date: SHOT_DATE, record: SHOT_RECORD });
  });

  it("絵のレコードが、WACZ の file のどこに在るかを返す (その位置を切って解けば、絵のレコード)", () => {
    const webp = fakeWebp();
    const wacz = makeWacz({ records: [pageRecord(), shotRecord(webp)] });

    const picture = afterLoad(wacz);

    if (picture.kind !== "picture" || picture.location === undefined) {
      throw new Error("位置が返らなかった");
    }
    const { waczOffset, waczLength } = picture.location;
    const record = gunzipSync(wacz.subarray(waczOffset, waczOffset + waczLength));
    expect(record.toString("latin1")).toContain(`WARC-Record-ID: <${SHOT_RECORD}>`);
    // レコードの終わり (空の 2 行) の前が、絵そのもの
    expect(
      Buffer.compare(record.subarray(record.length - 4 - webp.length, record.length - 4), webp),
    ).toBe(0);
  });

  it("WARC が ZIP の中で圧縮されていれば、絵は返すが、位置は返さない", () => {
    const stored = makeWacz({ records: [pageRecord(), shotRecord()] });
    // 同じ中身を、WARC も圧縮して入れ直す
    const compressed = zipSync(unzipSync(stored), { level: 6 });

    const picture = afterLoad(compressed);

    expect(picture).toMatchObject({ kind: "picture", record: SHOT_RECORD, location: undefined });
  });

  it("BrowserHive が残さなかった時点は、訳を返す", () => {
    const data = datapackage(
      capture({ screenshots: [{ stage: "after-load", skipped: "secret" }] }),
    );

    expect(afterLoad(makeWacz({ records: [pageRecord()], datapackage: data }))).toEqual({
      kind: "skipped",
      reason: "secret",
    });
  });

  it("その時点の項目が無ければ none", () => {
    const wacz = makeWacz();

    expect(openWacz(wacz).stagePicture("after-capture-scripts")).toEqual({ kind: "none" });
  });

  it("絵の欄ごと無ければ none (絵を撮らないバージョンの WACZ)", () => {
    const rest = captureWithout("screenshots");

    expect(afterLoad(makeWacz({ datapackage: datapackage(rest) }))).toEqual({ kind: "none" });
  });

  it("項目の形が半端なら entry-invalid", () => {
    const data = datapackage(
      capture({ screenshots: [{ stage: "after-load", url: SHOT_URL, date: SHOT_DATE }] }),
    );

    expect(afterLoad(makeWacz({ datapackage: data }))).toEqual({
      kind: "problem",
      problem: "entry-invalid",
    });
  });

  it("索引に、その名と時刻の行が無ければ no-index-line", () => {
    // 絵のレコードを入れず、索引にも行が無い (datapackage.json だけが、在ると言う)
    expect(afterLoad(makeWacz({ records: [pageRecord()] }))).toEqual({
      kind: "problem",
      problem: "no-index-line",
    });
  });

  it("索引の時刻が項目の時刻と違えば no-index-line", () => {
    const moved = { ...shotRecord(), date: "2026-12-26T18:35:37.000Z" };

    expect(afterLoad(makeWacz({ records: [pageRecord(), moved] }))).toEqual({
      kind: "problem",
      problem: "no-index-line",
    });
  });

  it("索引が言う WARC が WACZ に無ければ warc-missing", () => {
    expect(afterLoad(makeWacz({ omitWarc: true }))).toEqual({
      kind: "problem",
      problem: "warc-missing",
    });
  });

  it("索引の位置が WARC の外なら out-of-bounds", () => {
    const wacz = makeWacz({
      alterLine: (fields, record) =>
        record.targetUri === SHOT_URL ? { ...fields, offset: "999999" } : fields,
    });

    expect(afterLoad(wacz)).toEqual({ kind: "problem", problem: "out-of-bounds" });
  });

  it("索引の位置が member の途中なら record-mismatch (解けない)", () => {
    const wacz = makeWacz({
      alterLine: (fields, record) =>
        record.targetUri === SHOT_URL
          ? { ...fields, offset: String(Number(fields["offset"]) + 3), length: "20" }
          : fields,
    });

    expect(afterLoad(wacz)).toEqual({ kind: "problem", problem: "record-mismatch" });
  });

  it("位置のレコードが別の物なら record-mismatch (索引が、ページの応答を指している)", () => {
    // 絵の行の位置を、先頭 (ページの応答のレコード) に向ける
    const page = pageRecord();
    const wacz = makeWacz({
      records: [page, shotRecord()],
      alterLine: (fields, record) => {
        if (record.targetUri !== SHOT_URL) return fields;
        return { ...fields, offset: "0", length: fields["offset"] ?? "0" };
      },
    });

    expect(afterLoad(wacz)).toEqual({ kind: "problem", problem: "record-mismatch" });
  });

  it("Record-ID が項目と違えば record-mismatch", () => {
    const other = { ...shotRecord(), recordId: "urn:uuid:ffffffff-ffff-4fff-8fff-ffffffffffff" };

    expect(afterLoad(makeWacz({ records: [pageRecord(), other] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  // 下の 3 本は、Record-ID・長さ・本体は名指しの絵のままで、見出しの 1 つだけが違う
  it("WARC-Type が resource でなければ record-mismatch", () => {
    const other = { ...shotRecord(), type: "metadata" };

    expect(afterLoad(makeWacz({ records: [pageRecord(), other] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  it("Content-Type が image/webp でなければ record-mismatch", () => {
    const other = { ...shotRecord(), contentType: "image/png" };

    expect(afterLoad(makeWacz({ records: [pageRecord(), other] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  it("レコードの名 (Target-URI) が項目の名と違えば record-mismatch", () => {
    const otherStage = SHOT_URL.replace("after-load", "after-capture-scripts");
    const wacz = makeWacz({
      records: [pageRecord(), { ...shotRecord(), targetUri: otherStage }],
      // 索引の行は、項目の名のまま (行は引けて、辿った先のレコードの名だけが違う)
      alterLine: (fields, record) =>
        record.targetUri === otherStage ? { ...fields, url: SHOT_URL } : fields,
      indexKey: (record) => (record.targetUri === otherStage ? SHOT_URL : record.targetUri),
    });

    expect(afterLoad(wacz)).toEqual({ kind: "problem", problem: "record-mismatch" });
  });

  it("同じ名と秒の行が 2 本在れば、名指しの絵と確かめられた方を採る", () => {
    const webp = fakeWebp();
    const decoy = {
      ...shotRecord(new Uint8Array(Buffer.alloc(64, 1))),
      recordId: "urn:uuid:ffffffff-ffff-4fff-8fff-ffffffffffff",
    };

    const picture = afterLoad(makeWacz({ records: [pageRecord(), decoy, shotRecord(webp)] }));

    expect(picture).toMatchObject({ kind: "picture", webp, date: SHOT_DATE, record: SHOT_RECORD });
  });

  it("索引の行の長さが 0 なら no-index-line", () => {
    const wacz = makeWacz({
      alterLine: (fields, record) =>
        record.targetUri === SHOT_URL ? { ...fields, length: "0" } : fields,
    });

    expect(afterLoad(wacz)).toEqual({ kind: "problem", problem: "no-index-line" });
  });

  it("項目の時刻が UTC の ISO の形でなければ entry-invalid", () => {
    const data = datapackage(
      capture({
        screenshots: [
          {
            stage: "after-load",
            url: SHOT_URL,
            date: "2026-12-26 18:35:36",
            record: SHOT_RECORD,
            bytes: 64,
          },
        ],
      }),
    );

    expect(afterLoad(makeWacz({ datapackage: data }))).toEqual({
      kind: "problem",
      problem: "entry-invalid",
    });
  });

  it("解いた物が、項目の言う長さよりずっと大きいレコードは解かない (record-mismatch)", () => {
    // 項目は 64 byte と言うのに、レコードの本体は 1 MiB (よく縮む中身で、member は小さい)
    const huge = shotRecord(new Uint8Array(Buffer.alloc(1024 * 1024, 0)));

    expect(afterLoad(makeWacz({ records: [pageRecord(), huge] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  it("本体が WebP でなければ record-mismatch", () => {
    const notWebp = { ...shotRecord(new Uint8Array(Buffer.alloc(64, 1))) };

    expect(afterLoad(makeWacz({ records: [pageRecord(), notWebp] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  it("本体の長さが項目の bytes と違えば record-mismatch", () => {
    expect(afterLoad(makeWacz({ records: [pageRecord(), shotRecord(fakeWebp(80))] }))).toEqual({
      kind: "problem",
      problem: "record-mismatch",
    });
  });

  it("Record-ID は、項目の値を山かっこで包んだ形と照らす", () => {
    // 項目の record は山かっこ無し・レコードの見出しは山かっこ付き (BrowserHive の実物の形)
    const picture = afterLoad(makeWacz());

    expect(picture.kind).toBe("picture");
    expect(SHOT_RECORD.startsWith("<")).toBe(false);
  });
});

describe("readRecord", () => {
  it("WARC が無ければ RecordUnreachable を投げる", () => {
    const wacz = openWacz(makeWacz({ omitWarc: true }));

    expect(() => wacz.readRecord(wacz.index[0]!)).toThrow(RecordUnreachable);
  });
});

describe("isWebp", () => {
  it("RIFF … WEBP の頭を持つ物だけを WebP と言う", () => {
    expect(isWebp(fakeWebp())).toBe(true);
    expect(isWebp(new Uint8Array(Buffer.from("RIFF0000WAVE")))).toBe(false);
    expect(isWebp(new Uint8Array(Buffer.from("RIFF")))).toBe(false);
  });
});
