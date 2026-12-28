import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULTS } from "../src/recipe/settings.ts";
import { notices } from "../src/store/notice.svelte.ts";
import { recipes } from "../src/store/recipes.svelte.ts";
import { i18n } from "../src/text/i18n.svelte.ts";

/** 別のタブが、保存していない編集をブラウザに書いたとき。知らせはあとから届く */
const elsewhere = (source: string, change: Partial<typeof DEFAULTS> | null) => {
  const key = `test-strip.edit.${source}`;
  if (change) {
    const draft = { source, base: null, name: null, tags: null, settings: { ...DEFAULTS, ...change } };
    localStorage.setItem(key, JSON.stringify(draft));
  } else {
    localStorage.removeItem(key);
  }
  return key;
};

/** 保存した項目だけが、自分のプロパティとして並ぶ。ブラウザの localStorage と同じ */
class MemoryStorage {
  getItem(key: string): string | null {
    return (Object.getOwnPropertyDescriptor(this, key)?.value as string | undefined) ?? null;
  }
  setItem(key: string, value: string): void {
    Object.assign(this, { [key]: value });
  }
  removeItem(key: string): void {
    Reflect.deleteProperty(this, key);
  }
}

const STANDARD = "built-in:standard";

describe("2 つのタブで同じレシピを編集する", () => {
  beforeEach(async () => {
    vi.stubGlobal("localStorage", new MemoryStorage());
    await recipes.start();
    const standard = recipes.all.find(({ id }) => id === STANDARD);
    if (standard) recipes.select(standard);
    notices.close();
  });
  afterEach(() => {
    for (const recipe of [...recipes.unsaved, ...recipes.all]) {
      if (recipes.editsOf(recipe) || recipes.unsaved.includes(recipe)) {
        recipes.select(recipe);
        if (recipes.source) recipes.revert();
        else recipes.discard();
      }
    }
    notices.close();
    vi.unstubAllGlobals();
  });

  const stored = (source: string) =>
    (JSON.parse(localStorage.getItem(`test-strip.edit.${source}`) ?? "null") as { settings: typeof DEFAULTS } | null)
      ?.settings;

  it("別のタブの変更をこのタブにも反映し、続けて変更すると両方が残る", () => {
    recipes.reloadEdits(elsewhere(STANDARD, { highlight: 3 }));
    expect(recipes.settings.highlight).toBe(3);
    expect(notices.current?.text()).toBe(i18n.t.recipe.followed);
    recipes.set({ ...recipes.settings, shadow: 3 });
    expect(stored(STANDARD)).toMatchObject({ highlight: 3, shadow: 3 });
    // 自分が見ていた内容には、取り消しで戻れる
    recipes.undo();
    recipes.undo();
    expect(recipes.settings.highlight).toBe(0);
  });

  it("反映したあとにほかのレシピを開いても、別のタブの変更は消えない", () => {
    recipes.reloadEdits(elsewhere(STANDARD, { highlight: 3 }));
    const other = recipes.all.find(({ id }) => id !== STANDARD);
    if (other) recipes.select(other);
    recipes.set({ ...recipes.settings, color: 4 });
    expect(stored(STANDARD)?.highlight).toBe(3);
  });

  it("知らせが届く前に両方で変更したら、このタブの変更を未保存のレシピに分ける", () => {
    recipes.set({ ...DEFAULTS, color: 1 });
    elsewhere(STANDARD, { highlight: 3 });
    recipes.set({ ...recipes.settings, shadow: 3 });
    expect(stored(STANDARD)).toMatchObject({ highlight: 3, shadow: 0 });
    expect(recipes.source).toBeNull();
    expect(recipes.settings).toMatchObject({ color: 1, shadow: 3 });
    expect(stored(recipes.draft.source)).toMatchObject({ color: 1, shadow: 3 });
    expect(notices.current?.kind).toBe("problem");
    const standard = recipes.all.find(({ id }) => id === STANDARD);
    expect(standard && recipes.editsOf(standard)?.settings.highlight).toBe(3);
    // もう一度変えても、増えない
    recipes.set({ ...recipes.settings, shadow: 2 });
    expect(recipes.unsaved).toHaveLength(1);
  });

  it("開いていないレシピの編集がぶつかっても、どちらも残る", () => {
    recipes.set({ ...DEFAULTS, color: 1 });
    const other = recipes.all.find(({ id }) => id !== STANDARD);
    if (!other) throw new Error("レシピがない");
    recipes.select(other);
    recipes.reloadEdits(elsewhere(STANDARD, { highlight: 3 }));
    const standard = recipes.all.find(({ id }) => id === STANDARD);
    if (!standard) throw new Error("レシピがない");
    recipes.select(standard);
    expect(recipes.settings.highlight).toBe(3);
  });

  it("別のタブで破棄すると、このタブも元の内容になり、取り消しで戻せる", async () => {
    recipes.set({ ...DEFAULTS, color: 3 });
    recipes.reloadEdits(elsewhere(STANDARD, null));
    await vi.waitFor(() => expect(recipes.changed).toBe(false));
    recipes.undo();
    expect(recipes.settings.color).toBe(3);
  });

  it("保存の領域がまるごと消されても、開いている編集は残る", async () => {
    recipes.set({ ...DEFAULTS, color: 3 });
    elsewhere(STANDARD, null);
    recipes.reloadEdits(null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(recipes.settings.color).toBe(3);
    recipes.set({ ...recipes.settings, shadow: 1 });
    expect(stored(STANDARD)).toMatchObject({ color: 3, shadow: 1 });
  });
});
