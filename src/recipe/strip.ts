import type { Text } from "../text/ja.ts";
import { CHOICES, FILTERS, GRAINS, LEVELS, PRIORITIES, RANGES, clampStep, joinSim, splitSim } from "./settings.ts";
import type { NumericKey, Settings, Sim } from "./settings.ts";

/** 2 つの値を縦と横にとって、格子で選ぶもの */
export type GridKey = "shift" | "tint";
export const isGrid = (key: string | null): key is GridKey => key === "shift" || key === "tint";

/** 試し焼きの目盛りになるもの。設定の一覧の 1 行に当たる */
export type StripKey = Exclude<keyof Settings, "shiftR" | "shiftB" | "monoWarm" | "monoMagenta"> | "filter" | GridKey;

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
    case "tint":
      return `WC ${signedText(s.monoWarm)}  MG ${signedText(s.monoMagenta)}`;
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

function numeric(key: Exclude<NumericKey, "kelvin" | "shiftR" | "shiftB" | "monoWarm" | "monoMagenta">): Array<number> {
  const { min, max, step } = RANGES[key];
  return Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step);
}

function variants(key: Exclude<StripKey, GridKey>, s: Settings): Array<Settings> {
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

const GRIDS = {
  shift: { x: "shiftR", y: "shiftB", steps: [1, 2, 3] },
  tint: { x: "monoWarm", y: "monoMagenta", steps: [1, 4, 8] },
} as const;
export const gridSteps = (key: GridKey): ReadonlyArray<number> => GRIDS[key].steps;

/** 縦と横に 5 つずつの格子。今の値をなるべく中央に置く */
function makeGrid(key: GridKey, s: Settings, step: number, t: Text): Strip {
  const { x, y } = GRIDS[key];
  const window = (value: number) => {
    const reach = 2 * step;
    const edge = RANGES[x].max;
    const center = Math.min(edge - reach, Math.max(-edge + reach, value));
    return Array.from({ length: GRID_SIDE }, (_, i) => center + (i - 2) * step);
  };
  const across = window(s[x]);
  const down = window(s[y]).toReversed();
  // 端に寄せたときに今の値が目盛りから外れるなら、いちばん近い目盛りを今の値に置きかえる
  for (const [list, value] of [
    [across, s[x]],
    [down, s[y]],
  ] as const) {
    const at = list.reduce(
      (best, item, i) => (Math.abs(item - value) < Math.abs((list[best] ?? 0) - value) ? i : best),
      0,
    );
    list[at] = value;
  }
  const steps = down.flatMap((vertical) =>
    across.map((horizontal) => {
      const settings = { ...s, [x]: horizontal, [y]: vertical };
      const label = valueText(key, settings, t);
      return { settings, short: label, label };
    }),
  );
  const current = steps.findIndex(({ settings }) => settings[x] === s[x] && settings[y] === s[y]);
  return { key, columns: GRID_SIDE, rows: GRID_SIDE, steps, current };
}

export function makeStrip(key: StripKey, settings: Settings, t: Text, gridStep = 2): Strip {
  if (isGrid(key)) {
    return makeGrid(key, settings, gridStep, t);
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
