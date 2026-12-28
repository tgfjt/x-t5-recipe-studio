import LibRaw from "libraw-wasm-nothread";
import { fromHalf, toHalf } from "./pixels.ts";
import type { RawPixels } from "./pixels.ts";

export type PhotoProblem = "not-supported" | "broken" | "too-large";

export class PhotoError extends Error {
  readonly problem: PhotoProblem;
  constructor(problem: PhotoProblem, options?: ErrorOptions) {
    super(problem, options);
    this.problem = problem;
  }
}

export interface RafHeader {
  model: string;
  jpeg: Uint8Array<ArrayBuffer>;
}

/** RAF の先頭には機種名と、カメラが現像した JPEG の場所が書いてある */
export function readRafHeader(bytes: Uint8Array<ArrayBuffer>): RafHeader {
  const text = (from: number, to: number) => new TextDecoder("latin1").decode(bytes.subarray(from, to));
  if (bytes.length < 0x94 || text(0, 15) !== "FUJIFILMCCD-RAW") {
    throw new PhotoError("not-supported");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const offset = view.getUint32(0x54);
  const length = view.getUint32(0x58);
  if (length < 4 || offset + length > bytes.length || view.getUint16(offset) !== 0xff_d8) {
    throw new PhotoError("broken");
  }
  return { model: text(0x1c, 0x3c).split("\0", 1)[0].trim(), jpeg: bytes.subarray(offset, offset + length) };
}

export interface DecodedRaf {
  pixels: RawPixels;
  /** カメラが記録したホワイトバランスの倍率（G を 1 とする） */
  whiteBalance: [number, number] | null;
}

/** ホワイトバランスだけを当てたリニアのカメラRGBにする */
export async function decodeRaf(bytes: Uint8Array<ArrayBuffer>, limit: number): Promise<DecodedRaf> {
  const raw = new LibRaw();
  try {
    await raw.open(bytes, {
      outputBps: 16,
      outputColor: 0,
      // 型は 2 つだが、LibRaw は 6 つそろわないと既定のガンマをかける
      gamm: [1, 1, 0, 0, 0, 0] as unknown as [number, number],
      noAutoBright: true,
      useCameraWb: true,
      userQual: 0,
      halfSize: false,
      highlight: 0,
      adjustMaximumThr: 0,
    });
    const meta = (await raw.metadata(true)) as unknown as { color_data?: { cam_mul?: Array<number> } };
    const image = (await raw.imageData()) as { width: number; height: number; colors: number; data: Uint16Array };
    return { pixels: reduce(image, limit), whiteBalance: multipliers(meta.color_data?.cam_mul) };
  } catch (error) {
    throw new PhotoError("broken", { cause: error });
  } finally {
    raw.dispose();
  }
}

function multipliers(values: Array<number> | undefined): [number, number] | null {
  const [r, g, b] = values ?? [];
  return r && g && b ? [r / g, b / g] : null;
}

/** 長辺が limit に収まるまで、面積平均で縮める */
function reduce(image: { width: number; height: number; colors: number; data: Uint16Array }, limit: number): RawPixels {
  const { width: w, height: h, colors, data: from } = image;
  const ratio = Math.min(1, limit / Math.max(w, h));
  const width = Math.round(w * ratio);
  const height = Math.round(h * ratio);
  const data = new Uint16Array(width * height * 4);
  const one = toHalf(1);
  for (let y = 0; y < height; y++) {
    const top = Math.floor((y * h) / height);
    const bottom = Math.max(top + 1, Math.floor(((y + 1) * h) / height));
    for (let x = 0; x < width; x++) {
      const left = Math.floor((x * w) / width);
      const right = Math.max(left + 1, Math.floor(((x + 1) * w) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let v = top; v < bottom; v++) {
        for (let u = left; u < right; u++) {
          const at = (v * w + u) * colors;
          r += from[at] ?? 0;
          g += from[at + 1] ?? 0;
          b += from[at + 2] ?? 0;
        }
      }
      const scale = 1 / (65_535 * (bottom - top) * (right - left));
      const to = (y * width + x) * 4;
      data[to] = toHalf(r * scale);
      data[to + 1] = toHalf(g * scale);
      data[to + 2] = toHalf(b * scale);
      data[to + 3] = one;
    }
  }
  return { kind: "camera", width, height, sourceWidth: w, data };
}

/**
 * カメラは機種や DR の設定によって、RAW の明るさをずらして記録する。
 * 同じファイルに入っているカメラの JPEG と中間の明るさがそろう倍率を求める。
 * greys は、その JPEG の仕上がりの灰色（0〜1）を、カメラRGBのリニア値に戻す関数。
 */
export function matchBrightness(small: RawPixels, jpeg: Uint8ClampedArray, greys: (value: number) => number): number {
  const camera: Array<number> = [];
  for (let at = 0; at < small.data.length; at += 4) {
    const [r = 0, g = 0, b = 0] = small.data.subarray(at, at + 3);
    camera.push(0.25 * fromHalf(r) + 0.6 * fromHalf(g) + 0.15 * fromHalf(b));
  }
  const finished: Array<number> = [];
  for (let at = 0; at < jpeg.length; at += 4) {
    finished.push((0.2126 * (jpeg[at] ?? 0) + 0.7152 * (jpeg[at + 1] ?? 0) + 0.0722 * (jpeg[at + 2] ?? 0)) / 255);
  }
  camera.sort((a, b) => a - b);
  finished.sort((a, b) => a - b);
  const quantiles = [0.35, 0.45, 0.55, 0.65];
  const stops = quantiles.map((q) => {
    const from = camera[Math.floor(q * camera.length)] ?? 0;
    const to = greys(finished[Math.floor(q * finished.length)] ?? 0);
    return Math.log2(Math.max(to, 1e-4) / Math.max(from, 1e-4));
  });
  const mean = stops.reduce((sum, value) => sum + value, 0) / stops.length;
  return 2 ** Math.min(3, Math.max(-3, mean));
}

const CELLS = 12;

/**
 * 現像した写真のうち、カメラの JPEG と明るさが食いちがう場所の割合。
 * センサーの記録が途中で壊れていても LibRaw は失敗を返さないので、これで見分ける
 */
export function mismatch(small: RawPixels, jpeg: ImageData, greys: (value: number) => number): number {
  const cells = (width: number, height: number, luma: (at: number) => number) =>
    Array.from({ length: CELLS * CELLS }, (_, cell) => {
      const [column, row] = [cell % CELLS, Math.floor(cell / CELLS)];
      const [left, right] = [column, column + 1].map((i) => Math.floor((i * width) / CELLS)) as [number, number];
      const [top, bottom] = [row, row + 1].map((i) => Math.floor((i * height) / CELLS)) as [number, number];
      let sum = 0;
      for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
          sum += luma((y * width + x) * 4);
        }
      }
      return sum / Math.max(1, (right - left) * (bottom - top));
    });
  const raw = small.data;
  const seen = cells(
    small.width,
    small.height,
    (at) => 0.25 * fromHalf(raw[at] ?? 0) + 0.6 * fromHalf(raw[at + 1] ?? 0) + 0.15 * fromHalf(raw[at + 2] ?? 0),
  );
  const { data } = jpeg;
  const linear = Float64Array.from({ length: 256 }, (_, value) => greys(value / 255));
  const expected = cells(
    jpeg.width,
    jpeg.height,
    (at) =>
      0.2126 * (linear[data[at] ?? 0] ?? 0) +
      0.7152 * (linear[data[at + 1] ?? 0] ?? 0) +
      0.0722 * (linear[data[at + 2] ?? 0] ?? 0),
  );
  // 暗い場所の差は、ノイズと階調の違いで大きく出るので底上げする
  const stops = seen.map((value, i) => Math.log2((value + 0.004) / ((expected[i] ?? 0) + 0.004)));
  const middle = stops.toSorted((a, b) => a - b)[stops.length >> 1] ?? 0;
  return stops.filter((stop) => Math.abs(stop - middle) > 2).length / stops.length;
}

export function brighten(pixels: RawPixels, gain: number): void {
  const table = Uint16Array.from({ length: 0x80_00 }, (_, bits) => toHalf(fromHalf(bits) * gain));
  const { data } = pixels;
  for (let at = 0; at < data.length; at++) {
    if (at % 4 !== 3) {
      data[at] = table[data[at] ?? 0] ?? 0;
    }
  }
}
