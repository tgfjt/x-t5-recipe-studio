import { GRAINS, LEVELS, SIMS, isInactive, isMono, splitSim } from "../recipe/settings.ts";
import type { DynamicRange, Settings, WhiteBalance } from "../recipe/settings.ts";

/** X-T5 のカスタム登録（C1〜C7）を読み書きするプロパティ */
export const PROP = {
  mode: 0xd1_6e,
  slot: 0xd1_8c,
  name: 0xd1_8d,
  dr: 0xd1_90,
  priority: 0xd1_91,
  sim: 0xd1_92,
  /** モノクロームカラー。X-H2 での意味しか分かっていないので、読むだけで書かない */
  monoWarm: 0xd1_93,
  monoMagenta: 0xd1_94,
  grain: 0xd1_95,
  chrome: 0xd1_96,
  chromeBlue: 0xd1_97,
  skin: 0xd1_98,
  wb: 0xd1_99,
  shiftR: 0xd1_9a,
  shiftB: 0xd1_9b,
  kelvin: 0xd1_9c,
  highlight: 0xd1_9d,
  shadow: 0xd1_9e,
  color: 0xd1_9f,
  sharpness: 0xd1_a0,
  noise: 0xd1_a1,
  clarity: 0xd1_a2,
  /** レシピにはない撮影の設定。登録を書きかえた影響を受けていないかを見るために、読むだけで書かない */
  imageSize: 0xd1_8e,
  imageQuality: 0xd1_8f,
  lensModulation: 0xd1_a3,
  colorSpace: 0xd1_a4,
  /** カメラ内 RAW 現像の条件と、現像の開始 */
  rawProfile: 0xd1_85,
  rawStart: 0xd1_83,
} as const;

export type SettingProp = Exclude<keyof typeof PROP, "mode" | "slot" | "name" | "rawProfile" | "rawStart">;
/** カメラの中の数のまま持つ、1 つの登録の中身。読めなかったものは入れない */
export type SlotValues = Partial<Record<SettingProp, number>>;

export interface Slot {
  number: number;
  name: string;
  values: SlotValues;
}

export const SLOT_COUNT = 7;
/** 「USB RAW現像/設定保存読込」で接続しているときの値 */
export const RAW_CONVERSION_MODE = 6;
/** ダイナミックレンジ AUTO はこの値で読めるが、書きもどす値は X-T5 で確かめられていない */
export const DR_AUTO = 0xff_ff;

export const SETTING_PROPS = Object.keys(PROP).filter(
  (key): key is SettingProp => !["mode", "slot", "name", "rawProfile", "rawStart"].includes(key),
);

/** 使っていないときに読めないことがあるもの */
export const OPTIONAL_PROPS: ReadonlySet<SettingProp> = new Set([
  "kelvin",
  "monoWarm",
  "monoMagenta",
  "imageSize",
  "imageQuality",
  "lensModulation",
  "colorSpace",
]);
/** 読むだけの設定 */
export const READ_ONLY_PROPS: ReadonlySet<SettingProp> = new Set([
  "monoWarm",
  "monoMagenta",
  "imageSize",
  "imageQuality",
  "lensModulation",
  "colorSpace",
]);

const WB_CODES: Partial<Record<WhiteBalance, number>> = {
  auto: 0x00_02,
  "auto-white": 0x80_20,
  "auto-ambience": 0x80_21,
  daylight: 0x00_04,
  incandescent: 0x00_06,
  underwater: 0x00_08,
  "fluorescent-1": 0x80_01,
  "fluorescent-2": 0x80_02,
  "fluorescent-3": 0x80_03,
  shade: 0x80_06,
  kelvin: 0x80_07,
  "custom-1": 0x80_08,
  "custom-2": 0x80_09,
  "custom-3": 0x80_0a,
};
const KELVIN_CODE = 0x80_07;
const DR_CODES: Record<DynamicRange, number> = { auto: DR_AUTO, "100": 100, "200": 200, "400": 400 };
const PRIORITY_CODES = { off: 0, weak: 1, strong: 2, auto: 0x80_00 } as const;
/** 高感度ノイズ低減 −4〜+4 の順 */
const NOISE_CODES = [0x80_00, 0x70_00, 0x40_00, 0x30_00, 0x20_00, 0x10_00, 0x00_00, 0x60_00, 0x50_00];

const signed = (word: number) => (word << 16) >> 16;
const unsigned = (value: number) => value & 0xff_ff;

function within(word: number, min: number, max: number, step: number): boolean {
  const value = signed(word);
  return value >= min && value <= max && value % step === 0;
}

/** カメラへ書いてよい値かどうか。ここにない値は、読めてもカメラへは送らない */
export function isWritable(prop: SettingProp, word: number): boolean {
  switch (prop) {
    case "monoWarm":
    case "monoMagenta":
    case "imageSize":
    case "imageQuality":
    case "lensModulation":
    case "colorSpace":
      return false;
    case "dr":
      return word === 100 || word === 200 || word === 400;
    case "priority":
      return Object.values<number>(PRIORITY_CODES).includes(word);
    case "sim":
      return word >= 1 && word <= SIMS.length;
    case "grain":
      return word >= 1 && word <= GRAINS.length;
    case "chrome":
    case "chromeBlue":
    case "skin":
      return word >= 1 && word <= LEVELS.length;
    case "wb":
      return Object.values(WB_CODES).includes(word);
    case "shiftR":
    case "shiftB":
      return within(word, -9, 9, 1);
    case "kelvin":
      return within(word, 2500, 10_000, 10);
    case "highlight":
    case "shadow":
      return within(word, -20, 40, 5);
    case "color":
    case "sharpness":
      return within(word, -40, 40, 10);
    case "noise":
      return NOISE_CODES.includes(word);
    case "clarity":
      return within(word, -50, 50, 10);
  }
}

/** レシピをカメラの数に直す。送れない DR AUTO とモノクロームカラーは除く */
export function encodeSettings(settings: Settings): SlotValues {
  const values: SlotValues = {
    priority: PRIORITY_CODES[settings.priority],
    sim: SIMS.indexOf(settings.sim) + 1,
    grain: GRAINS.indexOf(settings.grain) + 1,
    skin: LEVELS.indexOf(settings.skin) + 1,
    wb: WB_CODES[settings.wb],
    shiftR: unsigned(settings.shiftR),
    shiftB: unsigned(settings.shiftB),
    sharpness: unsigned(settings.sharpness * 10),
    noise: NOISE_CODES[settings.noise + 4],
    clarity: unsigned(settings.clarity * 10),
  };
  if (!isInactive(settings, "kelvin")) {
    values.kelvin = settings.kelvin;
  }
  if (settings.priority === "off") {
    if (settings.dr !== "auto") {
      values.dr = DR_CODES[settings.dr];
    }
    values.highlight = unsigned(settings.highlight * 10);
    values.shadow = unsigned(settings.shadow * 10);
  }
  if (!isMono(settings.sim)) {
    values.chrome = LEVELS.indexOf(settings.chrome) + 1;
    values.chromeBlue = LEVELS.indexOf(settings.chromeBlue) + 1;
    values.color = unsigned(settings.color * 10);
  }
  return values;
}

function keyOf<K extends string>(codes: Partial<Record<K, number>>, word: number | undefined): K | undefined {
  return (Object.keys(codes) as Array<K>).find((key) => codes[key] === word);
}

/** カメラの数をレシピに直す。知らない値があれば、その設定の名前を unknown に入れる */
export function decodeSettings(values: SlotValues, fallback: Readonly<Settings>) {
  const unknown: Array<SettingProp & keyof Settings> = [];
  const pick = <T>(prop: SettingProp & keyof Settings, value: T | undefined, otherwise: T): T => {
    if (value !== undefined) {
      return value;
    }
    unknown.push(prop);
    return otherwise;
  };
  const tenth = (prop: "highlight" | "shadow" | "color" | "sharpness" | "clarity") => {
    const word = values[prop];
    return pick(prop, word !== undefined && isWritable(prop, word) ? signed(word) / 10 : undefined, fallback[prop]);
  };
  const shift = (prop: "shiftR" | "shiftB") => {
    const word = values[prop];
    return pick(prop, word !== undefined && isWritable(prop, word) ? signed(word) : undefined, fallback[prop]);
  };
  // ACROS とモノクロ以外では 0 のほかの数が残っていてもよいので、範囲だけを確かめる
  const tint = (prop: "monoWarm" | "monoMagenta") => {
    const word = values[prop];
    return pick(prop, word !== undefined && within(word, -180, 180, 10) ? signed(word) / 10 : undefined, 0);
  };
  const { grain = 0 } = values;
  const noise = NOISE_CODES.indexOf(values.noise ?? -1);
  const wb = pick("wb", keyOf(WB_CODES, values.wb), fallback.wb);
  const settings: Settings = {
    sim: pick("sim", SIMS[(values.sim ?? 0) - 1], fallback.sim),
    wb,
    kelvin: fallback.kelvin,
    shiftR: shift("shiftR"),
    shiftB: shift("shiftB"),
    // Dレンジ優先が働いている間、DR は値の代わりに AUTO と同じ数で読める
    dr: pick("dr", isAwake("dr", values) ? keyOf(DR_CODES, values.dr) : undefined, fallback.dr),
    priority: pick("priority", keyOf(PRIORITY_CODES, values.priority), fallback.priority),
    highlight: tenth("highlight"),
    shadow: tenth("shadow"),
    color: tenth("color"),
    monoWarm: tint("monoWarm"),
    monoMagenta: tint("monoMagenta"),
    chrome: pick("chrome", LEVELS[(values.chrome ?? 0) - 1], fallback.chrome),
    chromeBlue: pick("chromeBlue", LEVELS[(values.chromeBlue ?? 0) - 1], fallback.chromeBlue),
    clarity: tenth("clarity"),
    sharpness: tenth("sharpness"),
    noise: pick("noise", noise === -1 ? undefined : noise - 4, fallback.noise),
    // 6 と 7 は、粒度を覚えたままの OFF
    grain: pick("grain", grain === 6 || grain === 7 ? "off" : GRAINS[grain - 1], fallback.grain),
    skin: pick("skin", LEVELS[(values.skin ?? 0) - 1], fallback.skin),
  };
  if (values.kelvin !== undefined && isWritable("kelvin", values.kelvin)) {
    settings.kelvin = values.kelvin;
  } else if (wb === "kelvin") {
    unknown.push("kelvin");
  }
  return { settings, unknown: unknown.filter((prop) => !isInactive(settings, prop)) };
}

const isMonoCode = (sim: number | undefined) => {
  const name = SIMS[(sim ?? 0) - 1];
  return name !== undefined && isMono(name);
};

/** その登録の中で、いま写真に効いている値かどうか。眠っている値は読みもどしの照合から外す */
export function isAwake(prop: SettingProp, values: SlotValues): boolean {
  if (prop === "kelvin") {
    return values.wb === KELVIN_CODE;
  }
  if (prop === "dr" || prop === "highlight" || prop === "shadow") {
    return (values.priority ?? 0) === 0;
  }
  if (prop === "color" || prop === "chrome" || prop === "chromeBlue") {
    return !isMonoCode(values.sim);
  }
  if (prop === "monoWarm" || prop === "monoMagenta") {
    const name = SIMS[(values.sim ?? 0) - 1];
    return name !== undefined && splitSim(name) !== null;
  }
  return true;
}

export function sameValue(prop: SettingProp, a: number | undefined, b: number | undefined): boolean {
  if (a === b) {
    return true;
  }
  const off = new Set([1, 6, 7]);
  return prop === "grain" && a !== undefined && b !== undefined && off.has(a) && off.has(b);
}

/** いま働いている値のうち、書きかえると元に戻せないもの。レシピが触れない、読むだけの設定は数えない */
export function unrestorable(values: SlotValues): Array<SettingProp> {
  return SETTING_PROPS.filter((prop) => {
    const word = values[prop];
    return (
      word !== undefined &&
      !READ_ONLY_PROPS.has(prop) &&
      isAwake(prop, values) &&
      !isWritable(prop, word) &&
      // 6 と 7 は、粒度を覚えたままの OFF。1 を書けば同じ意味になる
      !(prop === "grain" && (word === 6 || word === 7))
    );
  });
}

export type SlotProp = SettingProp | "name";

export interface Difference {
  slot: number;
  prop: SlotProp;
  /** あるはずだった値。名前の違いには付けない */
  expected?: number;
}

export function compareSlot(expected: Slot, seen: Slot): Array<Difference> {
  const result: Array<Difference> = [];
  if (expected.name !== seen.name) {
    result.push({ slot: seen.number, prop: "name" });
  }
  for (const prop of SETTING_PROPS) {
    if (expected.values[prop] === undefined || !isAwake(prop, expected.values)) {
      continue;
    }
    if (!sameValue(prop, expected.values[prop], seen.values[prop])) {
      result.push({ slot: seen.number, prop, expected: expected.values[prop] });
    }
  }
  return result;
}

/** カメラの順番の決まりに合わせた、書きこみの列。restoring のときは眠っている値も元に戻す */
export function planWrites(target: SlotValues, current: SlotValues, restoring: boolean): Array<[SettingProp, number]> {
  const steps: Array<[SettingProp, number]> = [];
  const add = (prop: SettingProp, word: number | undefined) => {
    if (word !== undefined && isWritable(prop, word)) {
      steps.push([prop, word]);
    }
  };
  const differs = (prop: SettingProp) => !sameValue(prop, target[prop], current[prop]);
  const mono = isMonoCode(target.sim);
  const locked = (target.priority ?? 0) !== 0;
  const colorProps = ["chrome", "chromeBlue", "color"] as const;
  const toneProps = ["dr", "highlight", "shadow"] as const;

  if (restoring && mono && colorProps.some(differs)) {
    add("sim", 1);
    for (const prop of colorProps) {
      add(prop, target[prop]);
    }
  }
  if (restoring && target.wb !== KELVIN_CODE && target.kelvin && differs("kelvin")) {
    add("wb", KELVIN_CODE);
    add("kelvin", target.kelvin);
  }
  add("sim", target.sim);
  if (locked && restoring && toneProps.some(differs)) {
    add("priority", 0);
    for (const prop of toneProps) {
      add(prop, target[prop]);
    }
  }
  add("priority", target.priority);
  if (!locked) {
    add("dr", target.dr);
  }
  add("grain", target.grain === 6 || target.grain === 7 ? 1 : target.grain);
  if (!mono) {
    add("chrome", target.chrome);
    add("chromeBlue", target.chromeBlue);
  }
  add("skin", target.skin);
  add("wb", target.wb);
  if (target.wb === KELVIN_CODE) {
    add("kelvin", target.kelvin);
  }
  add("shiftR", target.shiftR);
  add("shiftB", target.shiftB);
  if (!locked) {
    add("highlight", target.highlight);
    add("shadow", target.shadow);
  }
  if (!mono) {
    add("color", target.color);
  }
  add("sharpness", target.sharpness);
  add("noise", target.noise);
  add("clarity", target.clarity);
  return steps;
}

export const CAMERA_NAME_MAX = 25;

/** 記号とアクセント付きの文字を、カメラで使える文字に置きかえる */
const toAscii = (name: string): string =>
  name
    .normalize("NFKD")
    .replaceAll(/(?<=[ -~])\p{M}+/gu, "")
    .replaceAll(/[‘’]/g, "'")
    .replaceAll(/[“”]/g, '"')
    .replaceAll(/[‐-―−]/g, "-");

/** 文字を落とさずに、カメラの登録名にできる */
export const canBeCameraName = (name: string): boolean => /^[ -~]+$/.test(toAscii(name));

/** カメラの登録名に使える文字だけにする */
export function toCameraName(name: string): string {
  return toAscii(name)
    .replaceAll(/[^ -~]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, CAMERA_NAME_MAX)
    .trim();
}

export function isCameraName(name: string): boolean {
  return /^[ -~]{0,25}$/.test(name);
}
