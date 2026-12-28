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

/** ファイルから来た設定を確かめる。知らない値は推測で直さず、どこが違うかを返す */
export function parseSettings(value: unknown, recipe: string): Settings {
  if (!isRecord(value)) {
    throw new RecipeFileError({ kind: "bad-value", recipe, key: "settings" });
  }
  const result: Record<string, unknown> = { ...DEFAULTS };
  for (const key of SETTING_KEYS) {
    const input = value[key];
    if (input === undefined) {
      continue;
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

/** 一覧の検索。語を空白で区切ると、すべての語を含むものだけを残す */
export function matches(recipe: Pick<Recipe, "name" | "tags">, words: string, simName: string): boolean {
  const haystack = [recipe.name, simName, ...recipe.tags].join(" ").normalize("NFKC").toLowerCase();
  return words
    .normalize("NFKC")
    .toLowerCase()
    .split(/[\s#]+/)
    .every((word) => haystack.includes(word));
}
