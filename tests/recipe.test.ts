import { describe, expect, it } from "vite-plus/test";
import { fromHash, toHash } from "../src/recipe/link.ts";
import { PRESETS } from "../src/recipe/presets.ts";
import { RecipeFileError, matches, parseRecipeFile, writeRecipeFile } from "../src/recipe/recipe.ts";
import type { Recipe } from "../src/recipe/recipe.ts";
import { DEFAULTS, RANGES, SETTING_KEYS } from "../src/recipe/settings.ts";
import type { Settings } from "../src/recipe/settings.ts";
import { SIM_ORDER, makeStrip, nudge } from "../src/recipe/strip.ts";
import type { StripKey } from "../src/recipe/strip.ts";
import { en } from "../src/text/en.ts";
import { ja } from "../src/text/ja.ts";
import { filmOf } from "../src/photo/makernote.ts";
import { readRafHeader } from "../src/photo/raf.ts";

const recipe = (settings: Partial<Settings> = {}, name = "雨の路地"): Recipe => ({
  id: "x",
  name,
  tags: ["街", "雨"],
  favorite: true,
  settings: { ...DEFAULTS, ...settings },
  builtIn: false,
  createdAt: 1,
  updatedAt: 1,
});

const problemOf = (text: string) => {
  try {
    parseRecipeFile(text);
    return null;
  } catch (error) {
    return error instanceof RecipeFileError ? error.problem : error;
  }
};

describe("JSON の書き出しと読みこみ", () => {
  it("書き出したものを読みこむと、名前・タグ・お気に入り・設定が元のまま", () => {
    const list = PRESETS.map(({ id, settings }) => recipe(settings, id));
    const back = parseRecipeFile(writeRecipeFile(list));
    expect(back).toEqual(list.map(({ name, tags, favorite, settings }) => ({ name, tags, favorite, settings })));
  });

  it("JSON でないもの、ほかの形式、新しい版、空のファイルを断る", () => {
    expect(problemOf("{")).toEqual({ kind: "not-json" });
    expect(problemOf('{"recipes":[]}')).toEqual({ kind: "not-recipes" });
    const file = JSON.parse(writeRecipeFile([recipe()])) as { version: number; recipes: Array<unknown> };
    expect(problemOf(JSON.stringify({ ...file, version: 99 }))).toEqual({ kind: "newer-version" });
    expect(problemOf(JSON.stringify({ ...file, recipes: [] }))).toEqual({ kind: "empty" });
  });

  it.each([
    ["highlight", 9],
    ["highlight", 0.3],
    ["shiftR", "1"],
    ["sim", "kodachrome"],
    ["kelvin", Number.NaN],
  ])("X-T5 にない値 %s=%s が 1 つでもあれば、全体を断る", (key, value) => {
    const file = JSON.parse(writeRecipeFile([recipe(), recipe({}, "B")])) as {
      recipes: Array<{ settings: Record<string, unknown> }>;
    };
    const second = file.recipes[1];
    if (second) second.settings[key] = value;
    expect(problemOf(JSON.stringify(file))).toEqual({ kind: "bad-value", recipe: "B", key });
  });
});

describe("リンク", () => {
  it("日本語の名前とすべての設定が往復する", () => {
    for (const { settings } of PRESETS) {
      const shared = { name: "窓辺 ☕", tags: ["夜"], settings };
      expect(fromHash(toHash(shared))).toEqual(shared);
    }
  });
  it("壊れたリンクと、X-T5 にない値の入ったリンクは開かない", () => {
    expect(fromHash("#r=%%%")).toBeNull();
    expect(fromHash("#other")).toBeNull();
    expect(fromHash(`#r=${btoa(JSON.stringify(["a", [], { color: 99 }]))}`)).toBeNull();
  });
});

describe("検索", () => {
  it("名前、タグ、フィルムシミュレーション名を、語ごとに探す", () => {
    const item = recipe({ sim: "velvia" }, "Morning Alley");
    expect(matches(item, "alley", "Velvia/ビビッド")).toBe(true);
    expect(matches(item, "velvia 雨", "Velvia/ビビッド")).toBe(true);
    expect(matches(item, "velvia 晴", "Velvia/ビビッド")).toBe(false);
  });
});

describe("帯", () => {
  const keys: Array<StripKey> = [
    "sim",
    "wb",
    "kelvin",
    "dr",
    "priority",
    "highlight",
    "shadow",
    "color",
    "chrome",
    "chromeBlue",
    "clarity",
    "sharpness",
    "noise",
    "grain",
    "skin",
    "shift",
  ];
  it("どの設定でも、今の値の帯が 1 つあり、ほかの設定は変わらない", () => {
    for (const { settings } of PRESETS) {
      for (const key of keys) {
        const strip = makeStrip(key, settings, ja);
        expect(strip.steps).toHaveLength(strip.columns * strip.rows);
        expect(strip.steps[strip.current]?.settings).toEqual(settings);
        const touched = key === "shift" ? ["shiftR", "shiftB"] : [key];
        for (const step of strip.steps) {
          const changed = SETTING_KEYS.filter((name) => step.settings[name] !== settings[name]);
          expect(changed.every((name) => touched.includes(name))).toBe(true);
        }
      }
    }
  });

  it("WB シフトの格子は、端の値でも範囲を出ない", () => {
    for (const shiftR of [-9, -4, 0, 7, 9]) {
      for (const step of [1, 2, 3]) {
        const { steps, current } = makeStrip("shift", { ...DEFAULTS, shiftR, shiftB: -shiftR }, ja, step);
        expect(steps[current]?.settings).toMatchObject({ shiftR, shiftB: -shiftR });
        const values = steps.flatMap(({ settings }) => [settings.shiftR, settings.shiftB]);
        expect(Math.max(...values)).toBeLessThanOrEqual(9);
        expect(Math.min(...values)).toBeGreaterThanOrEqual(-9);
        expect(new Set(steps.map(({ label }) => label)).size).toBe(25);
      }
    }
  });

  it("1 段の増減は端で止まり、モノクロのフィルターを保つ", () => {
    const top = { ...DEFAULTS, highlight: RANGES.highlight.max };
    expect(nudge("highlight", top, 1, ja)).toEqual(top);
    expect(nudge("highlight", DEFAULTS, -1, ja).highlight).toBe(-0.5);
    expect(nudge("kelvin", { ...DEFAULTS, kelvin: 5600 }, 1, ja).kelvin).toBe(5700);
    expect(nudge("sim", { ...DEFAULTS, sim: "acros-r" }, 1, ja).sim).toBe("monochrome-r");
  });

  it("フィルターなしのフィルムシミュレーションをすべて並べる", () => {
    expect(SIM_ORDER).toHaveLength(14);
    expect(new Set(SIM_ORDER).size).toBe(14);
  });
});

describe("文言", () => {
  const paths = (value: unknown, at = ""): Array<string> =>
    typeof value === "object" && value !== null
      ? Object.entries(value).flatMap(([key, child]) => paths(child, `${at}.${key}`))
      : [at];
  const texts = (value: unknown): Array<string> =>
    typeof value === "string"
      ? [value]
      : typeof value === "object" && value !== null
        ? Object.values(value).flatMap(texts)
        : [];
  it("日本語と英語で、同じ項目がそろっている", () => {
    // 短い名前は、言語によって要るものが違う
    const all = (text: typeof ja) => paths(text).filter((path) => !path.startsWith(".simsShort"));
    expect(all(en)).toEqual(expect.arrayContaining(all(ja)));
    expect(all(ja)).toEqual(expect.arrayContaining(all(en)));
  });
  it("空の文がなく、英語の文に日本語が混ざらない", () => {
    expect([...texts(ja), ...texts(en)].filter((text) => text.trim() === "")).toEqual([]);
    expect(texts(en).filter((text) => /[\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Han}]/u.test(text))).toEqual([]);
  });
});

describe("カメラの記録", () => {
  const jpegWith = (entries: Array<[number, number]>) => {
    const bytes = new Uint8Array(64 + entries.length * 12);
    bytes.set(new TextEncoder().encode("FUJIFILM"), 20);
    const view = new DataView(bytes.buffer, 20);
    view.setUint32(8, 12, true);
    view.setUint16(12, entries.length, true);
    for (const [i, [tag, value]] of entries.entries()) {
      view.setUint16(14 + i * 12, tag, true);
      view.setUint16(14 + i * 12 + 8, value, true);
    }
    return bytes;
  };
  it("JPEG からフィルムシミュレーションを読む", () => {
    expect(filmOf(jpegWith([[0x14_01, 0x6_00]]))).toBe("classic-chrome");
    expect(filmOf(jpegWith([[0x10_03, 0x5_01]]))).toBe("acros-r");
    expect(filmOf(jpegWith([[0x14_01, 0x77_77]]))).toBeNull();
  });
  it.each([
    [0x14_01, 0x0_00, "provia"],
    [0x14_01, 0x1_20, "astia"],
    [0x14_01, 0x2_00, "velvia"],
    [0x14_01, 0x4_00, "velvia"],
    [0x14_01, 0x5_00, "pro-neg-std"],
    [0x14_01, 0x5_01, "pro-neg-hi"],
    [0x14_01, 0x6_00, "classic-chrome"],
    [0x14_01, 0x7_00, "eterna"],
    [0x14_01, 0x8_00, "classic-neg"],
    [0x14_01, 0x9_00, "eterna-bleach-bypass"],
    [0x14_01, 0xa_00, "nostalgic-neg"],
    [0x14_01, 0xb_00, "reala-ace"],
    [0x10_03, 0x3_00, "monochrome"],
    [0x10_03, 0x3_01, "monochrome-r"],
    [0x10_03, 0x3_02, "monochrome-ye"],
    [0x10_03, 0x3_03, "monochrome-g"],
    [0x10_03, 0x3_10, "sepia"],
    [0x10_03, 0x5_00, "acros"],
    [0x10_03, 0x5_01, "acros-r"],
    [0x10_03, 0x5_02, "acros-ye"],
    [0x10_03, 0x5_03, "acros-g"],
  ])("記録の 0x%x が 0x%x なら %s", (tag, value, sim) => {
    expect(filmOf(jpegWith([[tag, value]]))).toBe(sim);
  });
  it("RAF の先頭から、機種名とカメラの JPEG を取りだす", () => {
    const bytes = new Uint8Array(300);
    bytes.set(new TextEncoder().encode("FUJIFILMCCD-RAW 0201FF159501X-T5"));
    const view = new DataView(bytes.buffer);
    view.setUint32(0x54, 200);
    view.setUint32(0x58, 40);
    bytes.set([0xff, 0xd8, 0xff, 0xe1], 200);
    const { model, jpeg } = readRafHeader(bytes);
    expect(model).toBe("X-T5");
    expect([jpeg.byteOffset, jpeg.length]).toEqual([200, 40]);
    view.setUint32(0x58, 101);
    expect(() => readRafHeader(bytes)).toThrow("broken");
  });
  it("記録がないファイルや、途中で切れたファイルでは null を返す", () => {
    expect(filmOf(new Uint8Array(3))).toBeNull();
    expect(filmOf(new Uint8Array(500))).toBeNull();
    expect(filmOf(jpegWith([[0x14_01, 0x6_00]]).subarray(0, 36))).toBeNull();
  });
});
