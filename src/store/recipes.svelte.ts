import { PRESETS } from "../recipe/presets.ts";
import { NAME_MAX, cleanName, cleanTags, parseSettings, writeRecipeFile } from "../recipe/recipe.ts";
import type { Recipe, RecipeFile } from "../recipe/recipe.ts";
import { DEFAULTS, sameSettings } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { TEXTS, i18n, remember, remembered, rememberedHere } from "../text/i18n.svelte.ts";
import { db } from "./db.ts";
import { download, fileName } from "./download.ts";
import { notices } from "./notice.svelte.ts";

/** いま写真に当てているレシピ。保存するまで、もとのレシピは変わらない */
export interface Draft {
  source: string | null;
  /** 自分のレシピを読みこんだときの更新時刻。保存するときに、ほかのタブの変更とぶつかっていないかを見る */
  base: number | null;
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
  // 同じタブを開き直したときは、そのタブで編集していた内容に戻す
  const saved = rememberedHere(DRAFT) ?? remembered(DRAFT);
  if (saved) {
    try {
      const { source, base, name, tags, settings } = JSON.parse(saved) as Draft;
      return {
        source: typeof source === "string" ? source : null,
        base: typeof base === "number" ? base : null,
        name: typeof name === "string" ? cleanName(name) : null,
        tags: Array.isArray(tags) ? cleanTags(tags) : null,
        settings: parseSettings(settings, ""),
      };
    } catch {
      // 前の版の形なら、はじめから
    }
  }
  return { source: `${BUILT_IN}standard`, base: null, name: null, tags: null, settings: { ...DEFAULTS } };
}

/** レシピをそのまま当てた、何も変えていない状態 */
const open = ({ id, builtIn, updatedAt, settings }: Recipe): Draft => ({
  source: id,
  base: builtIn ? null : updatedAt,
  name: null,
  tags: null,
  settings: { ...settings },
});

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
    }
  }

  /** ほかのタブで保存した分を読みなおす */
  async refresh(): Promise<void> {
    if (this.blocked) {
      return;
    }
    const [mine, marks] = await Promise.all([db.all("recipes"), db.all("marks")]);
    const { source, changed } = this;
    this.#mine = mine;
    this.#marks = marks.map(({ id }) => id);
    if (!source || source.builtIn) {
      return;
    }
    const now = mine.find(({ id }) => id === source.id);
    if (!now) {
      this.#orphan(source);
    } else if (!changed && now.updatedAt !== this.draft.base) {
      // 手を加えていなければ、ほかのタブで保存した内容に合わせる
      this.#replace(open(now));
    }
  }

  #replace(draft: Draft): void {
    notices.edited();
    this.#keep(draft);
  }

  #keep(draft: Draft): void {
    this.draft = draft;
    remember(DRAFT, JSON.stringify(draft), true);
  }

  /** 取り消しの履歴も含めて、あるレシピをもとにした編集をすべて書きかえる */
  #eachFrom(source: string, change: (draft: Draft) => Draft): void {
    const update = (draft: Draft) => (draft.source === source ? change(draft) : draft);
    this.#past = this.#past.map(update);
    this.#future = this.#future.map(update);
    this.#keep(update(this.draft));
  }

  /** もとのレシピが一覧からなくなっても、写真に当てている内容と名前は残す。レシピが戻れば、またつながる */
  #orphan({ id, name, tags }: Recipe): void {
    this.#eachFrom(id, (draft) => ({ ...draft, name: draft.name ?? name, tags: draft.tags ?? [...tags] }));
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
    this.#leaveFor(open(recipe));
  }

  /** 標準の値から、新しいレシピを作り始める */
  create(): void {
    this.#leaveFor({ source: null, base: null, name: null, tags: [], settings: { ...DEFAULTS } });
  }

  /** 保存していない変更があれば、戻れるように知らせてから移る */
  #leaveFor(next: Draft): void {
    const leaving = this.changed ? this.name : null;
    this.change(next);
    if (leaving !== null) {
      const { t } = i18n;
      notices.show(t.recipe.left(leaving), {
        untilEdit: true,
        action: { label: t.recipe.back, run: () => this.undo() },
      });
    }
  }

  revert(): void {
    const { source } = this;
    if (!source) {
      return;
    }
    this.change(open(source));
    const { t } = i18n;
    notices.show(t.recipe.reverted, {
      untilEdit: true,
      action: { label: t.recipe.undone, run: () => this.undo() },
    });
  }

  #unique(name: string, others: ReadonlyArray<Recipe>): string {
    const taken = new Set([...this.all, ...others].map((recipe) => recipe.name));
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

  /** others は、まだ一覧に入れていないレシピ。名前が重ならないように見る */
  #make(name: string, settings: Settings, tags: ReadonlyArray<string>, others: ReadonlyArray<Recipe> = []): Recipe {
    const now = Date.now();
    return {
      id: crypto.randomUUID(),
      name: this.#unique(name, others),
      tags: [...tags],
      favorite: false,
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

  /** 保存の領域が使えないときは、保存したとは言わず、書き出せるようにする */
  #announce(recipe: Recipe, text: string): void {
    const { t } = i18n;
    if (!this.blocked) {
      notices.show(text);
      return;
    }
    const plain = $state.snapshot(recipe);
    notices.show(t.recipe.notStored(recipe.name), {
      kind: "problem",
      action: {
        label: t.recipe.export,
        run: () => download(`${fileName(plain.name)}.json`, writeRecipeFile([plain])),
      },
    });
  }

  #upsert(recipes: ReadonlyArray<Recipe>): void {
    const ids = new Set(recipes.map(({ id }) => id));
    this.#mine = [...this.#mine.filter(({ id }) => !ids.has(id)), ...recipes];
  }

  #saving = false;

  async save(): Promise<void> {
    // 保存が終わる前にもう一度押されても、2 つに増やさない
    if (this.#saving) {
      return;
    }
    this.#saving = true;
    try {
      await this.#save();
    } finally {
      this.#saving = false;
    }
  }

  async #save(): Promise<void> {
    const { source, draft } = this;
    const { t } = i18n;
    const changes = { name: this.name, tags: [...this.tags], settings: { ...draft.settings } };
    let recipe: Recipe | null = null;
    if (source && !source.builtIn) {
      try {
        recipe = await this.#overwrite($state.snapshot(source), draft.base, changes);
      } catch {
        notices.show(t.library.storageFailed, { kind: "problem" });
        return;
      }
    }
    // 保存を待つ間に編集していれば、その編集を残す
    const untouched = () => this.draft === draft;
    const apart = source !== null && !source.builtIn && recipe === null;
    if (recipe) {
      // 保存する前の状態へ取り消しても、同じレシピの続きとして保存できるようにする
      const { id, updatedAt } = recipe;
      const still = untouched();
      this.#eachFrom(id, (item) => (item.base === draft.base ? { ...item, base: updatedAt } : item));
      this.#upsert([recipe]);
      if (still) {
        this.#replace(open(recipe));
      }
    } else {
      if (apart) {
        await this.refresh().catch(() => undefined);
      }
      recipe = this.#make(changes.name, changes.settings, changes.tags);
      if (!(await this.#store([recipe]))) {
        return;
      }
      this.#upsert([recipe]);
      if (untouched()) {
        // 保存は取り消しの対象にしない。いまの内容の置き場所が変わるだけ
        this.#replace(open(recipe));
      } else if (this.draft.source === draft.source) {
        this.#replace({ ...this.draft, source: recipe.id, base: recipe.updatedAt });
      }
    }
    this.#announce(recipe, apart ? t.recipe.savedApart(recipe.name) : t.recipe.saved(recipe.name));
  }

  /** 編集を始めたときから変わっていなければ書きかえる。ほかのタブで変わったか消されていれば null */
  async #overwrite(
    own: Recipe,
    base: number | null,
    changes: Pick<Recipe, "name" | "tags" | "settings">,
  ): Promise<Recipe | null> {
    const change = (stored: Recipe): Recipe | null =>
      stored.updatedAt === base
        ? { ...stored, ...changes, updatedAt: Math.max(Date.now(), stored.updatedAt + 1) }
        : null;
    return this.blocked ? change(own) : db.amend("recipes", own.id, change);
  }

  /** カメラから読んだ登録などを、いまの編集に触れずに一覧へ足す */
  async add(
    name: string,
    settings: Settings,
    tags: ReadonlyArray<string>,
    done: (name: string) => string,
  ): Promise<void> {
    const recipe = this.#make(cleanName(name) || i18n.t.recipe.unnamed, settings, tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    this.#upsert([recipe]);
    this.#announce(recipe, done(recipe.name));
  }

  async duplicate(): Promise<void> {
    const recipe = this.#make(this.name, this.draft.settings, this.tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    this.#upsert([recipe]);
    this.change(open(recipe));
    this.#announce(recipe, i18n.t.recipe.duplicated(recipe.name));
  }

  /** 名前、タグ、設定が同じレシピ。付属レシピは、別の言語で書き出したものも同じとみなす */
  #same({ name, tags, settings }: RecipeFile["recipes"][number]): Recipe | undefined {
    return this.all.find((recipe) => {
      if (!sameSettings(recipe.settings, settings)) {
        return false;
      }
      const preset = recipe.builtIn ? PRESETS.find(({ id }) => recipe.id === BUILT_IN + id) : undefined;
      return preset
        ? Object.values(TEXTS).some(({ presets }) => presets[preset.id] === name)
        : recipe.name === name && recipe.tags.join("\n") === tags.join("\n");
    });
  }

  /** 同じ内容のレシピは増やさない。保存できなければ null */
  async import(list: RecipeFile["recipes"]): Promise<{ added: Array<Recipe>; same: number } | null> {
    const added: Array<Recipe> = [];
    const starred: Array<Recipe> = [];
    const start = Date.now();
    let same = 0;
    for (const item of list) {
      const existing = this.#same(item);
      if (existing) {
        same++;
        if (item.favorite && !existing.favorite) {
          starred.push(existing);
        }
        continue;
      }
      added.push({
        ...this.#make(item.name, item.settings, item.tags, added),
        favorite: item.favorite,
        createdAt: start - added.length,
      });
    }
    if (added.length > 0 && !(await this.#store(added))) {
      return null;
    }
    this.#upsert(added);
    for (const recipe of starred) {
      await this.favorite(recipe);
    }
    return { added, same };
  }

  /** 読み込んだばかりのレシピを、一覧から外す */
  async withdraw(list: ReadonlyArray<Recipe>): Promise<void> {
    const ids = new Set(list.map(({ id }) => id));
    try {
      if (!this.blocked) {
        await Promise.all([...ids].map(async (id) => db.remove("recipes", id)));
      }
    } catch {
      notices.show(i18n.t.library.storageFailed, { kind: "problem" });
      return;
    }
    const { source } = this;
    this.#mine = this.#mine.filter(({ id }) => !ids.has(id));
    if (source && ids.has(source.id)) {
      this.#orphan(source);
    }
  }

  async remove(recipe: Recipe): Promise<void> {
    if (recipe.builtIn) {
      return;
    }
    let plain = $state.snapshot(recipe);
    try {
      if (!this.blocked) {
        // ほかのタブで変わっていれば、その内容を取り消しのために持つ
        plain = (await db.take("recipes", recipe.id)) ?? plain;
      }
    } catch {
      notices.show(i18n.t.library.storageFailed, { kind: "problem" });
      return;
    }
    const at = this.all.findIndex(({ id }) => id === recipe.id);
    const isOpen = this.draft.source === recipe.id;
    this.#mine = this.#mine.filter(({ id }) => id !== recipe.id);
    this.#orphan(recipe);
    // 消したレシピが編集の画面に残らないように、隣のレシピを開く
    const next = this.all[at] ?? this.all[0];
    if (isOpen && next) {
      this.change(open(next));
    }
    const { draft } = this;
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
            if (isOpen && this.draft === draft) {
              this.undo();
            }
          });
        },
      },
    });
  }

  async favorite(recipe: Recipe): Promise<void> {
    const on = !recipe.favorite;
    if (!recipe.builtIn) {
      try {
        const change = (stored: Recipe): Recipe => ({ ...stored, favorite: on });
        const next = this.blocked ? change($state.snapshot(recipe)) : await db.amend("recipes", recipe.id, change);
        if (next) {
          this.#mine = this.#mine.map((item) => (item.id === next.id ? { ...item, favorite: on } : item));
        } else {
          await this.refresh();
        }
      } catch {
        notices.show(i18n.t.library.storageFailed, { kind: "problem" });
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
    this.change({ source: null, base: null, name: cleanName(name) || null, tags: [...tags], settings });
    notices.show(i18n.t.recipe.received(this.name));
  }
}

export const recipes = new Recipes();
