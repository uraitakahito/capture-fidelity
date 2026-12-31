import { describe, expect, it } from "vitest";
import { countsForSettle, replayedUrl, toPictureRect, viewerUrl } from "../src/replay/replayer.js";

describe("replayedUrl", () => {
  const BASE = "http://192.0.2.10:18513/0123456789abcdef0123456789abcdef";

  it("再生の要求から、元の URL を取り出す", () => {
    expect(replayedUrl(`${BASE}/w/id-1/20261230201202mp_/https://example.test/a?b=1`)).toBe(
      "https://example.test/a?b=1",
    );
    expect(replayedUrl(`${BASE}/w/id-1/20261230201202cs_/https://example.test/style.css`)).toBe(
      "https://example.test/style.css",
    );
  });

  it("collection の後に hash の付く形も読む", () => {
    expect(replayedUrl(`${BASE}/w/id-1/:0a1b2c/20261230201202mp_/https://example.test/`)).toBe(
      "https://example.test/",
    );
  });

  it("ビューアの file・WACZ・ほかの URL は、再生の要求ではない", () => {
    expect(replayedUrl(`${BASE}/`)).toBeUndefined();
    expect(replayedUrl(`${BASE}/ui.js`)).toBeUndefined();
    expect(replayedUrl(`${BASE}/wacz/archive.wacz`)).toBeUndefined();
    expect(replayedUrl("about:blank")).toBeUndefined();
  });
});

describe("viewerUrl", () => {
  it("WACZ の path・ページの URL・時刻を、符号にして並べる", () => {
    const url = viewerUrl(
      "http://192.0.2.10:18513",
      { path: "/abc/", waczPath: "/abc/wacz/archive.wacz" },
      { pageUrl: "https://example.test/a?b=1&c=2#d", timestamp: "20261230201202" },
    );

    expect(url).toBe(
      "http://192.0.2.10:18513/abc/?source=%2Fabc%2Fwacz%2Farchive.wacz&embed=replayonly" +
        "#view=replay&url=https%3A%2F%2Fexample.test%2Fa%3Fb%3D1%26c%3D2%23d&ts=20261230201202",
    );
  });
});

describe("toPictureRect", () => {
  const VIEWPORT = { width: 1280, height: 800 };

  it("倍率 1 では、CSS の px がそのまま絵の画素になる", () => {
    expect(toPictureRect({ left: 10, top: 20, right: 110, bottom: 70 }, VIEWPORT, 1)).toEqual({
      x: 10,
      y: 20,
      width: 100,
      height: 50,
    });
  });

  it("倍率 2 では、位置も大きさも 2 倍になる", () => {
    expect(toPictureRect({ left: 10, top: 20, right: 110, bottom: 70 }, VIEWPORT, 2)).toEqual({
      x: 20,
      y: 40,
      width: 200,
      height: 100,
    });
  });

  it("半端な位置は、外へ広げる (動く所を、取りこぼさない)", () => {
    expect(
      toPictureRect({ left: 10.4, top: 20.6, right: 110.2, bottom: 70.1 }, VIEWPORT, 1),
    ).toEqual({ x: 10, y: 20, width: 101, height: 51 });
  });

  it("絵からはみ出す分は切る", () => {
    expect(toPictureRect({ left: -50, top: 700, right: 2000, bottom: 900 }, VIEWPORT, 1)).toEqual({
      x: 0,
      y: 700,
      width: 1280,
      height: 100,
    });
  });

  it("絵の外に在る物は undefined", () => {
    expect(
      toPictureRect({ left: 0, top: 900, right: 100, bottom: 1000 }, VIEWPORT, 1),
    ).toBeUndefined();
    expect(
      toPictureRect({ left: -200, top: 0, right: -100, bottom: 100 }, VIEWPORT, 1),
    ).toBeUndefined();
  });
});

describe("countsForSettle", () => {
  const ORIGIN = "http://192.0.2.1:18513";
  const TOKEN = `${ORIGIN}/0123456789abcdef0123456789abcdef/`;

  it("ビューア自身の要求だと知っている形は、数えない", () => {
    for (const path of [
      "",
      "?source=x&embed=replayonly",
      "index.html",
      "ui.js",
      "sw.js?serveIndex=1",
      "wacz/archive.wacz",
      "w/api/c/id-1?all=1",
    ]) {
      expect(countsForSettle(`${TOKEN}${path}`, TOKEN), path).toBe(false);
    }
  });

  it("再生するページの要求 (記録から答える要求。:hash の付く形も) は数える", () => {
    for (const path of [
      "w/id-1/20261230201202mp_/https://example.test/",
      "w/id-1/20261230201202im_/https://example.test/a.png",
      "w/id-1/:0123abcd/20261230201202js_/https://example.test/a.js",
    ]) {
      expect(countsForSettle(`${TOKEN}${path}`, TOKEN), path).toBe(true);
    }
  });

  it("知らない形は数える (書き換えの漏れた、ページの要求かもしれない)", () => {
    expect(countsForSettle(`${TOKEN}slow`, TOKEN)).toBe(true);
    expect(countsForSettle(`${TOKEN}w/id-1/other`, TOKEN)).toBe(true);
    expect(countsForSettle(`${ORIGIN}/slow`, TOKEN)).toBe(true);
    // ビューアの file と同じ名でも、試行の頭の下でなければ、ビューアの物ではない
    expect(countsForSettle(`${ORIGIN}/ui.js`, TOKEN)).toBe(true);
  });

  it("外へ出ようとする要求は数える (止められて、すぐ終わる)", () => {
    expect(countsForSettle("https://other.example/a", TOKEN)).toBe(true);
    expect(countsForSettle("http://192.0.2.1:18513.evil.test/ui.js", TOKEN)).toBe(true);
  });
});
