/** フィルムシミュレーション。並びはカメラの番号（1〜20）で、色の表の並び（0〜19）とも一致する */
export const SIMS = [
  "provia",
  "velvia",
  "astia",
  "pro-neg-hi",
  "pro-neg-std",
  "monochrome",
  "monochrome-ye",
  "monochrome-r",
  "monochrome-g",
  "sepia",
  "classic-chrome",
  "acros",
  "acros-ye",
  "acros-r",
  "acros-g",
  "eterna",
  "classic-neg",
  "eterna-bleach-bypass",
  "nostalgic-neg",
  "reala-ace",
] as const;
export type Sim = (typeof SIMS)[number];

export const FILTERS = ["none", "ye", "r", "g"] as const;
export type Filter = (typeof FILTERS)[number];

export const WHITE_BALANCES = [
  "auto-white",
  "auto",
  "auto-ambience",
  "daylight",
  "shade",
  "fluorescent-1",
  "fluorescent-2",
  "fluorescent-3",
  "incandescent",
  "underwater",
  "kelvin",
  "custom-1",
  "custom-2",
  "custom-3",
] as const;
export type WhiteBalance = (typeof WHITE_BALANCES)[number];

export const GRAINS = ["off", "weak-small", "strong-small", "weak-large", "strong-large"] as const;
export type Grain = (typeof GRAINS)[number];

export const LEVELS = ["off", "weak", "strong"] as const;
export type Level = (typeof LEVELS)[number];

export const DYNAMIC_RANGES = ["auto", "100", "200", "400"] as const;
export type DynamicRange = (typeof DYNAMIC_RANGES)[number];

export const PRIORITIES = ["off", "weak", "strong", "auto"] as const;
export type Priority = (typeof PRIORITIES)[number];

export interface Settings {
  sim: Sim;
  wb: WhiteBalance;
  /** 色温度（K）。wb が kelvin のときだけ働く */
  kelvin: number;
  shiftR: number;
  shiftB: number;
  dr: DynamicRange;
  priority: Priority;
  highlight: number;
  shadow: number;
  color: number;
  /** モノクロームカラー。ACROS とモノクロの色みを変える */
  monoWarm: number;
  monoMagenta: number;
  chrome: Level;
  chromeBlue: Level;
  clarity: number;
  sharpness: number;
  noise: number;
  grain: Grain;
  skin: Level;
}

export const DEFAULTS: Readonly<Settings> = {
  sim: "provia",
  wb: "auto",
  kelvin: 5600,
  shiftR: 0,
  shiftB: 0,
  dr: "100",
  priority: "off",
  highlight: 0,
  shadow: 0,
  color: 0,
  monoWarm: 0,
  monoMagenta: 0,
  chrome: "off",
  chromeBlue: "off",
  clarity: 0,
  sharpness: 0,
  noise: 0,
  grain: "off",
  skin: "off",
};

export interface Range {
  min: number;
  max: number;
  step: number;
}
/** カメラが受けつける数値の範囲 */
export const RANGES = {
  kelvin: { min: 2500, max: 10_000, step: 10 },
  shiftR: { min: -9, max: 9, step: 1 },
  shiftB: { min: -9, max: 9, step: 1 },
  highlight: { min: -2, max: 4, step: 0.5 },
  shadow: { min: -2, max: 4, step: 0.5 },
  color: { min: -4, max: 4, step: 1 },
  monoWarm: { min: -18, max: 18, step: 1 },
  monoMagenta: { min: -18, max: 18, step: 1 },
  clarity: { min: -5, max: 5, step: 1 },
  sharpness: { min: -4, max: 4, step: 1 },
  noise: { min: -4, max: 4, step: 1 },
} as const satisfies Partial<Record<keyof Settings, Range>>;
export type NumericKey = keyof typeof RANGES;

export const CHOICES = {
  sim: SIMS,
  wb: WHITE_BALANCES,
  dr: DYNAMIC_RANGES,
  priority: PRIORITIES,
  chrome: LEVELS,
  chromeBlue: LEVELS,
  grain: GRAINS,
  skin: LEVELS,
} as const satisfies Partial<Record<keyof Settings, ReadonlyArray<string>>>;
export type ChoiceKey = keyof typeof CHOICES;

export const SETTING_KEYS = Object.keys(DEFAULTS) as Array<keyof Settings>;

export function isMono(sim: Sim): boolean {
  return sim === "sepia" || sim.startsWith("monochrome") || sim.startsWith("acros");
}

/** ACROS とモノクロは、フィルターを除いた名前とフィルターに分けて扱う */
export function splitSim(sim: Sim): { base: Sim; filter: Filter } | null {
  const found = /^(acros|monochrome)(?:-(ye|r|g))?$/.exec(sim);
  if (!found) {
    return null;
  }
  return { base: found[1] as Sim, filter: (found[2] ?? "none") as Filter };
}

export function joinSim(base: Sim, filter: Filter): Sim {
  return (filter === "none" ? base : `${base}-${filter}`) as Sim;
}

/** カメラの中でほかの設定に止められている設定かどうか */
export function isInactive(settings: Settings, key: keyof Settings): boolean {
  if (key === "kelvin") {
    return settings.wb !== "kelvin";
  }
  if (key === "dr" || key === "highlight" || key === "shadow") {
    return settings.priority !== "off";
  }
  if (key === "color" || key === "chrome" || key === "chromeBlue") {
    return isMono(settings.sim);
  }
  if (key === "monoWarm" || key === "monoMagenta") {
    return splitSim(settings.sim) === null;
  }
  return false;
}

export function sameSettings(a: Settings, b: Settings): boolean {
  return SETTING_KEYS.every((key) => a[key] === b[key] || (isInactive(a, key) && isInactive(b, key)));
}

export function clampStep(value: number, { min, max, step }: Range): number {
  return Math.min(max, Math.max(min, Math.round(value / step) * step));
}
