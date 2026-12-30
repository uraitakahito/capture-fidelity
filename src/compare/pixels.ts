/**
 * 2 枚の絵の画素を比べる。
 *
 * 比べるのは、撮った時の絵と、再生の絵。動く所 (動画・canvas・動いている animation) は、矩形で渡して
 * 比べから外す。返すのは数だけ —— 「同じ」「違いあり」を決めるのは、ここではない。
 *
 * 差の分母は 2 つ在る。取り違えないように、名で分ける:
 * - comparedRatio: 比べた画素 ÷ 絵の全部の画素 (外した所が広いほど小さい)
 * - differentRatio: 違った画素 ÷ **比べた**画素
 */

/** 画素の並び。1 画素は R・G・B・A の 4 byte で、左上から行ごとに並ぶ。 */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8Array;
}

/**
 * 絵の中の矩形。単位は**絵の画素** (CSS の px ではない。倍率が 1 でない絵では、ページの要素の位置に
 * 倍率を掛けてから渡す)。絵からはみ出す分は、切って使う。
 */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CompareOptions {
  /** 比べから外す矩形。 */
  exclude?: readonly Rect[];
  /**
   * 色の差の許し。1 画素の R・G・B の差の絶対値の和が、この値を**超えた**時に「違う」と数える。
   * 0 なら、1 段でも違えば数える。0 以上の数でなければ、比べずに RangeError を投げる。
   */
  tolerance: number;
}

export interface Comparison {
  /** 絵の全部の画素の数。 */
  total: number;
  /** 比べた画素の数 (外した所を除く)。 */
  compared: number;
  /** 比べた内で、違った画素の数。 */
  different: number;
  /** compared ÷ total。 */
  comparedRatio: number;
  /** different ÷ compared。比べた画素が 0 なら 0。 */
  differentRatio: number;
  /** 違った画素の在る行の範囲 (上と下の行の番号)。違いが無ければ undefined。 */
  rows: { top: number; bottom: number } | undefined;
  /** 違いの絵。違った画素は赤・外した所は灰・ほかは、1 枚目を薄くした物。 */
  diff: Pixels;
}

/** 大きさの違う 2 枚は比べられない。 */
export class SizeMismatch extends Error {
  override name = "SizeMismatch";
  constructor(
    readonly first: { width: number; height: number },
    readonly second: { width: number; height: number },
  ) {
    super(
      `絵の大きさが違う: ${String(first.width)}×${String(first.height)} と ${String(second.width)}×${String(second.height)}`,
    );
  }
}

const CHANNELS = 4;

const checkShape = (pixels: Pixels): void => {
  if (pixels.data.length !== pixels.width * pixels.height * CHANNELS) {
    throw new RangeError("画素の並びの長さが、幅 × 高さ × 4 と違う");
  }
};

/** 外す所の印 (1 = 外す)。矩形の端は、外へ広げて画素に合わせる (半端な画素も外す)。 */
export const excludeMask = (width: number, height: number, rects: readonly Rect[]): Uint8Array => {
  const mask = new Uint8Array(width * height);
  for (const rect of rects) {
    const left = Math.max(0, Math.floor(rect.x));
    const top = Math.max(0, Math.floor(rect.y));
    const right = Math.min(width, Math.ceil(rect.x + rect.width));
    const bottom = Math.min(height, Math.ceil(rect.y + rect.height));
    for (let y = top; y < bottom; y++) {
      if (right > left) mask.fill(1, y * width + left, y * width + right);
    }
  }
  return mask;
};

const RED = [255, 0, 0] as const;
const GREY = 128;

/** 2 枚の絵を比べる。大きさが違えば SizeMismatch。 */
export const comparePixels = (
  first: Pixels,
  second: Pixels,
  options: CompareOptions,
): Comparison => {
  checkShape(first);
  checkShape(second);
  // NaN は、どの画素とも「超えない」になり、黙って違い 0 を返してしまう。負の値は、どの画素も「違う」になる
  if (!Number.isFinite(options.tolerance) || options.tolerance < 0) {
    throw new RangeError("色の差の許し (tolerance) が、0 以上の数でない");
  }
  if (first.width !== second.width || first.height !== second.height) {
    throw new SizeMismatch(first, second);
  }
  const { width, height } = first;
  const total = width * height;
  const mask = excludeMask(width, height, options.exclude ?? []);
  const diff = new Uint8Array(total * CHANNELS);
  let compared = 0;
  let different = 0;
  let top = -1;
  let bottom = -1;

  for (let pixel = 0; pixel < total; pixel++) {
    const at = pixel * CHANNELS;
    if (mask[pixel] === 1) {
      diff[at] = GREY;
      diff[at + 1] = GREY;
      diff[at + 2] = GREY;
      diff[at + 3] = 255;
      continue;
    }
    compared++;
    let distance = 0;
    for (let channel = 0; channel < 3; channel++) {
      distance += Math.abs((first.data[at + channel] ?? 0) - (second.data[at + channel] ?? 0));
    }
    if (distance > options.tolerance) {
      different++;
      const row = Math.floor(pixel / width);
      if (top < 0) top = row;
      bottom = row;
      diff[at] = RED[0];
      diff[at + 1] = RED[1];
      diff[at + 2] = RED[2];
    } else {
      // 1 枚目を、白へ 3/4 寄せて薄くする (違いの赤が目立つように)
      for (let channel = 0; channel < 3; channel++) {
        diff[at + channel] = 255 - Math.floor((255 - (first.data[at + channel] ?? 0)) / 4);
      }
    }
    diff[at + 3] = 255;
  }

  return {
    total,
    compared,
    different,
    comparedRatio: total === 0 ? 0 : compared / total,
    differentRatio: compared === 0 ? 0 : different / compared,
    rows: top < 0 ? undefined : { top, bottom },
    diff: { width, height, data: diff },
  };
};
