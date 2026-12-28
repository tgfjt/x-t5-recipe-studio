import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vite-plus/test";
import { CELLS, filmTable, sample } from "../src/engine/film.ts";
import { DEVELOP } from "../src/engine/shaders.ts";
import { lookOf, neutral, whiteBalanceGain } from "../src/engine/look.ts";
import { fromHalf, toHalf } from "../src/photo/pixels.ts";
import { brighten, isDamaged, reduce } from "../src/photo/raf.ts";
import { DEFAULTS, SIMS } from "../src/recipe/settings.ts";
import type { Settings } from "../src/recipe/settings.ts";

/** シェーダーの中の関数を、割り算や累乗を規格どおりに計算する JavaScript として動かす。GPU では、0 で割った結果が決まっていない */
function fromShader(name: string, uniforms: Record<string, unknown> = {}): (...args: Array<number>) => number {
  const [, params = "", body = ""] = new RegExp(`float ${name}\\((.*?)\\) \\{\\n(.*?)\\n\\}`, "s").exec(DEVELOP) ?? [];
  const helpers = {
    ...uniforms,
    min: Math.min,
    max: Math.max,
    // GLSL では、負の数の累乗の結果は決まっていない
    pow: (x: number, y: number) => (x < 0 ? Number.NaN : x ** y),
    mix: (a: number, b: number, t: number) => a * (1 - t) + b * t,
    smoothstep: (a: number, b: number, x: number) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    },
  };
  const code = body.replaceAll("float ", "let ");
  const make = new Function(...Object.keys(helpers), `return (${params.replaceAll("float ", "")}) => {${code}}`) as (
    ...values: Array<unknown>
  ) => (...args: Array<number>) => number;
  return make(...Object.values(helpers));
}

describe("現像の計算", () => {
  const ranges = [
    { dr: "auto" },
    { dr: "100" },
    { dr: "200" },
    { dr: "400" },
    { priority: "weak" },
    { priority: "strong" },
  ];
  it.each(ranges)("白飛びした画素も、0 で割らずに 1 までに収める: %o", (change) => {
    const [start = 0, limit = 0] = lookOf({ ...DEFAULTS, ...change } as Settings, 5300).range;
    const shoulder = fromShader("shoulder");
    const lights = Array.from({ length: 401 }, (_, i) => i / 100);
    const seen = lights.map((light) => shoulder(light, start, limit));
    expect(seen.every((light) => light >= 0 && light <= 1 + 1e-9)).toBe(true);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    expect(seen.at(-1)).toBeCloseTo(1, 6);
  });

  it("明るさが丸めの誤差で 1 をわずかに超えても、階調の計算が壊れない", () => {
    for (const tone of [0.5, 1, 2]) {
      const curve = fromShader("tone", { u_tone: { x: tone, y: tone } });
      expect(curve(1 + 1e-6)).toBeCloseTo(1, 3);
      expect(curve(0)).toBeCloseTo(0, 6);
    }
  });
});

async function table(path: string): Promise<Uint16Array> {
  const bytes = await readFile(path);
  return new Uint16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

describe("フィルムシミュレーションの表", () => {
  it("20 種類すべての表があり、暗いところから明るいところへ明るくなる", async () => {
    const tables = await table("public/film/x100vi.bin");
    expect(tables).toHaveLength(SIMS.length * CELLS * 3);
    const out = new Float64Array(3);
    const luma = (index: number, v: number) => {
      sample(filmTable(tables, index), v, v, v, out);
      return 0.2126 * (out[0] ?? 0) + 0.7152 * (out[1] ?? 0) + 0.0722 * (out[2] ?? 0);
    };
    for (const [i, sim] of SIMS.entries()) {
      const grays = [0, 0.2, 0.4, 0.6, 0.8, 1].map((v) => luma(i, v));
      expect(grays, sim).toEqual(grays.toSorted((a, b) => a - b));
      expect((grays[5] ?? 0) - (grays[0] ?? 0), sim).toBeGreaterThan(0.3);
    }
  });

  it("モノクロの表は色を出さず、カラーの表どうしは同じ色を返さない", async () => {
    const tables = await table("public/film/x100vi.bin");
    const out = new Float64Array(3);
    const colors = SIMS.map((sim, i) => {
      sample(filmTable(tables, i), 0.55, 0.35, 0.3, out);
      if (/^(acros|monochrome)/.test(sim)) {
        expect(Math.max(...out) - Math.min(...out), sim).toBeLessThan(0.02);
      }
      return [...out].map((v) => v.toFixed(3)).join();
    });
    expect(new Set(colors).size).toBe(SIMS.length);
  });

  it("JPEG の明るい所でも、逆変換して現像しなおすと元の色に戻り、隣の明るさと色が飛ばない", async () => {
    const provia = filmTable(await table("public/film/x100vi.bin"), SIMS.indexOf("provia"));
    const inverse = await table("public/film/provia-inverse.bin");
    const [x, seen] = [new Float64Array(3), new Float64Array(3)];
    // shaders.ts の UNDEVELOP と同じ計算
    const undevelop = (goal: Array<number>) => {
      let aim = goal;
      const look = () => sample(inverse, aim[0] ?? 0, aim[1] ?? 0, aim[2] ?? 0, x);
      look();
      for (let i = 0; i < 3; i++) {
        sample(provia, x[0] ?? 0, x[1] ?? 0, x[2] ?? 0, seen);
        aim = aim.map((v, k) => Math.min(1, Math.max(0, v + 0.6 * ((goal[k] ?? 0) - (seen[k] ?? 0)))));
        look();
      }
      sample(provia, x[0] ?? 0, x[1] ?? 0, x[2] ?? 0, seen);
      return [...x];
    };
    const tints = {
      gray: [1, 1, 1],
      warm: [1, 0.96, 0.9],
      cool: [0.88, 0.95, 1],
      skin: [1, 0.8, 0.7],
      sky: [0.6, 0.8, 1],
      leaf: [0.6, 0.8, 0.4],
    };
    for (const [name, tint] of Object.entries(tints)) {
      let last = undevelop([0, 0, 0]);
      for (let level = 1; level < 256; level++) {
        const goal = tint.map((v) => (v * level) / 255);
        const now = undevelop(goal);
        for (let k = 0; k < 3; k++) {
          expect(Math.abs((seen[k] ?? 0) - (goal[k] ?? 0)) * 255, `${name} ${level}`).toBeLessThan(2);
          expect(Math.abs((now[k] ?? 0) - (last[k] ?? 0)), `${name} ${level}`).toBeLessThan(0.06);
        }
        last = now;
      }
    }
  });

  it("PROVIA の逆変換で灰色を往復すると、8 ビットで 2 段以内に戻る", async () => {
    const provia = filmTable(await table("public/film/x100vi.bin"), SIMS.indexOf("provia"));
    const inverse = await table("public/film/provia-inverse.bin");
    const back = new Float64Array(3);
    const again = new Float64Array(3);
    for (const v of [0.2, 0.35, 0.5, 0.65, 0.8]) {
      sample(inverse, v, v, v, back);
      sample(provia, back[0] ?? 0, back[1] ?? 0, back[2] ?? 0, again);
      for (const channel of again) {
        expect(Math.abs(channel - v)).toBeLessThan(2 / 255);
      }
    }
  });
});

describe("ホワイトバランス", () => {
  it("色温度を上げると暖かく、下げると冷たくなり、撮影時と同じなら変わらない", () => {
    const at = (kelvin: number) => whiteBalanceGain({ ...DEFAULTS, wb: "kelvin", kelvin }, 5300);
    const warm = at(7500);
    const cool = at(3200);
    expect(warm[0] / warm[2]).toBeGreaterThan(1.1);
    expect(cool[0] / cool[2]).toBeLessThan(0.9);
    for (const gain of at(5300)) expect(gain).toBeCloseTo(1, 6);
  });
  it("R と B のシフトは、それぞれの色だけを強める", () => {
    const red = whiteBalanceGain({ ...DEFAULTS, shiftR: 5 }, 5300);
    const blue = whiteBalanceGain({ ...DEFAULTS, shiftB: 5 }, 5300);
    expect(red[0]).toBeGreaterThan(red[1]);
    expect(red[1]).toBeCloseTo(red[2], 6);
    expect(blue[2]).toBeGreaterThan(blue[1]);
  });
  it("白の色は、色温度とともになめらかに変わる", () => {
    let last = neutral(2500);
    for (let kelvin = 2600; kelvin <= 10_000; kelvin += 100) {
      const now = neutral(kelvin);
      expect(now[0]).toBeLessThan(last[0]);
      expect(now[2]).toBeGreaterThan(last[2]);
      last = now;
    }
  });
});

describe("推定で描く設定", () => {
  it("強くするほど、値が同じ向きに動く", () => {
    const rising = (values: Array<number>) => values.every((v, i) => i === 0 || v > (values[i - 1] ?? v));
    const steps = [-2, -1, 0, 1, 2, 3, 4];
    expect(rising(steps.map((highlight) => lookOf({ ...DEFAULTS, highlight }, 5300).tone[0]))).toBe(true);
    expect(rising(steps.map((shadow) => lookOf({ ...DEFAULTS, shadow }, 5300).tone[1]))).toBe(true);
    expect(rising(steps.map((color) => lookOf({ ...DEFAULTS, color }, 5300).saturation))).toBe(true);
    expect(rising(steps.map((clarity) => lookOf({ ...DEFAULTS, clarity }, 5300).clarity))).toBe(true);
  });
  it("D レンジ優先を使うと、ダイナミックレンジとトーンの設定は効かない", () => {
    const a = lookOf({ ...DEFAULTS, priority: "strong", highlight: 4, shadow: 4, dr: "400" }, 5300);
    expect(a).toEqual(lookOf({ ...DEFAULTS, priority: "strong" }, 5300));
  });
});

describe("RAF", () => {
  const picture = (width: number, height: number, paint: (x: number, y: number) => number) => ({
    width,
    height,
    colors: 3,
    data: Uint16Array.from({ length: width * height * 3 }, (_, i) => {
      const at = Math.floor(i / 3);
      return Math.round(paint(at % width, Math.floor(at / width)) * 65_535);
    }),
  });

  it("端数の出る縮小でも、均一な写真は均一なまま、全体の平均も変えない", () => {
    const flat = reduce(
      picture(101, 67, () => 0.4),
      32,
    );
    expect([flat.width, flat.height]).toEqual([32, 21]);
    for (const [i, value] of flat.data.entries()) {
      expect(fromHalf(value)).toBeCloseTo(i % 4 === 3 ? 1 : 0.4, 3);
    }
    const slope = reduce(
      picture(101, 67, (x) => x / 101),
      32,
    );
    const greens = [...slope.data].flatMap((value, i) => (i % 4 === 1 ? [fromHalf(value)] : []));
    expect(greens.reduce((sum, value) => sum + value, 0) / greens.length).toBeCloseTo(50 / 101, 3);
  });

  it("暗くそろえても、白は白のまま、明るさの順も変えず、色のついた光の色も変えない", () => {
    const grays = Array.from({ length: 101 }, (_, i) => i / 100);
    const pixels = (values: Array<[number, number, number]>) => ({
      kind: "camera" as const,
      width: values.length,
      height: 1,
      data: Uint16Array.from(values.flatMap(([r, g, b]) => [r, g, b, 1].map(toHalf))),
    });
    const ramp = pixels(grays.map((value) => [value, value, value]));
    brighten(ramp, 0.475);
    const seen = grays.map((_, i) => fromHalf(ramp.data[i * 4] ?? 0));
    expect(seen.at(-1)).toBeCloseTo(1, 3);
    expect(seen[50]).toBeCloseTo(0.2375, 3);
    expect(seen).toEqual(seen.toSorted((a, b) => a - b));
    const blue = pixels([[0.2, 0.4, 1]]);
    brighten(blue, 0.475);
    expect([...blue.data.subarray(0, 3)].map(fromHalf)[2]).toBeCloseTo(0.475, 3);
  });

  it("明るさの大きく違う横の帯だけを、壊れたファイルとして見分ける", () => {
    const [width, height] = [120, 96];
    const luma = (x: number, y: number) => 0.1 + (0.6 * (x + y)) / (width + height);
    const raw = (change: (value: number, x: number, y: number) => number) => {
      const data = new Uint16Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        const [x, y] = [i % width, Math.floor(i / width)];
        data.fill(toHalf(change(luma(x, y), x, y)), i * 4, i * 4 + 4);
      }
      return { kind: "camera" as const, width, height, sourceWidth: width, data };
    };
    const jpeg = {
      width,
      height,
      data: Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => {
        const at = Math.floor(i / 4);
        return luma(at % width, Math.floor(at / width)) * 255;
      }),
    } as unknown as ImageData;
    const same = (value: number) => value;
    expect(
      isDamaged(
        raw((value) => value),
        jpeg,
        same,
      ),
    ).toBe(false);
    // 小さな範囲の白とびやゴーストは、壊れたとは見なさない
    expect(
      isDamaged(
        raw((value, x, y) => (x < 10 && y < 10 ? 0 : value)),
        jpeg,
        same,
      ),
    ).toBe(false);
    expect(
      isDamaged(
        raw((value, _, y) => (y >= 40 && y < 43 ? 0 : value)),
        jpeg,
        same,
      ),
    ).toBe(true);
  });
});
