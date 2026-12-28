import type { Sim } from "../recipe/settings.ts";

/** 現像前の写真。ホワイトバランス済みのカメラRGB（リニア）を半精度で持つ */
export interface RawPixels {
  kind: "camera";
  width: number;
  height: number;
  /** 縮める前の、元の写真の幅 */
  sourceWidth?: number;
  /** RGBA、Float16 のビット列 */
  data: Uint16Array<ArrayBuffer>;
}

/** 出来上がった画像（JPEG など）。sRGB の 8bit */
export interface FinishedPixels {
  kind: "finished";
  width: number;
  height: number;
  /** 縮める前の、元の写真の幅 */
  sourceWidth?: number;
  image: ImageBitmap;
  /** この画像の色を付けたフィルムシミュレーションと、その逆引きの表。なければ PROVIA/スタンダードとみなす */
  film?: { sim: Sim; inverse: Uint16Array };
}

export type Pixels = RawPixels | FinishedPixels;

const MANTISSA = 1024;

/** 0 以上の数を Float16 のビット列にする */
export function toHalf(value: number): number {
  if (!(value > 0)) {
    return 0;
  }
  if (value >= 65_504) {
    return 0x7b_ff;
  }
  const exponent = Math.floor(Math.log2(value));
  if (exponent < -14) {
    return Math.round(value * 2 ** 24);
  }
  const bits = (exponent + 15) * MANTISSA + Math.round((value / 2 ** exponent - 1) * MANTISSA);
  return Math.min(bits, 0x7b_ff);
}

export function fromHalf(bits: number): number {
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  return exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / MANTISSA) * 2 ** (exponent - 15);
}

/** 面積平均で縮める。長辺が limit 以下ならそのまま返す */
export function shrink(source: RawPixels, limit: number): RawPixels {
  const ratio = limit / Math.max(source.width, source.height);
  if (ratio >= 1) {
    return source;
  }
  const width = Math.max(1, Math.round(source.width * ratio));
  const height = Math.max(1, Math.round(source.height * ratio));
  const table = halfTable();
  const data = new Uint16Array(width * height * 4);
  const one = toHalf(1);
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * source.height) / height);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * source.height) / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * source.width) / width);
      const right = Math.max(left + 1, Math.floor(((x + 1) * source.width) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let v = top; v < bottom; v++) {
        for (let at = (v * source.width + left) * 4, end = (v * source.width + right) * 4; at < end; at += 4) {
          r += table[source.data[at] ?? 0] ?? 0;
          g += table[source.data[at + 1] ?? 0] ?? 0;
          b += table[source.data[at + 2] ?? 0] ?? 0;
        }
      }
      const count = (bottom - top) * (right - left);
      const to = (y * width + x) * 4;
      data[to] = toHalf(r / count);
      data[to + 1] = toHalf(g / count);
      data[to + 2] = toHalf(b / count);
      data[to + 3] = one;
    }
  }
  return { kind: "camera", width, height, sourceWidth: source.sourceWidth ?? source.width, data };
}

let halves: Float32Array | undefined;
export function halfTable(): Float32Array {
  halves ??= Float32Array.from({ length: 0x80_00 }, (_, bits) => fromHalf(bits));
  return halves;
}
