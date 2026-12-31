import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { openWacz } from "../src/wacz/wacz.js";
import { dropRecords } from "./e2e/drop-records.js";

const STATIC = fileURLToPath(new URL("./fixtures/wacz/static.wacz", import.meta.url));
const CSS = "http://192.168.212.1:18520/static/style.css";
const IMAGE = "http://192.168.212.1:18520/static/picture.png";

const sha256 = (bytes: Uint8Array): string =>
  `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

// e2e の試験が使う、記録を抜く助け。抜いた WACZ の中の字が食い違っていれば、e2e の「違いあり」は、
// 記録が欠けたからでなく、壊れた WACZ を読んだからかもしれない。それを、Chromium 無しで見ておく。
describe("dropRecords", () => {
  it("名指した URL の行が索引から消え、残りの行は、その URL のレコードを指す", async () => {
    const original = openWacz(new Uint8Array(await readFile(STATIC)));
    const dropped = openWacz(dropRecords(new Uint8Array(await readFile(STATIC)), [CSS]));

    expect(original.index.map((line) => line.url)).toContain(CSS);
    expect(dropped.index.map((line) => line.url)).not.toContain(CSS);
    expect(dropped.index).toHaveLength(original.index.length - 1);
    for (const line of dropped.index) {
      expect(dropped.readRecord(line).headers.get("warc-target-uri"), line.url).toBe(line.url);
    }
  });

  it("抜いた後も、撮った時の絵は、元と同じ物が取り出せる", async () => {
    const bytes = new Uint8Array(await readFile(STATIC));
    const original = openWacz(bytes).stagePicture("after-load");
    const dropped = openWacz(dropRecords(bytes, [CSS, IMAGE])).stagePicture("after-load");

    if (original.kind !== "picture") throw new Error("元の WACZ から絵を取り出せない");
    // 絵そのものは同じ。WACZ の file の中の位置は、前のレコードを抜いた分だけ前へ寄る
    expect(dropped).toMatchObject({
      kind: "picture",
      webp: original.webp,
      date: original.date,
      record: original.record,
    });
    if (dropped.kind !== "picture") throw new Error("抜いた WACZ から絵を取り出せない");
    expect(dropped.location?.waczLength).toBe(original.location?.waczLength);
    expect(dropped.location?.waczOffset).toBeLessThan(original.location?.waczOffset ?? 0);
  });

  it("WARC には、抜いた URL のレコードが、応答も要求も残らない", async () => {
    const files = unzipSync(dropRecords(new Uint8Array(await readFile(STATIC)), [IMAGE]));
    const wacz = openWacz(dropRecords(new Uint8Array(await readFile(STATIC)), [IMAGE]));
    const warc = files["archive/data-000.browserhive.warc.gz"] ?? new Uint8Array();

    // 索引が指す member を足すと、要求と warcinfo・metadata のぶんだけ WARC より短い。
    // 抜いた絵 (約 15 KB) が残っていれば、WARC はその分だけ長い
    const original = unzipSync(new Uint8Array(await readFile(STATIC)));
    const before = original["archive/data-000.browserhive.warc.gz"]?.length ?? 0;
    expect(before - warc.length).toBeGreaterThan(15_000);
    expect(wacz.index.every((line) => line.offset + line.length <= warc.length)).toBe(true);
  });

  it("datapackage.json の長さと hash・datapackage-digest.json を、書き直した file に合わせる", async () => {
    const files = unzipSync(dropRecords(new Uint8Array(await readFile(STATIC)), [CSS]));
    const data = JSON.parse(strFromU8(files["datapackage.json"] ?? new Uint8Array())) as {
      resources: { path: string; hash: string; bytes: number }[];
    };

    for (const resource of data.resources) {
      const bytes = files[resource.path];
      expect(bytes, resource.path).toBeDefined();
      expect(resource.bytes, resource.path).toBe(bytes?.length);
      expect(resource.hash, resource.path).toBe(sha256(bytes ?? new Uint8Array()));
    }
    const digest = JSON.parse(strFromU8(files["datapackage-digest.json"] ?? new Uint8Array())) as {
      hash: string;
    };
    expect(digest.hash).toBe(sha256(files["datapackage.json"] ?? new Uint8Array()));
  });

  it("抜く記録が無ければ断る (何も抜かない WACZ で、試験を通さない)", async () => {
    const bytes = new Uint8Array(await readFile(STATIC));

    expect(() => dropRecords(bytes, ["http://192.168.212.1:18520/static/nothing.css"])).toThrow(
      "抜く記録が無い",
    );
  });
});
