import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CdxjError, parseCdxj, timestampOf } from "../src/wacz/cdxj.js";
import { readCaptureFacts, WaczError } from "../src/wacz/facts.js";
import { gunzipMember, parseWarcRecord, WarcError } from "../src/wacz/warc.js";
import {
  capture,
  captureWithout,
  datapackage,
  PAGE_DATE,
  PAGE_URL,
  pageRecord,
  warcRecord,
} from "./helpers/wacz.js";

describe("parseWarcRecord", () => {
  it("見出しを小文字の名で読み、本体を Content-Length の長さで切る", () => {
    const record = parseWarcRecord(warcRecord(pageRecord()));

    expect(record.headers.get("warc-target-uri")).toBe(PAGE_URL);
    expect(record.headers.get("content-type")).toBe("application/http; msgtype=response");
    expect(Buffer.from(record.body).toString("utf8")).toMatch(/^HTTP\/1\.1 200 OK/);
    expect(Buffer.from(record.body).toString("utf8")).toMatch(/<p>ok<\/p>$/);
  });

  it("WARC のバージョンの行で始まらなければ断る", () => {
    expect(() => parseWarcRecord(Buffer.from("HTTP/1.1 200 OK\r\n\r\n"))).toThrow(WarcError);
  });

  it("本体が Content-Length より短ければ断る", () => {
    const whole = warcRecord(pageRecord());

    expect(() => parseWarcRecord(whole.subarray(0, whole.length - 20))).toThrow(/短い/);
  });

  it("Content-Length が無ければ断る", () => {
    const text = "WARC/1.1\r\nWARC-Type: resource\r\n\r\nbody";

    expect(() => parseWarcRecord(Buffer.from(text))).toThrow(/Content-Length が無い/);
  });
});

describe("gunzipMember", () => {
  it("member 1 つを解く", () => {
    const bytes = gunzipMember(gzipSync(Buffer.from("中身")));

    expect(Buffer.from(bytes).toString("utf8")).toBe("中身");
  });

  it("解いた物が上限を超えるなら断る", () => {
    const member = gzipSync(Buffer.alloc(4096, 0));

    expect(() => gunzipMember(member, 1024)).toThrow(WarcError);
    expect(gunzipMember(member, 4096)).toHaveLength(4096);
  });

  it("gzip でない物は断る", () => {
    expect(() => gunzipMember(Buffer.from("gzip ではない"))).toThrow(WarcError);
  });
});

describe("parseCdxj", () => {
  it("行を、名・時刻・位置に読む", () => {
    const line =
      'test,fixtures)/plain-html 20261226183533 {"url":"http://fixtures.test:8080/plain-html","mime":"text/html","status":"200","length":"551","offset":"416","filename":"data-000.browserhive.warc.gz"}';

    expect(parseCdxj(`${line}\n`)).toEqual([
      {
        url: "http://fixtures.test:8080/plain-html",
        timestamp: "20261226183533",
        status: "200",
        mime: "text/html",
        filename: "data-000.browserhive.warc.gz",
        offset: 416,
        length: 551,
      },
    ]);
  });

  it("絵の行 (http でない名・status が無い) も読む", () => {
    const line =
      'urn:browserhive:screenshot:after-load:http://fixtures.test:8080/a 20261226183536 {"url":"urn:browserhive:screenshot:after-load:http://fixtures.test:8080/a","mime":"image/webp","length":"1126","offset":"967","filename":"data-000.browserhive.warc.gz"}';

    const [entry] = parseCdxj(line);

    expect(entry?.status).toBeUndefined();
    expect(entry?.offset).toBe(967);
  });

  it("空の行は飛ばす", () => {
    expect(parseCdxj("\n\n")).toEqual([]);
  });

  it("形の違う行は、何行目かを言って断る", () => {
    const good = 'a 20261226183533 {"url":"u","filename":"f","offset":"0","length":"1"}';

    expect(() => parseCdxj(`${good}\n壊れた行\n`)).toThrow(CdxjError);
    expect(() => parseCdxj(`${good}\n壊れた行\n`)).toThrow(/索引の 2 行目/);
  });

  it("offset が数でなければ断る", () => {
    const bad = 'a 20261226183533 {"url":"u","filename":"f","offset":"-1","length":"1"}';

    expect(() => parseCdxj(bad)).toThrow(/url・filename・offset・length/);
  });
});

describe("timestampOf", () => {
  it("ISO の時刻を 14 桁にする (秒より下は捨てる)", () => {
    expect(timestampOf("2026-12-26T18:35:36.055Z")).toBe("20261226183536");
    expect(timestampOf("2026-12-26T18:35:36Z")).toBe("20261226183536");
  });

  it("UTC の ISO でない字は undefined", () => {
    expect(timestampOf("2026-12-26 18:35:36")).toBeUndefined();
    expect(timestampOf("2026-12-26T18:35:36+09:00")).toBeUndefined();
  });
});

describe("readCaptureFacts", () => {
  it("ページ・窓・倍率・バージョン・待ち方・絵の項目を読む", () => {
    expect(readCaptureFacts(datapackage())).toEqual({
      build: "35.7.0",
      browser: "Chrome/156.0.8078.79",
      page: { url: PAGE_URL, date: PAGE_DATE },
      viewport: { width: 1280, height: 800 },
      devicePixelRatios: [1],
      settle: { endedBy: "quiet", minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 },
      screenshots: [
        {
          stage: "after-load",
          kind: "kept",
          url: `urn:browserhive:screenshot:after-load:${PAGE_URL}`,
          date: "2026-12-26T18:35:36.055Z",
          record: "urn:uuid:7684b707-c037-409c-aa35-f3d1192abd0e",
          bytes: 64,
        },
      ],
    });
  });

  it("待ちが最長まで続いた WACZ は、endedBy が deadline", () => {
    const settle = {
      endedBy: "deadline",
      limits: { minMs: 1000, maxMs: 3000, quietMs: 1000, networkConcurrency: 0 },
    };

    expect(readCaptureFacts(datapackage(capture({ settle }))).settle?.endedBy).toBe("deadline");
  });

  it("待ち方の欄が無い・形が違う WACZ は、settle が undefined (断らない)", () => {
    const rest = captureWithout("settle");

    expect(readCaptureFacts(datapackage(rest)).settle).toBeUndefined();
    expect(
      readCaptureFacts(datapackage(capture({ settle: { endedBy: "unknown" } }))).settle,
    ).toBeUndefined();
  });

  it("残さなかった時点と、形の半端な項目を分ける", () => {
    const screenshots = [
      { stage: "after-load", skipped: "withheld" },
      { stage: "after-capture-scripts", url: "urn:x" },
      { skipped: "secret" },
    ];

    expect(readCaptureFacts(datapackage(capture({ screenshots }))).screenshots).toEqual([
      { stage: "after-load", kind: "skipped", reason: "withheld" },
      { stage: "after-capture-scripts", kind: "invalid" },
    ]);
  });

  it("JSON でなければ断る", () => {
    expect(() => readCaptureFacts("{")).toThrow(WaczError);
  });

  it("mainPageURL が無ければ断る", () => {
    expect(() => readCaptureFacts(datapackage(capture(), { mainPageURL: undefined }))).toThrow(
      /mainPageURL か mainPageDate/,
    );
  });

  it("窓の大きさが無ければ断る", () => {
    const settings = { devicePixelRatios: [1] };

    expect(() => readCaptureFacts(datapackage(capture({ settings })))).toThrow(/窓の大きさ/);
  });

  it("倍率が空・数でなければ断る", () => {
    const viewport = { width: 1280, height: 800 };

    expect(() =>
      readCaptureFacts(datapackage(capture({ settings: { viewport, devicePixelRatios: [] } }))),
    ).toThrow(/倍率/);
    expect(() =>
      readCaptureFacts(datapackage(capture({ settings: { viewport, devicePixelRatios: ["2"] } }))),
    ).toThrow(/倍率/);
  });
});
