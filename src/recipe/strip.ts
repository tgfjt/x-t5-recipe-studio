import type { Text } from "../text/ja.ts";
import { CHOICES, FILTERS, GRAINS, LEVELS, PRIORITIES, RANGES, clampStep, joinSim, splitSim } from "./settings.ts";
import type { NumericKey, Settings, Sim } from "./settings.ts";

/** 試し焼きの目盛りになるもの。設定の一覧の 1 行に当たる */
export type StripKey = Exclude<keyof Settings, "shiftR" | "shiftB"> | "filter" | "shift";

export interface Step {
  settings: Settings;
  /** 帯の下に出す短い名前 */
  short: string;
  /** 読みあげと、広げたときの名前 */
  label: string;
}

export interface Strip {
  key: StripKey;
  columns: number;
  rows: number;
  /** 上の行から順に、左から右へ */
  steps: Array<Step>;
  current: number;
}

/** 帯に並べる順。カラーを先に、近い調子どうしを隣にする */
export const SIM_ORDER: ReadonlyArray<Sim> = [
  "provia",
  "velvia",
  "astia",
  "pro-neg-hi",
  "pro-neg-std",
  "reala-ace",
  "classic-chrome",
  "classic-neg",
  "nostalgic-neg",
  "eterna",
  "eterna-bleach-bypass",
  "acros",
  "monochrome",
  "sepia",
];
const KELVINS = [2500, 3000, 3400, 3800, 4300, 5000, 5600, 6500, 8000, 10_000];
const WB_STEPS = CHOICES.wb.filter((wb) => !wb.startsWith("custom"));

export function signedText(value: number): string {
  if (value === 0) {
    return "0";
  }
  return `${value > 0 ? "+" : "−"}${Math.abs(value)}`;
}

export function valueText(key: StripKey, s: Settings, t: Text): string {
  switch (key) {
    case "sim": {
      const split = splitSim(s.sim);
      return t.sims[split?.base ?? s.sim];
    }
    case "filter":
      return t.filters[splitSim(s.sim)?.filter ?? "none"];
    case "wb":
      return t.wbs[s.wb];
    case "kelvin":
      return `${s.kelvin} K`;
    case "shift":
      return `R ${signedText(s.shiftR)}  B ${signedText(s.shiftB)}`;
    case "dr":
      return t.ranges[s.dr];
    case "priority":
      return t.priorities[s.priority];
    case "grain":
      return t.grains[s.grain];
    case "chrome":
    case "chromeBlue":
    case "skin":
      return t.levels[s[key]];
    default:
      return signedText(s[key]);
  }
}

function numeric(key: Exclude<NumericKey, "kelvin" | "shiftR" | "shiftB">): Array<number> {
  const { min, max, step } = RANGES[key];
  return Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
}

function variants(key: Exclude<StripKey, "shift">, s: Settings): Array<Settings> {
  switch (key) {
    case "sim": {
      // フィルターは、同じ種類のモノクロへ移っても保つ
      const filter = splitSim(s.sim)?.filter ?? "none";
      return SIM_ORDER.map((sim) => ({ ...s, sim: splitSim(sim) ? joinSim(sim, filter) : sim }));
    }
    case "filter": {
      const base = splitSim(s.sim)?.base ?? "acros";
      return FILTERS.map((filter) => ({ ...s, sim: joinSim(base, filter) }));
    }
    case "wb":
      return [...WB_STEPS, ...(WB_STEPS.includes(s.wb) ? [] : [s.wb])].map((wb) => ({ ...s, wb }));
    case "kelvin": {
      const near = KELVINS.reduce((a, b) => (Math.abs(b - s.kelvin) < Math.abs(a - s.kelvin) ? b : a));
      return KELVINS.map((kelvin) => ({ ...s, kelvin: kelvin === near ? s.kelvin : kelvin }));
    }
    case "dr":
      return CHOICES.dr.map((dr) => ({ ...s, dr }));
    case "priority":
      return PRIORITIES.map((priority) => ({ ...s, priority }));
    case "grain":
      return GRAINS.map((grain) => ({ ...s, grain }));
    case "chrome":
    case "chromeBlue":
    case "skin":
      return LEVELS.map((level) => ({ ...s, [key]: level }));
    default:
      return numeric(key).map((value) => ({ ...s, [key]: value }));
  }
}

const GRID_SIDE = 5;

/** WB シフトは縦が B、横が R の格子。今の値をなるべく中央に置く */
function shiftGrid(s: Settings, step: number): Strip {
  const window = (value: number) => {
    const reach = 2 * step;
    const center = Math.min(9 - reach, Math.max(-9 + reach, value));
    return Array.from({ length: GRID_SIDE }, (_, i) => center + (i - 2) * step);
  };
  const reds = window(s.shiftR);
  const blues = window(s.shiftB).toReversed();
  // 端に寄せたときに今の値が目盛りから外れるなら、いちばん近い目盛りを今の値に置きかえる
  for (const [list, value] of [
    [reds, s.shiftR],
    [blues, s.shiftB],
  ] as const) {
    const at = list.reduce(
      (best, item, i) => (Math.abs(item - value) < Math.abs((list[best] ?? 0) - value) ? i : best),
      0,
    );
    list[at] = value;
  }
  const steps = blues.flatMap((shiftB) =>
    reds.map((shiftR) => {
      const label = `R ${signedText(shiftR)}  B ${signedText(shiftB)}`;
      return { settings: { ...s, shiftR, shiftB }, short: label, label };
    }),
  );
  const current = steps.findIndex(({ settings: x }) => x.shiftR === s.shiftR && x.shiftB === s.shiftB);
  return { key: "shift", columns: GRID_SIDE, rows: GRID_SIDE, steps, current };
}

export function makeStrip(key: StripKey, settings: Settings, t: Text, shiftStep = 2): Strip {
  if (key === "shift") {
    return shiftGrid(settings, shiftStep);
  }
  const steps = variants(key, settings).map((item) => {
    const label = key === "sim" ? t.sims[item.sim] : valueText(key, item, t);
    const base = splitSim(item.sim)?.base ?? item.sim;
    return { settings: item, label, short: key === "sim" ? (t.simsShort[base] ?? t.sims[base]) : label };
  });
  const same = (item: Settings) =>
    key === "sim" || key === "filter" ? item.sim === settings.sim : item[key] === settings[key];
  return { key, columns: steps.length, rows: 1, steps, current: steps.findIndex((step) => same(step.settings)) };
}

/** 一覧の行で値を 1 段だけ動かす。端ではそのまま */
export function nudge(key: StripKey, settings: Settings, direction: 1 | -1, t: Text): Settings {
  if (key === "kelvin") {
    return { ...settings, kelvin: clampStep(settings.kelvin + direction * 100, RANGES.kelvin) };
  }
  const { steps, current } = makeStrip(key, settings, t);
  return steps[current + direction]?.settings ?? settings;
}

export function shiftBy(settings: Settings, r: number, b: number): Settings {
  return {
    ...settings,
    shiftR: clampStep(settings.shiftR + r, RANGES.shiftR),
    shiftB: clampStep(settings.shiftB + b, RANGES.shiftB),
  };
}
