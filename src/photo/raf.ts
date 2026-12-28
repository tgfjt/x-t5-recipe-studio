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

/** G を 1 としたときの、R と B の倍率 */
type Multipliers = [number, number];

/** センサーの記録にある、ホワイトバランスの倍率の番号。値は ExifTool の公開資料による */
const FUJI_IFD = 0xf0_00;
const LEVELS_AUTO = 0xf0_0d;

/**
 * 撮影時にカメラが求めた、AUTO のホワイトバランスの倍率。
 * ホワイトバランスを固定して撮った RAF でも、AUTO ならどう写ったかが分かる
 */
export function autoWhiteBalance(bytes: Uint8Array<ArrayBuffer>): Multipliers | null {
  const file = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = file.getUint32(0x64);
  if (start + 8 > bytes.length || file.getUint32(start) !== 0x49_49_2a_00) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, bytes.byteLength - start);
  const find = (directory: number, tag: number): number | null => {
    const count = directory + 2 <= view.byteLength ? view.getUint16(directory, true) : 0;
    for (let i = 0; i < count && directory + 14 + i * 12 <= view.byteLength; i++) {
      const at = directory + 2 + i * 12;
      if (view.getUint16(at, true) === tag) {
        return view.getUint32(at + 8, true);
      }
    }
    return null;
  };
  const inner = find(view.getUint32(4, true), FUJI_IFD);
  const at = inner === null ? null : find(inner, LEVELS_AUTO);
  if (at === null || at + 12 > view.byteLength) {
    return null;
  }
  // G、R、B の順に入っている
  const [g = 0, r = 0, b = 0] = [0, 4, 8].map((step) => view.getUint32(at + step, true));
  const found = multipliers([r, g, b]);
  return found?.every((value) => value > 0.2 && value < 10) ? found : null;
}

export interface DecodedRaf {
  pixels: RawPixels;
  /** 写真に当てたホワイトバランスの倍率 */
  whiteBalance: Multipliers | null;
  /** 当てた倍率を、撮影時の設定の倍率に直す比 */
  toShot: Multipliers;
}

/** ホワイトバランスだけを当てたリニアのカメラRGBにする。撮影時の設定によらず、AUTO の倍率を当てる */
export async function decodeRaf(bytes: Uint8Array<ArrayBuffer>, limit: number): Promise<DecodedRaf> {
  const auto = autoWhiteBalance(bytes);
  const raw = new LibRaw();
  try {
    await raw.open(bytes, {
      outputBps: 16,
      outputColor: 0,
      // 型は 2 つだが、LibRaw は 6 つそろわないと既定のガンマをかける
      gamm: [1, 1, 0, 0, 0, 0] as unknown as [number, number],
      noAutoBright: true,
      useCameraWb: auto === null,
      userMul: auto && [auto[0], 1, auto[1], 1],
      userQual: 0,
      halfSize: false,
      highlight: 0,
      adjustMaximumThr: 0,
    });
    const meta = (await raw.metadata(true)) as unknown as { color_data?: { cam_mul?: Array<number> } };
    const image = (await raw.imageData()) as { width: number; height: number; colors: number; data: Uint16Array };
    const shot = multipliers(meta.color_data?.cam_mul);
    return {
      pixels: reduce(image, limit),
      whiteBalance: auto ?? shot,
      toShot: auto && shot ? [shot[0] / auto[0], shot[1] / auto[1]] : [1, 1],
    };
  } catch (error) {
    throw new PhotoError("broken", { cause: error });
  } finally {
    raw.dispose();
  }
}

function multipliers(values: Array<number> | undefined): Multipliers | null {
  const [r, g, b] = values ?? [];
  return r && g && b ? [r / g, b / g] : null;
}

/** カメラの JPEG と比べられるように、撮影時のホワイトバランスに直した写しを作る */
export function asShot(pixels: RawPixels, [r, b]: Multipliers): RawPixels {
  if (r === 1 && b === 1) {
    return pixels;
  }
  const by = [r, 1, b, 1];
  return { ...pixels, data: pixels.data.map((value, i) => toHalf(fromHalf(value) * (by[i % 4] ?? 1))) };
}

/** 縮めたあとの 1 画素が、元のどの画素をどれだけ含むか。境目の画素は、重なる長さで分ける */
function overlaps(from: number, to: number): Array<Array<[at: number, weight: number]>> {
  const span = from / to;
  return Array.from({ length: to }, (_, i) => {
    const [start, end] = [i * span, Math.min(from, (i + 1) * span)];
    const first = Math.floor(start);
    return Array.from({ length: Math.ceil(end - 1e-9) - first }, (_, k): [number, number] => {
      const at = first + k;
      return [at, (Math.min(end, at + 1) - Math.max(start, at)) / span];
    });
  });
}

/** 長辺が limit に収まるまで、面積平均で縮める */
export function reduce(
  image: { width: number; height: number; colors: number; data: Uint16Array },
  limit: number,
): RawPixels {
  const { width: w, height: h, colors, data: from } = image;
  const ratio = Math.min(1, limit / Math.max(w, h));
  const width = Math.round(w * ratio);
  const height = Math.round(h * ratio);
  const data = new Uint16Array(width * height * 4);
  const one = toHalf(1);
  // 画素の数だけ繰り返すので、横の重なりは平らな配列にしておく
  const across = overlaps(w, width);
  const starts = Uint32Array.from(across, (cells) => (cells[0]?.[0] ?? 0) * colors);
  const reach = Math.max(...across.map((cells) => cells.length));
  const weights = new Float32Array(width * reach);
  across.forEach((cells, x) => cells.forEach(([, weight], k) => (weights[x * reach + k] = weight)));
  const line = new Float64Array(width * 3);
  overlaps(h, height).forEach((rows, y) => {
    line.fill(0);
    for (const [v, tall] of rows) {
      const row = v * w * colors;
      for (let x = 0; x < width; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        let at = row + (starts[x] ?? 0);
        for (let k = x * reach, end = k + reach; k < end; k++, at += colors) {
          const weight = weights[k] ?? 0;
          if (weight === 0) {
            break;
          }
          r += (from[at] ?? 0) * weight;
          g += (from[at + 1] ?? 0) * weight;
          b += (from[at + 2] ?? 0) * weight;
        }
        line[x * 3] = (line[x * 3] ?? 0) + r * tall;
        line[x * 3 + 1] = (line[x * 3 + 1] ?? 0) + g * tall;
        line[x * 3 + 2] = (line[x * 3 + 2] ?? 0) + b * tall;
      }
    }
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        data[to + c] = toHalf((line[x * 3 + c] ?? 0) / 65_535);
      }
      data[to + 3] = one;
    }
  });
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

const COLUMNS = 12;
const ROWS = 48;
/** 上下に何段ずつを、まわりと見なすか */
const AROUND = 8;

/**
 * 現像した写真に、カメラの JPEG と明るさが大きく食いちがう場所があるか。
 * センサーの記録が途中で壊れていても LibRaw は失敗を返さないので、これで見分ける。
 * 記録は上から順に入っているので、壊れると横の帯になる。
 * 全体の割合のほかに、まわりの段から急に外れる段がないかも見る
 */
export function isDamaged(
  small: RawPixels,
  jpeg: Pick<ImageData, "width" | "height" | "data">,
  greys: (value: number) => number,
): boolean {
  const cells = (width: number, height: number, luma: (at: number) => number) =>
    Array.from({ length: COLUMNS * ROWS }, (_, cell) => {
      const [column, row] = [cell % COLUMNS, Math.floor(cell / COLUMNS)];
      const [left, right] = [column, column + 1].map((i) => Math.floor((i * width) / COLUMNS)) as [number, number];
      const [top, bottom] = [row, row + 1].map((i) => Math.floor((i * height) / ROWS)) as [number, number];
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
  const whole = median(stops);
  const wrong = stops.filter((stop) => Math.abs(stop - whole) > 2);
  // 空と地面の境のように、上下で差がずれるだけなら、まわりの段の過半は自分と同じ側にある
  const rows = Array.from({ length: ROWS }, (_, row) => median(stops.slice(row * COLUMNS, (row + 1) * COLUMNS)));
  const isBand = (stop: number, row: number) =>
    Math.abs(stop - median(rows.slice(Math.max(0, row - AROUND), row + AROUND + 1))) > 1;
  return wrong.length / stops.length > 0.04 || rows.some(isBand);
}

const median = (values: ReadonlyArray<number>) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** 白とびへ近づけはじめる明るさ（センサーが記録できる上限を 1 とする） */
const KNEE = 0.6;

/** 明るさをそろえる。暗くするときも、センサーの上限まで記録された白は白のまま残す */
export function brighten({ data }: RawPixels, gain: number): void {
  const linear = Float32Array.from({ length: 0x80_00 }, (_, bits) => fromHalf(bits));
  const table = Uint16Array.from(linear, (value) => toHalf(value * gain));
  for (let at = 0; at < data.length; at += 4) {
    const r = data[at] ?? 0;
    const g = data[at + 1] ?? 0;
    const b = data[at + 2] ?? 0;
    // 色のついた明るい所の色を変えないように、3 色に共通する分だけを持ちあげる
    const white = Math.min(1, linear[Math.min(r, g, b)] ?? 0);
    if (gain < 1 && white > KNEE) {
      const lift = (1 - gain) * ((white - KNEE) / (1 - KNEE)) ** 2;
      data[at] = toHalf((linear[r] ?? 0) * gain + lift);
      data[at + 1] = toHalf((linear[g] ?? 0) * gain + lift);
      data[at + 2] = toHalf((linear[b] ?? 0) * gain + lift);
    } else {
      data[at] = table[r] ?? 0;
      data[at + 1] = table[g] ?? 0;
      data[at + 2] = table[b] ?? 0;
    }
  }
}
