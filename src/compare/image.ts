/**
 * 絵の file (WebP・PNG) と、画素の並びの行き来。sharp を使うのは、ここだけ。
 */
import sharp from "sharp";
import type { Pixels } from "./pixels.js";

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

/** 画素の並びを、画素を欠かさない WebP (lossless) にする。違いの絵の赤を滲ませないため。 */
export const encodeLosslessWebp = async (pixels: Pixels): Promise<Uint8Array> =>
  new Uint8Array(
    await sharp(pixels.data, {
      raw: { width: pixels.width, height: pixels.height, channels: 4 },
    })
      .webp({ lossless: true })
      .toBuffer(),
  );
