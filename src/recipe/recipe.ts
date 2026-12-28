import { CHOICES, DEFAULTS, RANGES, SETTING_KEYS, clampStep } from "./settings.ts";
import type { Settings } from "./settings.ts";

export interface Recipe {
  id: string;
  name: string;
  tags: Array<string>;
  favorite: boolean;
  settings: Settings;
  /** 付属のレシピは書きかえず、変えたものは別のレシピとして保存する */
  builtIn: boolean;
  createdAt: number;
  updatedAt: number;
}

export const NAME_MAX = 40;
export const TAG_MAX = 20;
export const TAGS_MAX = 8;

const FORMAT = "x-t5-recipe-studio/recipes";
/** アプリの名前を変える前に書き出したファイル */
const OLD_FORMAT = "test-strip/recipes";
const VERSION = 1;

export interface RecipeFile {
  format: typeof FORMAT;
  version: typeof VERSION;
  recipes: Array<{ name: string; tags: Array<string>; favorite: boolean; settings: Settings }>;
}

export type FileProblem =
  | { kind: "not-json" }
  | { kind: "not-recipes" }
  | { kind: "newer-version" }
  | { kind: "empty" }
  | { kind: "no-settings"; recipe: string }
  | { kind: "missing-value"; recipe: string; key: string }
  | { kind: "bad-value"; recipe: string; key: string };

export class RecipeFileError extends Error {
  readonly problem: FileProblem;
  constructor(problem: FileProblem) {
    super(problem.kind);
    this.problem = problem;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function cleanName(value: string): string {
  // 制御文字は一覧の表示もカメラへの登録もこわすので除く
  return value
    .normalize("NFC")
    .replaceAll(/\p{Cc}/gu, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, NAME_MAX);
}

export function cleanTags(values: ReadonlyArray<string>): Array<string> {
  const seen = new Set<string>();
  for (const value of values) {
    const tag = cleanName(value.replace(/^#/, "")).slice(0, TAG_MAX);
    if (tag) {
      seen.add(tag);
    }
  }
  return [...seen].slice(0, TAGS_MAX);
}

/**
 * ファイルから来た設定を確かめる。知らない値は推測で直さず、どこが違うかを返す。
 * 標準と違う値だけを入れるリンクでは、足りない設定を標準の値にする
 */
export function parseSettings(value: unknown, recipe: string, isPartial = false): Settings {
  if (!isRecord(value)) {
    throw new RecipeFileError({ kind: "no-settings", recipe });
  }
  const result: Record<string, unknown> = { ...DEFAULTS };
  for (const key of SETTING_KEYS) {
    const input = value[key];
    if (input === undefined) {
      if (isPartial) {
        continue;
      }
      throw new RecipeFileError({ kind: "missing-value", recipe, key });
    }
    const bad = new RecipeFileError({ kind: "bad-value", recipe, key });
    if (key in CHOICES) {
      const allowed: ReadonlyArray<string> = CHOICES[key as keyof typeof CHOICES];
      if (typeof input !== "string" || !allowed.includes(input)) {
        throw bad;
      }
    } else {
      const range = RANGES[key as keyof typeof RANGES];
      if (typeof input !== "number" || !Number.isFinite(input) || clampStep(input, range) !== input) {
        throw bad;
      }
    }
    result[key] = input;
  }
  return result as unknown as Settings;
}

export function parseRecipeFile(text: string): RecipeFile["recipes"] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new RecipeFileError({ kind: "not-json" });
  }
  if (!isRecord(data) || (data.format !== FORMAT && data.format !== OLD_FORMAT) || !Array.isArray(data.recipes)) {
    throw new RecipeFileError({ kind: "not-recipes" });
  }
  if (typeof data.version !== "number") {
    throw new RecipeFileError({ kind: "not-recipes" });
  }
  if (data.version > VERSION) {
    throw new RecipeFileError({ kind: "newer-version" });
  }
  if (data.recipes.length === 0) {
    throw new RecipeFileError({ kind: "empty" });
  }
  return data.recipes.map((item: unknown, index) => {
    if (!isRecord(item)) {
      throw new RecipeFileError({ kind: "not-recipes" });
    }
    const name = typeof item.name === "string" ? cleanName(item.name) : "";
    const label = name || String(index + 1);
    const tags = Array.isArray(item.tags) ? item.tags.filter((tag) => typeof tag === "string") : [];
    return {
      name: label,
      tags: cleanTags(tags),
      favorite: item.favorite === true,
      settings: parseSettings(item.settings, label),
    };
  });
}

export function writeRecipeFile(recipes: ReadonlyArray<Recipe>): string {
  const file: RecipeFile = {
    format: FORMAT,
    version: VERSION,
    recipes: recipes.map(({ name, tags, favorite, settings }) => ({ name, tags, favorite, settings })),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** 画面には出さないが、検索に使われる別の呼び方 */
export const OTHER_NAMES: ReadonlyArray<readonly [string, string]> = [
  ["provia", "プロビア スタンダード"],
  ["velvia", "ベルビア ビビット ビビッド"],
  ["astia", "アスティア ソフト"],
  ["classic-chrome", "クラシッククローム クラクロ"],
  ["reala-ace", "リアラエース"],
  ["pro-neg", "プロネガ"],
  ["classic-neg", "クラシックネガ クラネガ classic negative"],
  ["nostalgic-neg", "ノスタルジックネガ ノスネガ nostalgic negative"],
  ["eterna", "エテルナ シネマ"],
  ["eterna-bleach-bypass", "ブリーチバイパス"],
  ["acros", "アクロス モノクロ 白黒 black and white b&w bw mono"],
  ["monochrome", "モノクローム モノクロ 白黒 black and white b&w bw mono"],
  ["sepia", "セピア"],
];

/** 検索では、全角と半角、大文字と小文字、ひらがなとカタカナを区別しない */
const fold = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[\u3041-\u3096]/g, (kana) => String.fromCodePoint((kana.codePointAt(0) ?? 0) + 0x60));

/** 一覧の検索。語を空白で区切ると、すべての語を含むものだけを残す */
export function matches(names: ReadonlyArray<string>, words: string): boolean {
  const haystack = fold(names.join(" "));
  return fold(words)
    .split(/[\s#]+/)
    .every((word) => haystack.includes(word));
}
