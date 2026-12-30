import { describe, expect, it } from "vitest";
import {
  comparePixels,
  excludeMask,
  type Pixels,
  type Rect,
  SizeMismatch,
} from "../src/compare/pixels.js";

/** 1 色で塗った絵。 */
const solid = (width: number, height: number, rgb: readonly [number, number, number]): Pixels => {
  const data = new Uint8Array(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    data.set([rgb[0], rgb[1], rgb[2], 255], pixel * 4);
  }
  return { width, height, data };
};

/** 絵の写しを作り、矩形の中だけ別の色で塗る。 */
const painted = (base: Pixels, rect: Rect, rgb: readonly [number, number, number]): Pixels => {
  const data = new Uint8Array(base.data);
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      data.set([rgb[0], rgb[1], rgb[2], 255], (y * base.width + x) * 4);
    }
  }
  return { ...base, data };
};

const WHITE = [255, 255, 255] as const;
const BLACK = [0, 0, 0] as const;

/** 違いの絵の、1 画素の色。 */
const colorAt = (pixels: Pixels, x: number, y: number): number[] => [
  ...pixels.data.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4),
];

describe("comparePixels", () => {
  it("同じ 2 枚は、違う画素が 0", () => {
    const a = solid(10, 8, WHITE);

    const result = comparePixels(a, solid(10, 8, WHITE), { tolerance: 0 });

    expect(result).toMatchObject({
      total: 80,
      compared: 80,
      different: 0,
      comparedRatio: 1,
      differentRatio: 0,
      rows: undefined,
    });
  });

  it("違う画素を数え、違った行の範囲を言う", () => {
    const a = solid(10, 8, WHITE);
    const b = painted(a, { x: 2, y: 3, width: 4, height: 2 }, BLACK);

    const result = comparePixels(a, b, { tolerance: 0 });

    expect(result.different).toBe(8);
    expect(result.differentRatio).toBe(8 / 80);
    expect(result.rows).toEqual({ top: 3, bottom: 4 });
  });

  it("外した矩形の中の違いは数えない。比べた広さは、外した分だけ減る", () => {
    const a = solid(10, 8, WHITE);
    const b = painted(a, { x: 2, y: 3, width: 4, height: 2 }, BLACK);

    const result = comparePixels(a, b, {
      tolerance: 0,
      exclude: [{ x: 0, y: 2, width: 10, height: 4 }],
    });

    expect(result).toMatchObject({ total: 80, compared: 40, different: 0, comparedRatio: 0.5 });
  });

  it("違いの割合の分母は、比べた画素 (絵の全部ではない)", () => {
    const a = solid(10, 8, WHITE);
    // 上の 2 行 (20 画素) が違う。下の 4 行 (40 画素) は外す
    const b = painted(a, { x: 0, y: 0, width: 10, height: 2 }, BLACK);

    const result = comparePixels(a, b, {
      tolerance: 0,
      exclude: [{ x: 0, y: 4, width: 10, height: 4 }],
    });

    expect(result.compared).toBe(40);
    expect(result.different).toBe(20);
    expect(result.differentRatio).toBe(0.5);
    expect(result.comparedRatio).toBe(0.5);
  });

  it("色の差の和が許しを超えた画素だけを数える (ちょうどは数えない)", () => {
    const a = solid(4, 1, [100, 100, 100]);
    const b: Pixels = { ...a, data: new Uint8Array(a.data) };
    b.data.set([110, 100, 100, 255], 0); // 差 10
    b.data.set([110, 101, 100, 255], 4); // 差 11
    b.data.set([90, 95, 105, 255], 8); // 差 10 + 5 + 5 = 20

    expect(comparePixels(a, b, { tolerance: 10 }).different).toBe(2);
    expect(comparePixels(a, b, { tolerance: 0 }).different).toBe(3);
    expect(comparePixels(a, b, { tolerance: 20 }).different).toBe(0);
  });

  it("alpha の違いは数えない (撮った絵に透過は無い)", () => {
    const a = solid(2, 1, WHITE);
    const b: Pixels = { ...a, data: new Uint8Array(a.data) };
    b.data[3] = 0;

    expect(comparePixels(a, b, { tolerance: 0 }).different).toBe(0);
  });

  it("全部を外したら、比べた画素は 0 で、違いの割合も 0", () => {
    const a = solid(4, 4, WHITE);

    const result = comparePixels(a, solid(4, 4, BLACK), {
      tolerance: 0,
      exclude: [{ x: 0, y: 0, width: 4, height: 4 }],
    });

    expect(result).toMatchObject({
      compared: 0,
      different: 0,
      comparedRatio: 0,
      differentRatio: 0,
    });
  });

  it("大きさの違う 2 枚は比べない", () => {
    expect(() => comparePixels(solid(4, 4, WHITE), solid(4, 5, WHITE), { tolerance: 0 })).toThrow(
      SizeMismatch,
    );
  });

  it("色の差の許しが 0 以上の数でなければ、比べずに断る", () => {
    const a = solid(4, 4, WHITE);
    const b = solid(4, 4, BLACK);

    // NaN を通すと、白と黒を比べても違い 0 が返ってしまう
    expect(() => comparePixels(a, b, { tolerance: Number.NaN })).toThrow(RangeError);
    expect(() => comparePixels(a, b, { tolerance: -1 })).toThrow(RangeError);
    expect(() => comparePixels(a, b, { tolerance: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(comparePixels(a, b, { tolerance: 0 }).different).toBe(16);
  });

  it("画素の並びの長さが合わない絵は断る", () => {
    const broken: Pixels = { width: 4, height: 4, data: new Uint8Array(10) };

    expect(() => comparePixels(broken, broken, { tolerance: 0 })).toThrow(RangeError);
  });

  it("違いの絵は、違った画素が赤・外した所が灰・ほかは 1 枚目を薄くした色", () => {
    const a = solid(4, 2, BLACK);
    const b = painted(a, { x: 0, y: 0, width: 1, height: 1 }, WHITE);

    const { diff } = comparePixels(a, b, {
      tolerance: 0,
      exclude: [{ x: 3, y: 0, width: 1, height: 2 }],
    });

    expect(colorAt(diff, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(colorAt(diff, 3, 1)).toEqual([128, 128, 128, 255]);
    // 黒 (0) を白へ 3/4 寄せる: 255 - floor(255 / 4) = 192
    expect(colorAt(diff, 1, 1)).toEqual([192, 192, 192, 255]);
  });
});

describe("excludeMask", () => {
  const count = (mask: Uint8Array): number => mask.reduce((sum, value) => sum + value, 0);

  it("絵からはみ出す矩形は、絵の中の分だけ外す", () => {
    expect(count(excludeMask(10, 8, [{ x: -5, y: -5, width: 8, height: 8 }]))).toBe(9);
    expect(count(excludeMask(10, 8, [{ x: 8, y: 6, width: 100, height: 100 }]))).toBe(4);
    expect(count(excludeMask(10, 8, [{ x: 20, y: 20, width: 5, height: 5 }]))).toBe(0);
  });

  it("半端な位置の矩形は、外へ広げて画素に合わせる", () => {
    // x 1.2〜3.6 → 1〜4 (3 列)・y 0.5〜1.5 → 0〜2 (2 行)
    expect(count(excludeMask(10, 8, [{ x: 1.2, y: 0.5, width: 2.4, height: 1 }]))).toBe(6);
  });

  it("重なる矩形は、2 度数えない", () => {
    const rects = [
      { x: 0, y: 0, width: 4, height: 4 },
      { x: 2, y: 2, width: 4, height: 4 },
    ];

    expect(count(excludeMask(10, 8, rects))).toBe(28);
  });

  it("幅か高さが 0 の矩形は、何も外さない", () => {
    expect(count(excludeMask(10, 8, [{ x: 2, y: 2, width: 0, height: 5 }]))).toBe(0);
  });
});
