import type { Draft } from "./recipes.svelte.ts";

/** ほかの保存のキーと同じく、名前を変える前の頭をそのまま使う。変えると、保存済みの内容が読めなくなる */
const PREFIX = "test-strip.edit.";

export const isEditKey = (key: string | null): boolean => key === null || key.startsWith(PREFIX);
export const editKeyOf = (source: string): string => PREFIX + source;

/**
 * 保存していない編集を、レシピごとに 1 つずつブラウザに残す。
 * タブを 2 つ開いているときに、ほかのタブの編集を消さないよう、このタブが知っている内容だけを書きかえる。
 * 知らない内容が残っていないかは、書く前に unseen で確かめる
 */
export class SharedEdits {
  readonly #known = new Map<string, string>();

  /** 保存の領域が使えなければ null。形の壊れた編集は null として返す */
  read(): Array<unknown> | null {
    try {
      const found = (Object.entries(localStorage) as Array<[string, string]>).filter(([key]) => key.startsWith(PREFIX));
      this.#known.clear();
      return found.flatMap(([key, value]) => {
        this.#known.set(key, value);
        try {
          return [JSON.parse(value) as unknown];
        } catch {
          return [null];
        }
      });
    } catch {
      return null;
    }
  }

  /** このタブが最後に見た、保存の領域の内容 */
  seen(source: string): string | null {
    return this.#known.get(editKeyOf(source)) ?? null;
  }

  /** ほかのタブが書いて、このタブがまだ見ていない編集。なければ null。返したあとは、見たものとして扱う */
  unseen(source: string): string | null {
    const key = editKeyOf(source);
    try {
      const value = localStorage.getItem(key);
      if (value === null || value === this.#known.get(key)) {
        return null;
      }
      this.#known.set(key, value);
      return value;
    } catch {
      return null;
    }
  }

  /** 残せなければ false */
  write(drafts: ReadonlyArray<Draft>): boolean {
    try {
      const wanted = new Map(drafts.map((draft) => [editKeyOf(draft.source), JSON.stringify(draft)]));
      for (const [key, value] of wanted) {
        if (this.#known.get(key) !== value) {
          localStorage.setItem(key, value);
          this.#known.set(key, value);
        }
      }
      for (const [key, value] of this.#known) {
        if (!wanted.has(key)) {
          // ほかのタブがあとから書きかえていれば、そのタブの編集なので残す
          if (localStorage.getItem(key) === value) {
            localStorage.removeItem(key);
          }
          this.#known.delete(key);
        }
      }
      return true;
    } catch {
      return false;
    }
  }
}
