import { SIMS, isMono, splitSim } from "../recipe/settings.ts";
import type { Settings, WhiteBalance } from "../recipe/settings.ts";

/** シェーダーに渡す値。フィルムシミュレーションの表のほかは、効きかたの見立て（推定）で決めている */
export interface Look {
  film: number;
  gain: [number, number, number];
  range: [number, number];
  tone: [number, number];
  lift: number;
  saturation: number;
  chrome: [number, number];
  clarity: number;
  sharpness: number;
  grain: [number, number];
  mono: boolean;
  /** モノクロの R・G・B に掛ける指数。黒と白は動かさない */
  tint: [number, number, number];
}

/** 写真では確かめられない設定。値はカメラへ送るが、プレビューは変わらない */
export const NOT_PREVIEWED: ReadonlySet<keyof Settings> = new Set(["noise", "skin"]);

/** 画素の細かさでしか見えない設定。試し焼きは拡大して同じ場所をくりかえす */
export const NEEDS_CLOSE_UP: ReadonlySet<keyof Settings> = new Set(["grain", "sharpness"]);

/** 効きめが出る明るさ。同じ場所で比べるとき、この明るさのある場所を選ぶ */
export type Tone = "bright" | "dark";
export const TONE_OF: Partial<Record<keyof Settings, Tone>> = {
  dr: "bright",
  highlight: "bright",
  shadow: "dark",
};

/** X-T5 の XYZ → カメラRGB（LibRaw、D65） */
const XYZ_TO_CAMERA = [
  [1.1809, -0.5358, -0.1141],
  [-0.4248, 1.2164, 0.2343],
  [-0.0514, 0.1097, 0.5848],
] as const;

/** 昼光軌跡（CIE） */
function daylight(t: number): [number, number] {
  const x =
    t <= 7000
      ? -4.607e9 / t ** 3 + 2.9678e6 / t ** 2 + 0.09911e3 / t + 0.244063
      : -2.0064e9 / t ** 3 + 1.9018e6 / t ** 2 + 0.24748e3 / t + 0.23704;
  return [x, -3 * x * x + 2.87 * x - 0.275];
}

/** 黒体軌跡（Kim ほかの近似） */
function blackbody(t: number): [number, number] {
  if (t >= 4000) {
    const x = -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.24039;
    return [x, 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483];
  }
  const x = -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.17991;
  return [
    x,
    t >= 2222
      ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
      : -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683,
  ];
}

/** 色温度の白を、カメラRGB（G を 1 とした比）で表す */
export function neutral(kelvin: number): [number, number, number] {
  const t = Math.min(25_000, Math.max(1700, kelvin));
  // 4000K までは黒体、5500K からは昼光。間は、2 つの軌跡のずれで色が後戻りしないようにつなぐ
  const share = Math.min(1, Math.max(0, (t - 4000) / 1500));
  const [bx, by] = blackbody(t);
  const [dx, dy] = daylight(Math.max(4000, t));
  const x = bx + (dx - bx) * share;
  const y = by + (dy - by) * share;
  const xyz = [x / y, 1, (1 - x - y) / y] as const;
  const [r, g, b] = XYZ_TO_CAMERA.map((row) => row[0] * xyz[0] + row[1] * xyz[1] + row[2] * xyz[2]) as [
    number,
    number,
    number,
  ];
  return [r / g, 1, b / g];
}

const PRESET_KELVIN: Partial<Record<WhiteBalance, number>> = {
  daylight: 5200,
  shade: 7300,
  "fluorescent-1": 6300,
  "fluorescent-2": 4900,
  "fluorescent-3": 4100,
  incandescent: 3000,
  underwater: 9500,
};

/** 撮影時の自動ホワイトバランスで白がそろっている写真に、別のホワイトバランスを当てたときの倍率 */
export function whiteBalanceGain(settings: Settings, sceneKelvin: number): [number, number, number] {
  let gain: [number, number, number] = [1, 1, 1];
  const kelvin = settings.wb === "kelvin" ? settings.kelvin : PRESET_KELVIN[settings.wb];
  if (kelvin !== undefined) {
    const scene = neutral(sceneKelvin);
    const set = neutral(kelvin);
    gain = [scene[0] / set[0], 1, scene[2] / set[2]];
  } else if (settings.wb === "auto-ambience" || settings.wb === "auto-white") {
    // 電球の光が残る度合いの差。昼の光ではほとんど変わらない
    const warmth = Math.min(1, Math.max(0, (5000 - sceneKelvin) / 2200));
    const direction = settings.wb === "auto-ambience" ? 1 : -0.4;
    gain = [2 ** (0.16 * warmth * direction), 1, 2 ** (-0.3 * warmth * direction)];
  }
  gain[0] *= 2 ** (0.045 * settings.shiftR);
  gain[2] *= 2 ** (0.045 * settings.shiftB);
  // 明るさを保つ
  const luma = 0.25 * gain[0] + 0.6 * gain[1] + 0.15 * gain[2];
  return [gain[0] / luma, gain[1] / luma, gain[2] / luma];
}

/** モノクロームカラー。WC は＋で赤みと黄み、MG は＋でマゼンタを足す */
function tintOf({ monoWarm: warm, monoMagenta: magenta }: Settings): [number, number, number] {
  return [2 ** (-0.012 * warm - 0.006 * magenta), 2 ** (0.01 * magenta), 2 ** (0.018 * warm - 0.006 * magenta)];
}

const PRIORITY_LOOK = {
  weak: { range: [0.32, 2], tone: [0.94, 0.94], lift: 0.12 },
  strong: { range: [0.2, 4], tone: [0.86, 0.86], lift: 0.28 },
} as const;
const RANGE_LOOK = { auto: [1, 1.0001], "100": [1, 1.0001], "200": [0.32, 2], "400": [0.2, 4] } as const;
const AMOUNT = { off: 0, weak: 0.5, strong: 1 } as const;

export function lookOf(settings: Settings, sceneKelvin: number): Look {
  const priority =
    settings.priority === "off" ? null : PRIORITY_LOOK[settings.priority === "strong" ? "strong" : "weak"];
  const strength = settings.grain.startsWith("weak") ? 0.05 : 0.1;
  const size = settings.grain.endsWith("small") ? 2.2 : 3.8;
  return {
    film: SIMS.indexOf(settings.sim),
    gain: whiteBalanceGain(settings, sceneKelvin),
    range: [...(priority?.range ?? RANGE_LOOK[settings.dr])],
    tone: priority ? [...priority.tone] : [2 ** (0.17 * settings.highlight), 2 ** (0.17 * settings.shadow)],
    lift: priority?.lift ?? 0,
    saturation: 1 + 0.075 * settings.color,
    chrome: [0.22 * AMOUNT[settings.chrome], 0.2 * AMOUNT[settings.chromeBlue]],
    clarity: 0.07 * settings.clarity,
    // −1 でまわりの平均と同じになる。それより下げると縁の明暗が逆になる
    sharpness: (settings.sharpness > 0 ? 0.42 : 0.24) * settings.sharpness,
    grain: settings.grain === "off" ? [0, 1] : [strength, size],
    mono: isMono(settings.sim),
    tint: splitSim(settings.sim) ? tintOf(settings) : [1, 1, 1],
  };
}
