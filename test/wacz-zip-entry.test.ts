import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { locateZipEntry } from "../src/wacz/zip-entry.js";

const text = (bytes: Uint8Array): string => Buffer.from(bytes).toString("utf8");

describe("locateZipEntry", () => {
  it("無圧縮の項目の、中身の位置と長さを返す (その位置を切れば、中身そのもの)", () => {
    const zip = zipSync({
      "datapackage.json": [strToU8("{}"), { level: 6 }],
      "archive/data.warc.gz": [strToU8("WARC の中身"), { level: 0 }],
      "indexes/index.cdxj": [strToU8("行"), { level: 0 }],
    });

    const found = locateZipEntry(zip, "archive/data.warc.gz");

    expect(found?.method).toBe(0);
    expect(
      found === undefined ? "" : text(zip.subarray(found.start, found.start + found.length)),
    ).toBe("WARC の中身");
  });

  it("圧縮された項目は、入れ方 (deflate) が分かる", () => {
    const zip = zipSync({ "a.txt": [strToU8("あ".repeat(200)), { level: 9 }] });

    expect(locateZipEntry(zip, "a.txt")?.method).toBe(8);
  });

  it("名の無い項目・ZIP でない物は undefined", () => {
    const zip = zipSync({ "a.txt": [strToU8("a"), { level: 0 }] });

    expect(locateZipEntry(zip, "b.txt")).toBeUndefined();
    expect(locateZipEntry(strToU8("ZIP ではない"), "a.txt")).toBeUndefined();
    expect(locateZipEntry(new Uint8Array(0), "a.txt")).toBeUndefined();
  });

  it("終わりに注釈の付いた ZIP でも、目次を見つける", () => {
    const zip = zipSync({ "a.txt": [strToU8("中身"), { level: 0 }] }, { comment: "注釈" });

    const found = locateZipEntry(zip, "a.txt");

    expect(
      found === undefined ? "" : text(zip.subarray(found.start, found.start + found.length)),
    ).toBe("中身");
  });

  it("切れた ZIP (目次が指す位置が file の外) は undefined", () => {
    const zip = zipSync({ "a.txt": [strToU8("中身"), { level: 0 }] });
    // 頭を落とすと、目次の位置がずれる
    expect(locateZipEntry(zip.subarray(10), "a.txt")).toBeUndefined();
  });
});
