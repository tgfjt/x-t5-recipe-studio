import { SIMS } from "../recipe/settings.ts";

/** 一辺の格子点の数 */
export const GRID = 33;
export const CELLS = GRID ** 3;

/** 測定された色の表。[フィルムシミュレーション][B][G][R][RGB] の順に 16bit で並ぶ */
export type FilmTables = Uint16Array;

export interface Film {
  tables: FilmTables;
  /** PROVIA/スタンダードの逆引き */
  inverse: Uint16Array;
}

async function loadWords(url: string, count: number): Promise<Uint16Array> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url}: HTTP ${response.status}`);
  }
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength !== count * 2) {
    throw new Error(`${url}: unexpected size`);
  }
  return new Uint16Array(bytes);
}

export async function loadInverse(): Promise<Uint16Array> {
  return loadWords("/film/provia-inverse.bin", CELLS * 3);
}

export async function loadFilm(): Promise<Film> {
  const [tables, inverse] = await Promise.all([loadWords("/film/x100vi.bin", SIMS.length * CELLS * 3), loadInverse()]);
  return { tables, inverse };
}

export function filmTable(tables: FilmTables, index: number): Uint16Array {
  return tables.subarray(index * CELLS * 3, (index + 1) * CELLS * 3);
}

/** 表を引く。位置は 0〜1 のガンマ 2.2 の値 */
export function sample(table: ArrayLike<number>, r: number, g: number, b: number, out: Float64Array): void {
  const top = GRID - 1;
  const x = Math.min(top, Math.max(0, r * top));
  const y = Math.min(top, Math.max(0, g * top));
  const z = Math.min(top, Math.max(0, b * top));
  const xi = Math.min(top - 1, Math.floor(x));
  const yi = Math.min(top - 1, Math.floor(y));
  const zi = Math.min(top - 1, Math.floor(z));
  const fx = x - xi;
  const fy = y - yi;
  const fz = z - zi;
  out.fill(0);
  for (let corner = 0; corner < 8; corner++) {
    const dx = corner & 1;
    const dy = (corner >> 1) & 1;
    const dz = corner >> 2;
    const weight = (dx ? fx : 1 - fx) * (dy ? fy : 1 - fy) * (dz ? fz : 1 - fz);
    if (weight === 0) {
      continue;
    }
    const at = ((zi + dz) * GRID * GRID + (yi + dy) * GRID + xi + dx) * 3;
    for (let k = 0; k < 3; k++) {
      out[k] = (out[k] ?? 0) + weight * ((table[at + k] ?? 0) / 65_535);
    }
  }
}

/**
 * 表の逆引き。仕上がりの色（sRGB）から、その色になるカメラRGB（ガンマ 2.2）を求める。
 * 表が届かない色は、いちばん近い色に落ちつく。scripts/build-inverse.ts が一度だけ計算してファイルにする。
 */
export function invert(table: ArrayLike<number>): Uint16Array {
  const result = new Uint16Array(CELLS * 3);
  const here = new Float64Array(3);
  const near = new Float64Array(3);
  let at = 0;
  for (let b = 0; b < GRID; b++) {
    for (let g = 0; g < GRID; g++) {
      for (let r = 0; r < GRID; r++) {
        const goal = [r / (GRID - 1), g / (GRID - 1), b / (GRID - 1)] as const;
        for (const value of solve(table, goal, here, near)) {
          result[at++] = Math.round(value * 65_535);
        }
      }
    }
  }
  return result;
}

type Triple = [number, number, number];

/** レーベンバーグ・マーカート法。灰色から出発し、誤差が減る一歩だけを進む */
function solve(table: ArrayLike<number>, goal: Readonly<Triple>, here: Float64Array, near: Float64Array): Triple {
  const errorAt = (x: Triple, into: Float64Array) => {
    sample(table, x[0], x[1], x[2], into);
    return goal.reduce((sum, value, k) => sum + (value - (into[k] ?? 0)) ** 2, 0);
  };
  const middle = (goal[0] + goal[1] + goal[2]) / 3;
  let x: Triple = [middle, middle, middle];
  let error = errorAt(x, here);
  let damping = 0.01;
  for (let step = 0; step < 60 && error > 1e-9; step++) {
    const h = 1 / 64;
    const slopes: Array<Triple> = [0, 1, 2].map((k) => {
      const side = (x[k as 0 | 1 | 2] ?? 0) + h > 1 ? -h : h;
      const moved: Triple = [...x];
      moved[k as 0 | 1 | 2] += side;
      errorAt(moved, near);
      return [0, 1, 2].map((c) => ((near[c] ?? 0) - (here[c] ?? 0)) / side) as Triple;
    });
    const dot = (a: Readonly<Triple>, c: Readonly<Triple>) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    const miss = goal.map((value, k) => value - (here[k] ?? 0)) as Triple;
    const [u, v, w] = slopes as [Triple, Triple, Triple];
    // わずかに灰色へ引きもどし、届かない色でも隣どうしの答えがばらつかないようにする
    const pull = 1e-4;
    const [p, q, s] = [dot(u, miss), dot(v, miss), dot(w, miss)].map(
      (value, k) => value + pull * (middle - (x[k as 0 | 1 | 2] ?? 0)),
    ) as Triple;
    const a = dot(u, u) + damping + pull;
    const d = dot(v, v) + damping + pull;
    const f = dot(w, w) + damping + pull;
    const m = dot(u, v);
    const n = dot(u, w);
    const o = dot(v, w);
    const det = a * (d * f - o * o) - m * (m * f - o * n) + n * (m * o - d * n);
    const move: Triple = [
      (p * (d * f - o * o) - m * (q * f - o * s) + n * (q * o - d * s)) / det,
      (a * (q * f - o * s) - p * (m * f - o * n) + n * (m * s - q * n)) / det,
      (a * (d * s - q * o) - m * (m * s - q * n) + p * (m * o - d * n)) / det,
    ];
    const next = x.map((value, k) => Math.min(1, Math.max(0, value + (move[k] ?? 0)))) as Triple;
    const nextError = errorAt(next, near);
    if (nextError < error) {
      const gain = error - nextError;
      x = next;
      error = nextError;
      here.set(near);
      damping = Math.max(damping / 4, 1e-6);
      if (gain < 1e-9) {
        break;
      }
    } else {
      damping *= 6;
      if (damping > 1e4) {
        break;
      }
    }
  }
  return x;
}
