import { en } from "./en.ts";
import { ja } from "./ja.ts";
import type { Text } from "./ja.ts";

export type Lang = "ja" | "en";
export const TEXTS: Record<Lang, Text> = { ja, en };
const KEY = "test-strip.lang";

function first(): Lang {
  const saved = remembered(KEY);
  if (saved === "ja" || saved === "en") {
    return saved;
  }
  return navigator.languages.find((tag) => /^(ja|en)\b/.test(tag))?.startsWith("ja") ? "ja" : "en";
}

/** localStorage は、設定によっては触れるだけで例外になる */
export function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** このタブで覚えたもの。タブを閉じると消える */
export function rememberedHere(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** here を付けると、ほかのタブに書きかえられないように、このタブの分も覚える */
export function remember(key: string, value: string, here = false): void {
  try {
    if (here) {
      sessionStorage.setItem(key, value);
    }
    localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけで、今の画面には影響しない
  }
}

/** 付属レシピのタグは、どちらの言語で保存しても、今の言語で出す */
export function localTags(tags: ReadonlyArray<string>): Array<string> {
  const { t } = i18n;
  const local = (tag: string) => {
    for (const { tags: names } of Object.values(TEXTS)) {
      const key = (Object.keys(names) as Array<keyof Text["tags"]>).find((name) => names[name] === tag);
      if (key) {
        return t.tags[key];
      }
    }
    return tag;
  };
  return [...new Set(tags.map(local))];
}

class I18n {
  lang: Lang = $state(first());
  readonly t: Text = $derived(TEXTS[this.lang]);

  set(lang: Lang): void {
    this.lang = lang;
    remember(KEY, lang);
  }

  date(time: number): string {
    return new Intl.DateTimeFormat(this.lang, { dateStyle: "medium", timeStyle: "short" }).format(time);
  }
}

export const i18n = new I18n();
