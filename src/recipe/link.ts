import { cleanName, cleanTags, parseSettings } from "./recipe.ts";
import { DEFAULTS, SETTING_KEYS } from "./settings.ts";
import type { Settings } from "./settings.ts";

/** レシピを URL の # の後ろに入れる。サーバーには送られない部分なので、置き場所がいらない */
export interface SharedRecipe {
  name: string;
  tags: Array<string>;
  settings: Settings;
}

const PREFIX = "#r=";

export function toHash({ name, tags, settings }: SharedRecipe): string {
  const changes = Object.fromEntries(
    SETTING_KEYS.filter((key) => settings[key] !== DEFAULTS[key]).map((key) => [key, settings[key]]),
  );
  const bytes = new TextEncoder().encode(JSON.stringify([name, tags, changes]));
  const text = btoa(String.fromCodePoint(...bytes));
  return PREFIX + text.replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export const isRecipeLink = (hash: string): boolean => hash.startsWith(PREFIX);

export function fromHash(hash: string): SharedRecipe | null {
  if (!isRecipeLink(hash)) {
    return null;
  }
  try {
    const text = atob(hash.slice(PREFIX.length).replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(text, (letter) => letter.codePointAt(0) ?? 0);
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!Array.isArray(data)) {
      return null;
    }
    const [name, tags, changes] = data as Array<unknown>;
    return {
      name: typeof name === "string" ? cleanName(name) : "",
      tags: Array.isArray(tags) ? cleanTags(tags.filter((tag) => typeof tag === "string")) : [],
      settings: parseSettings(changes, "", true),
    };
  } catch {
    return null;
  }
}
