import { en } from "./en.ts";
import { ja } from "./ja.ts";
import type { Text } from "./ja.ts";

export type Lang = "ja" | "en";
const TEXTS: Record<Lang, Text> = { ja, en };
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

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 覚えられないだけで、今の画面には影響しない
  }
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
