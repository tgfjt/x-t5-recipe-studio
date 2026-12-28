import type { Draft } from "./recipes.svelte.ts";

/** ほかの保存のキーと同じく、名前を変える前の頭をそのまま使う。変えると、保存済みの内容が読めなくなる */
const PREFIX = "test-strip.edit.";

export const isEditKey = (key: string | null): boolean => key === null || key.startsWith(PREFIX);

/**
 * 保存していない編集を、レシピごとに 1 つずつブラウザに残す。
 * タブを 2 つ開いているときに、ほかのタブの編集を消さないよう、このタブが知っている内容だけを書きかえる
 */
export class SharedEdits {
  readonly #known = new Map<string, string>();

  /** 保存の領域が使えなければ null */
  read(): Array<unknown> | null {
    try {
      const found = (Object.entries(localStorage) as Array<[string, string]>).filter(([key]) => key.startsWith(PREFIX));
      this.#known.clear();
      return found.flatMap(([key, value]) => {
        this.#known.set(key, value);
        try {
          return [JSON.parse(value) as unknown];
        } catch {
          return [];
        }
      });
    } catch {
      return null;
    }
  }

  write(drafts: ReadonlyArray<Draft>): void {
    try {
      const wanted = new Map(drafts.map((draft) => [PREFIX + draft.source, JSON.stringify(draft)]));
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
    } catch {
      // 残せないだけで、今の画面には影響しない
    }
  }
}
