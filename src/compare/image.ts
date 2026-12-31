/**
 * 絵の file (WebP・PNG) と、画素の並びの行き来。sharp を使うのは、ここだけ。
 */
import sharp from "sharp";
import type { Pixels, Rect } from "./pixels.js";

/** 絵として開けない。 */
export class ImageError extends Error {
  override name = "ImageError";
}

/** 絵の file を、RGBA の画素の並びにする。透過の無い絵にも alpha を足して、形を揃える。 */
export const decodeImage = async (bytes: Uint8Array): Promise<Pixels> => {
  try {
    const { data, info } = await sharp(bytes)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return {
      width: info.width,
      height: info.height,
      data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  } catch {
    throw new ImageError("絵として開けない");
  }
};

/** 絵の file の幅と高さ (画素)。画素は開かない。 */
export const imageSize = async (bytes: Uint8Array): Promise<{ width: number; height: number }> => {
  try {
    const { width, height } = await sharp(bytes).metadata();
    return { width, height };
  } catch {
    throw new ImageError("絵として開けない");
  }
};

/**
 * 絵の file から矩形を切り出して、WebP にする。絵の外に出る矩形は断る。
 *
 * WebP の圧縮は 16 画素の升ごとなので、圧縮した後に切り出すと、升の位置が、そこだけを撮った絵とずれる。
 * 画素を欠かさない絵 (PNG) を渡し、切り出した後に 1 度だけ圧縮すること。
 */
export const cropToWebp = async (
  bytes: Uint8Array,
  rect: Rect,
  quality: number,
): Promise<Uint8Array> => {
  try {
    return new Uint8Array(
      await sharp(bytes)
        .extract({ left: rect.x, top: rect.y, width: rect.width, height: rect.height })
        .webp({ quality })
        .toBuffer(),
    );
  } catch {
    throw new ImageError("絵を切り出せない");
  }
};

/** 画素の並びを、画素を欠かさない WebP (lossless) にする。違いの絵の赤を滲ませないため。 */
export const encodeLosslessWebp = async (pixels: Pixels): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp(pixels.data, {
      raw: { width: pixels.width, height: pixels.height, channels: 4 },
    })
      .webp({ lossless: true })
      .toBuffer(),
  );
