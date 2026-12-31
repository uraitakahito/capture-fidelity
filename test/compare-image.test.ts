import sharp, { type WebpOptions } from "sharp";
import { describe, expect, it } from "vitest";
import {
  cropToLosslessWebp,
  decodeImage,
  encodeLosslessWebp,
  ImageError,
} from "../src/compare/image.js";
import { comparePixels, type Pixels } from "../src/compare/pixels.js";

/** 左半分が赤・右半分が青の絵 (透過なし)。 */
const halves = (width: number, height: number): Pixels => {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data.set(x < width / 2 ? [220, 30, 30, 255] : [30, 30, 220, 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
};

const webp = (pixels: Pixels, options: WebpOptions): Promise<Buffer> =>
  sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } })
    .webp(options)
    .toBuffer();

describe("decodeImage", () => {
  it("lossless の WebP は、元の画素に戻る", async () => {
    const original = halves(16, 8);

    const decoded = await decodeImage(await webp(original, { lossless: true }));

    expect(decoded.width).toBe(16);
    expect(decoded.height).toBe(8);
    expect(comparePixels(original, decoded, { tolerance: 0 }).different).toBe(0);
  });

  it("透過の無い絵も、RGBA の 4 byte の並びで返す", async () => {
    const rgb = await sharp({
      create: { width: 6, height: 4, channels: 3, background: { r: 10, g: 20, b: 30 } },
    })
      .png()
      .toBuffer();

    const decoded = await decodeImage(rgb);

    expect(decoded.data).toHaveLength(6 * 4 * 4);
    expect([...decoded.data.subarray(0, 4)]).toEqual([10, 20, 30, 255]);
  });

  it("同じ絵を同じ品質の WebP に 2 度すると、開いた画素は同じ", async () => {
    // sharp の書き方が、同じ絵に決まった値を返す事の確かめ。撮った時の絵と再生の絵 (どちらも Chromium が書く)
    // が同じ絵で差 0 になるかは、ここでは分からない (再生の見本の試験で見る)
    const original = halves(64, 32);

    const first = await decodeImage(await webp(original, { quality: 80 }));
    const second = await decodeImage(await webp(original, { quality: 80 }));

    expect(comparePixels(first, second, { tolerance: 0 }).different).toBe(0);
  });

  it("絵でない物は断る", async () => {
    await expect(decodeImage(new Uint8Array(Buffer.from("絵ではない")))).rejects.toThrow(
      ImageError,
    );
  });
});

describe("encodeLosslessWebp", () => {
  it("書いた WebP を開くと、同じ画素に戻る", async () => {
    const original = halves(16, 8);

    const decoded = await decodeImage(await encodeLosslessWebp(original));

    expect(comparePixels(original, decoded, { tolerance: 0 }).different).toBe(0);
  });
});

describe("cropToLosslessWebp", () => {
  /** 上から 3 行が赤、残りが 1 画素ごとに違う色の絵。 */
  const banded = (): Pixels => {
    const data = new Uint8Array(16 * 11 * 4);
    for (let at = 0; at < 16 * 11; at += 1) {
      data.set(at < 16 * 3 ? [255, 0, 0, 255] : [at % 256, (at * 7) % 256, 40, 255], at * 4);
    }
    return { width: 16, height: 11, data };
  };

  it("矩形の所だけを、画素を欠かさずに切り出す (上の帯を落とす)", async () => {
    const original = banded();

    const cropped = await decodeImage(
      await cropToLosslessWebp(await encodeLosslessWebp(original), {
        x: 0,
        y: 3,
        width: 16,
        height: 8,
      }),
    );

    const below = { width: 16, height: 8, data: original.data.subarray(16 * 3 * 4) };
    expect(comparePixels(below, cropped, { tolerance: 0 }).different).toBe(0);
  });

  it("絵の外に出る矩形は断る", async () => {
    const webp = await encodeLosslessWebp(banded());

    await expect(cropToLosslessWebp(webp, { x: 0, y: 4, width: 16, height: 8 })).rejects.toThrow(
      ImageError,
    );
  });
});
