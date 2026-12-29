import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { DEFAULTS } from "../src/recipe/settings.ts";
import { db } from "../src/store/db.ts";
import { notices } from "../src/store/notice.svelte.ts";
import { recipes } from "../src/store/recipes.svelte.ts";
import { noteUnwritten } from "../src/store/unwritten.ts";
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

  it("開き直したとき、このタブの編集と残っていた編集が違えば、どちらも残す", async () => {
    const draft = { source: STANDARD, base: null, name: null, tags: null, settings: { ...DEFAULTS, color: 3 } };
    vi.stubGlobal("sessionStorage", new MemoryStorage());
    sessionStorage.setItem("test-strip.draft", JSON.stringify(draft));
    // 別のページへ移っている間に、別のタブが書いた
    elsewhere(STANDARD, { highlight: 1 });
    vi.resetModules();
    const { recipes: reopened } = await import("../src/store/recipes.svelte.ts");
    const { notices: shown } = await import("../src/store/notice.svelte.ts");
    await reopened.start();
    expect(stored(STANDARD)).toMatchObject({ color: 0, highlight: 1 });
    expect(reopened.settings).toMatchObject({ color: 3, highlight: 0 });
    expect(stored(reopened.draft.source)).toMatchObject({ color: 3 });
    expect(shown.current?.kind).toBe("problem");
  });

  it("ブラウザに残せなかった編集は、別のタブの変更が届いても消えない", () => {
    const { setItem } = MemoryStorage.prototype;
    const full = vi.spyOn(MemoryStorage.prototype, "setItem").mockImplementation(() => {
      throw new Error("空き容量がない");
    });
    recipes.set({ ...DEFAULTS, color: 3 });
    const other = recipes.all.find(({ id }) => id !== STANDARD);
    if (!other) throw new Error("レシピがない");
    recipes.select(other);
    recipes.set({ ...recipes.settings, shadow: 2 });
    full.mockImplementation(setItem);
    recipes.reloadEdits(elsewhere(other.id, { highlight: 1 }));
    // 開いていた編集は分けて残し、開いていない編集も残す
    expect(recipes.settings).toMatchObject({ shadow: 2 });
    expect(recipes.source).toBeNull();
    expect(recipes.editsOf(other)?.settings.highlight).toBe(1);
    const standard = recipes.all.find(({ id }) => id === STANDARD);
    expect(standard && recipes.editsOf(standard)?.settings.color).toBe(3);
    full.mockRestore();
  });

  it("別のタブで保存した編集の続きは、同じレシピに上書きする", async () => {
    await recipes.duplicate();
    const own = recipes.source;
    if (!own) throw new Error("レシピがない");
    const before = recipes.all.length;
    const next = { ...own, settings: { ...own.settings, clarity: 2 }, updatedAt: own.updatedAt + 5 };
    // 別のタブの編集が届き、続けて保存される
    recipes.reloadEdits(elsewhere(own.id, { clarity: 2 }));
    await db.put("recipes", next);
    recipes.reloadEdits(elsewhere(own.id, null));
    await vi.waitFor(() => expect(recipes.draft.base).toBe(next.updatedAt));
    recipes.set({ ...recipes.settings, color: 2 });
    await recipes.save();
    expect(recipes.all).toHaveLength(before);
    expect(recipes.source?.id).toBe(own.id);
    expect(recipes.source?.settings).toMatchObject({ clarity: 2, color: 2 });
    await db.remove("recipes", own.id);
  });

  it("保存が終わる前に閉じたお気に入りとタグを、次に開いたときに保存する", async () => {
    const { tags } = recipes;
    noteUnwritten({ recipe: STANDARD, added: ["旅"] });
    noteUnwritten({ recipe: STANDARD, favorite: true });
    await recipes.start();
    const standard = recipes.all.find(({ id }) => id === STANDARD);
    expect(standard).toMatchObject({ favorite: true, tags: [...tags, "旅"] });
    expect(await db.all("marks")).toHaveLength(2);
    expect(Object.keys(localStorage).filter((key) => key.includes("unwritten"))).toEqual([]);
    for (const { id } of await db.all("marks")) await db.remove("marks", id);
  });

  it("閉じたタブに残った控えも、別のタブで付けたタグも、互いを消さない", async () => {
    const other = recipes.all.find(({ id }) => id !== STANDARD && id.startsWith("built-in:"));
    if (!other) throw new Error("レシピがない");
    await recipes.duplicate();
    const own = recipes.source;
    if (!own) throw new Error("レシピがない");
    for (const recipe of [own, other]) {
      recipes.select(recipe);
      const before = [...recipes.tags];
      noteUnwritten({ recipe: recipe.id, added: ["旅"], favorite: true });
      await recipes.tag([...recipes.tags, "海"]);
      await recipes.tag([...recipes.tags, "山"]);
      await recipes.start();
      const now = () => recipes.all.find(({ id }) => id === recipe.id);
      expect(now()?.tags).toEqual([...before, "海", "山", "旅"]);
      expect(now()?.favorite).toBe(true);
      // 控えのあとで外したタグと、外したお気に入りは、戻さない
      noteUnwritten({ recipe: recipe.id, added: ["川"], favorite: true });
      await recipes.tag([...recipes.tags, "川"]);
      await recipes.tag(recipes.tags.filter((tag) => tag !== "川"));
      const latest = now();
      if (latest) await recipes.favorite(latest);
      await recipes.start();
      expect(now()?.tags).toEqual([...before, "海", "山", "旅"]);
      expect(now()?.favorite).toBe(false);
    }
    await db.remove("recipes", own.id);
    for (const { id } of await db.all("marks")) await db.remove("marks", id);
  });

  it("このタブにまだ出ていない、別のタブのタグを消さない", async () => {
    await recipes.duplicate();
    const own = recipes.source;
    if (!own) throw new Error("レシピがない");
    await db.amend("recipes", own.id, (stored) => ({ ...stored, tags: [...stored.tags, "別のタブ"] }));
    await recipes.tag([...recipes.tags, "海"]);
    const stored = (await db.all("recipes")).find(({ id }) => id === own.id);
    expect(stored?.tags).toEqual([...own.tags, "別のタブ", "海"]);
    await db.remove("recipes", own.id);
  });
});
