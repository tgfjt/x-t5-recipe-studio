import { PRESETS } from "../recipe/presets.ts";
import { NAME_MAX, cleanName, cleanTags, parseSettings } from "../recipe/recipe.ts";
import type { Recipe, RecipeFile } from "../recipe/recipe.ts";
import { DEFAULTS, sameSettings } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { i18n, remember, remembered } from "../text/i18n.svelte.ts";
import { db } from "./db.ts";
import { notices } from "./notice.svelte.ts";

/** いま写真に当てているレシピ。保存するまで、もとのレシピは変わらない */
export interface Draft {
  source: string | null;
  /** null のときは、もとのレシピの名前 */
  name: string | null;
  tags: Array<string> | null;
  settings: Settings;
}

const DRAFT = "test-strip.draft";
const UNDO_LIMIT = 200;
const MERGE_WITHIN = 900;
const BUILT_IN = "built-in:";

function firstDraft(): Draft {
  const saved = remembered(DRAFT);
  if (saved) {
    try {
      const { source, name, tags, settings } = JSON.parse(saved) as Draft;
      return {
        source: typeof source === "string" ? source : null,
        name: typeof name === "string" ? cleanName(name) : null,
        tags: Array.isArray(tags) ? cleanTags(tags) : null,
        settings: parseSettings(settings, ""),
      };
    } catch {
      // 前の版の形なら、はじめから
    }
  }
  return { source: `${BUILT_IN}standard`, name: null, tags: null, settings: { ...DEFAULTS } };
}

class Recipes {
  #mine: Array<Recipe> = $state([]);
  #marks: Array<string> = $state([]);
  draft: Draft = $state.raw(firstDraft());
  #past: Array<Draft> = $state.raw([]);
  #future: Array<Draft> = $state.raw([]);
  #merge = { key: "", at: 0 };
  /** 保存の領域が使えない */
  blocked: boolean = $state(false);

  readonly all: Array<Recipe> = $derived.by(() => {
    const { t } = i18n;
    const builtIn = PRESETS.map((preset, i): Recipe => {
      const id = BUILT_IN + preset.id;
      return {
        id,
        name: t.presets[preset.id],
        tags: preset.tags.map((tag) => t.tags[tag]),
        favorite: this.#marks.includes(id),
        settings: preset.settings,
        builtIn: true,
        createdAt: -i,
        updatedAt: -i,
      };
    });
    return [...this.#mine.toSorted((a, b) => b.createdAt - a.createdAt), ...builtIn];
  });
  readonly source: Recipe | null = $derived(this.all.find(({ id }) => id === this.draft.source) ?? null);
  readonly name: string = $derived(this.draft.name ?? this.source?.name ?? i18n.t.recipe.unnamed);
  readonly tags: Array<string> = $derived(this.draft.tags ?? this.source?.tags ?? []);
  readonly settings: Settings = $derived(this.draft.settings);
  readonly changed: boolean = $derived(
    this.source === null ||
      !sameSettings(this.source.settings, this.draft.settings) ||
      this.name !== this.source.name ||
      this.tags.join("\n") !== this.source.tags.join("\n"),
  );
  readonly canUndo: boolean = $derived(this.#past.length > 0);
  readonly canRedo: boolean = $derived(this.#future.length > 0);

  async start(): Promise<void> {
    try {
      const [mine, marks] = await Promise.all([db.all("recipes"), db.all("marks")]);
      this.#mine = mine;
      this.#marks = marks.map(({ id }) => id);
    } catch {
      this.blocked = true;
      notices.show(i18n.t.library.storageBlocked, { kind: "problem" });
    }
  }

  /** ほかのタブで保存した分を読みなおす */
  async refresh(): Promise<void> {
    if (this.blocked) {
      return;
    }
    const [mine, marks] = await Promise.all([db.all("recipes"), db.all("marks")]);
    this.#mine = mine;
    this.#marks = marks.map(({ id }) => id);
  }

  #replace(draft: Draft): void {
    notices.edited();
    this.draft = draft;
    remember(DRAFT, JSON.stringify(draft));
  }

  /** merge が同じ操作が続く間は、取り消しの 1 回にまとめる */
  change(next: Partial<Draft>, merge = ""): void {
    const now = performance.now();
    const joined = merge !== "" && merge === this.#merge.key && now - this.#merge.at < MERGE_WITHIN;
    this.#merge = { key: merge, at: now };
    if (!joined) {
      this.#past = [...this.#past, this.draft].slice(-UNDO_LIMIT);
    }
    this.#future = [];
    this.#replace({ ...this.draft, ...next });
  }

  set(settings: Settings, merge = ""): void {
    if (!sameSettings(settings, this.draft.settings)) {
      this.change({ settings }, merge);
    }
  }

  rename(name: string): void {
    const clean = cleanName(name);
    if (clean && clean !== this.name) {
      this.change({ name: clean });
    }
  }

  undo(): void {
    const last = this.#past.at(-1);
    if (!last) {
      return;
    }
    this.#past = this.#past.slice(0, -1);
    this.#future = [this.draft, ...this.#future];
    this.#merge.key = "";
    this.#replace(last);
  }

  redo(): void {
    const [next, ...rest] = this.#future;
    if (!next) {
      return;
    }
    this.#future = rest;
    this.#past = [...this.#past, this.draft];
    this.#merge.key = "";
    this.#replace(next);
  }

  select(recipe: Recipe): void {
    if (recipe.id === this.draft.source && !this.changed) {
      return;
    }
    const leaving = this.changed ? this.name : null;
    this.change({ source: recipe.id, name: null, tags: null, settings: { ...recipe.settings } });
    if (leaving !== null) {
      const { t } = i18n;
      notices.show(t.recipe.left(leaving), {
        untilEdit: true,
        action: { label: t.recipe.undone, run: () => this.undo() },
      });
    }
  }

  revert(): void {
    const { source } = this;
    if (!source) {
      return;
    }
    this.change({ name: null, tags: null, settings: { ...source.settings } });
    const { t } = i18n;
    notices.show(t.recipe.reverted, {
      untilEdit: true,
      action: { label: t.recipe.undone, run: () => this.undo() },
    });
  }

  #unique(name: string): string {
    const taken = new Set(this.all.map((recipe) => recipe.name));
    if (!taken.has(name)) {
      return name;
    }
    const base = name.replace(/ \d+$/, "").slice(0, NAME_MAX - 4);
    let count = 2;
    while (taken.has(`${base} ${count}`)) {
      count++;
    }
    return `${base} ${count}`;
  }

  #make(name: string, settings: Settings, tags: ReadonlyArray<string>, favorite = false): Recipe {
    const now = Date.now();
    return {
      id: crypto.randomUUID(),
      name: this.#unique(name),
      tags: [...tags],
      favorite,
      settings: { ...settings },
      builtIn: false,
      createdAt: now,
      updatedAt: now,
    };
  }

  async #store(recipes: ReadonlyArray<Recipe>): Promise<boolean> {
    if (this.blocked) {
      return true;
    }
    try {
      await db.putAll("recipes", recipes);
      return true;
    } catch {
      notices.show(i18n.t.library.storageFailed, { kind: "problem" });
      return false;
    }
  }

  #upsert(recipes: ReadonlyArray<Recipe>): void {
    const ids = new Set(recipes.map(({ id }) => id));
    this.#mine = [...this.#mine.filter(({ id }) => !ids.has(id)), ...recipes];
  }

  async save(): Promise<void> {
    const { source, draft } = this;
    const { t } = i18n;
    const own = source !== null && !source.builtIn ? $state.snapshot(source) : null;
    const clash = own !== null && (await this.#changedElsewhere(own));
    const recipe: Recipe =
      own && !clash
        ? { ...own, name: this.name, tags: [...this.tags], settings: { ...draft.settings }, updatedAt: Date.now() }
        : this.#make(this.name, draft.settings, this.tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    if (clash) {
      await this.refresh();
    }
    this.#upsert([recipe]);
    // 保存は取り消しの対象にしない。いまの内容の置き場所が変わるだけ
    this.#replace({ source: recipe.id, name: null, tags: null, settings: { ...recipe.settings } });
    notices.show(clash ? t.recipe.savedApart(recipe.name) : t.recipe.saved(recipe.name));
  }

  /** ほかのタブが、読んだあとに書きかえたか、消したか */
  async #changedElsewhere(own: Recipe): Promise<boolean> {
    if (this.blocked) {
      return false;
    }
    const stored = (await db.all("recipes").catch(() => [])).find(({ id }) => id === own.id);
    return stored?.updatedAt !== own.updatedAt;
  }

  /** カメラから読んだ登録などを、いまの編集に触れずに一覧へ足す */
  async add(name: string, settings: Settings, tags: ReadonlyArray<string> = []): Promise<Recipe | null> {
    const recipe = this.#make(cleanName(name) || i18n.t.recipe.unnamed, settings, tags);
    if (!(await this.#store([recipe]))) {
      return null;
    }
    this.#upsert([recipe]);
    return recipe;
  }

  async duplicate(): Promise<void> {
    const recipe = this.#make(this.name, this.draft.settings, this.tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    this.#upsert([recipe]);
    this.change({ source: recipe.id, name: null, tags: null, settings: { ...recipe.settings } });
    notices.show(i18n.t.recipe.duplicated(recipe.name));
  }

  async import(list: RecipeFile["recipes"]): Promise<void> {
    const made: Array<Recipe> = [];
    const start = Date.now();
    for (const [i, { name, tags, favorite, settings }] of list.entries()) {
      made.push({ ...this.#make(name, settings, tags, favorite), createdAt: start - i });
    }
    if (!(await this.#store(made))) {
      return;
    }
    this.#upsert(made);
    notices.show(i18n.t.library.imported(made.length));
  }

  async remove(recipe: Recipe): Promise<void> {
    if (recipe.builtIn) {
      return;
    }
    const { draft } = this;
    // 一覧から消すと、もとの名前を引けなくなる
    const name = draft.name ?? recipe.name;
    const tags = [...(draft.tags ?? recipe.tags)];
    try {
      if (!this.blocked) {
        await db.remove("recipes", recipe.id);
      }
    } catch {
      notices.show(i18n.t.library.storageFailed, { kind: "problem" });
      return;
    }
    const plain = $state.snapshot(recipe);
    this.#mine = this.#mine.filter(({ id }) => id !== recipe.id);
    // 写真に当てている内容はそのまま残し、もとのレシピだけがなくなる
    if (draft.source === recipe.id) {
      this.#replace({ ...draft, source: null, name, tags });
    }
    const { t } = i18n;
    notices.show(t.recipe.deleted(plain.name), {
      action: {
        label: t.recipe.undone,
        run: () => {
          void this.#store([plain]).then((stored) => {
            if (!stored) {
              return;
            }
            this.#upsert([plain]);
            if (draft.source === plain.id) {
              this.#replace(draft);
            }
          });
        },
      },
    });
  }

  async favorite(recipe: Recipe): Promise<void> {
    const on = !recipe.favorite;
    if (!recipe.builtIn) {
      const next = { ...$state.snapshot(recipe), favorite: on };
      if (await this.#store([next])) {
        this.#upsert([next]);
      }
      return;
    }
    this.#marks = on ? [...this.#marks, recipe.id] : this.#marks.filter((id) => id !== recipe.id);
    if (this.blocked) {
      return;
    }
    await (on ? db.put("marks", { id: recipe.id }) : db.remove("marks", recipe.id)).catch(() =>
      notices.show(i18n.t.library.storageFailed, { kind: "problem" }),
    );
  }

  /** 共有のリンクから。まだ保存していない新しいレシピとして開く */
  receive(name: string, settings: Settings, tags: ReadonlyArray<string>): void {
    this.change({ source: null, name: cleanName(name) || null, tags: [...tags], settings });
    notices.show(i18n.t.recipe.received(this.name));
  }
}

export const recipes = new Recipes();
