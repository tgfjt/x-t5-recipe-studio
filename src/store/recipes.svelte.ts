import { PRESETS } from "../recipe/presets.ts";
import { NAME_MAX, TAGS_MAX, cleanName, cleanTags, parseSettings, writeRecipeFile } from "../recipe/recipe.ts";
import type { Recipe, RecipeFile } from "../recipe/recipe.ts";
import { DEFAULTS, sameSettings } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { TEXTS, i18n, remember, remembered, rememberedHere, localTags } from "../text/i18n.svelte.ts";
import { db } from "./db.ts";
import type { Mark } from "./db.ts";
import { download, fileName } from "./download.ts";
import { SharedEdits, editKeyOf } from "./edits.ts";
import { notices, undoAction } from "./notice.svelte.ts";
import { noteUnwritten, takeUnwritten } from "./unwritten.ts";
import type { Failure } from "../text/ja.ts";

/** いま写真に当てているレシピ。保存するまで、もとのレシピは変わらない */
export interface Draft {
  source: string;
  /** 自分のレシピを読みこんだときの更新時刻。保存するときに、ほかのタブの変更とぶつかっていないかを見る */
  base: number | null;
  /** null のときは、もとのレシピの名前 */
  name: string | null;
  tags: Array<string> | null;
  settings: Settings;
}

interface History {
  past: Array<Draft>;
  future: Array<Draft>;
}

const DRAFT = "test-strip.draft";
const UNDO_LIMIT = 200;
const MERGE_WITHIN = 900;
const BUILT_IN = "built-in:";
/** まだ一度も保存していないレシピ */
const NEW = "new:";
/** 付属レシピのタグを変えたときの記録。お気に入りのしるしと同じ場所に置く */
const TAGGED = "tags:";
const newSource = () => NEW + crypto.randomUUID();

function readDraft({ source, base, name, tags, settings }: Draft): Draft {
  return {
    source: typeof source === "string" ? source : newSource(),
    base: typeof base === "number" ? base : null,
    name: typeof name === "string" ? cleanName(name) : null,
    tags: Array.isArray(tags) ? cleanTags(tags) : null,
    settings: parseSettings(settings, "", true),
  };
}

/** 形の壊れた編集は null */
function readable(value: unknown): Draft | null {
  try {
    return readDraft(value as Draft);
  } catch {
    return null;
  }
}
function parsed(text: string | null): Draft | null {
  try {
    return text === null ? null : readable(JSON.parse(text));
  } catch {
    return null;
  }
}
const isFrom = (a: Draft, b: Draft): boolean => a.source === b.source;

function firstDraft(): Draft {
  // 同じタブを開き直したときは、そのタブで編集していた内容に戻す
  const saved = rememberedHere(DRAFT) ?? remembered(DRAFT);
  if (saved) {
    try {
      return readDraft(JSON.parse(saved) as Draft);
    } catch {
      // 前の版の形なら、はじめから
    }
  }
  return { source: `${BUILT_IN}standard`, base: null, name: null, tags: null, settings: { ...DEFAULTS } };
}

/** 名前、タグ、設定が同じ編集 */
const isSameEdit = (a: Draft, b: Draft): boolean =>
  a.name === b.name && a.tags?.join("\n") === b.tags?.join("\n") && sameSettings(a.settings, b.settings);

/** 作り始めただけで、まだ何も決めていない */
const isBlank = ({ source, name, tags, settings }: Draft): boolean =>
  source.startsWith(NEW) && name === null && !tags?.length && sameSettings(settings, DEFAULTS);

/** レシピをそのまま当てた、何も変えていない状態 */
const open = ({ id, builtIn, updatedAt, settings }: Recipe): Draft => ({
  source: id,
  base: builtIn ? null : updatedAt,
  name: null,
  tags: null,
  settings: { ...settings },
});

/** 付属レシピのもとの定義 */
export const presetOf = ({ id }: Recipe): (typeof PRESETS)[number] | undefined =>
  PRESETS.find((preset) => id === BUILT_IN + preset.id);

/** 保存できなかったレシピを、ファイルに書き出すボタン */
const exportOf = (recipe: Recipe) => ({
  label: () => i18n.t.recipe.export,
  run: () => download(`${fileName(recipe.name)}.json`, writeRecipeFile([recipe])),
});

export interface Imported {
  added: Array<Recipe>;
  /** すでに一覧にあった数 */
  same: number;
  /** すでに一覧にあったレシピの、お気に入りとタグもすべて付けられた */
  isComplete: boolean;
  /** 読み込んで変わったものを、すべて元に戻す。何も変わっていなければ null */
  undo: (() => Promise<void>) | null;
}

/** 重なりを避けるために付いた番号を除いた名前 */
const withoutNumber = (name: string) => name.replace(/ \d+$/, "");

class Recipes {
  #mine: Array<Recipe> = $state([]);
  #marks: Array<Mark> = $state.raw([]);
  draft: Draft = $state.raw(firstDraft());
  /** ほかのレシピへ移るときに残した、保存していない編集。レシピごとに 1 つ */
  #kept: ReadonlyArray<Draft> = $state.raw([]);
  readonly #shared = new SharedEdits();
  #started = false;
  #past: Array<Draft> = $state.raw([]);
  #future: Array<Draft> = $state.raw([]);
  /** ほかのレシピの、取り消しとやり直しの履歴。レシピの切りかえは取り消しの対象にしない */
  readonly #histories = new Map<string, History>();
  #merge = { key: "", at: 0 };
  /** 保存の領域が使えない */
  blocked: boolean = $state(false);
  /** 保存していない変更を残せないことを、もう知らせた */
  #isUnkept = false;

  readonly all: Array<Recipe> = $derived.by(() => {
    const { t } = i18n;
    const builtIn = PRESETS.map((preset, i): Recipe => {
      const id = BUILT_IN + preset.id;
      return {
        id,
        name: t.presets[preset.id],
        tags: localTags(
          this.#marks.find((mark) => mark.id === TAGGED + id)?.tags ?? preset.tags.map((tag) => t.tags[tag]),
        ),
        favorite: this.#marks.some((mark) => mark.id === id),
        settings: preset.settings,
        builtIn: true,
        createdAt: -i,
        updatedAt: -i,
      };
    });
    const mine = this.#mine.map((recipe) => ({ ...recipe, tags: localTags(recipe.tags) }));
    return [...mine.toSorted((a, b) => b.createdAt - a.createdAt), ...builtIn];
  });
  readonly source: Recipe | null = $derived(this.all.find(({ id }) => id === this.draft.source) ?? null);
  readonly name: string = $derived(this.draft.name ?? this.source?.name ?? i18n.t.recipe.unnamed);
  readonly tags: Array<string> = $derived(localTags(this.draft.tags ?? this.source?.tags ?? []));
  readonly settings: Settings = $derived(this.draft.settings);
  readonly changed: boolean = $derived(
    this.source === null ||
      !sameSettings(this.source.settings, this.draft.settings) ||
      this.name !== this.source.name ||
      this.tags.join("\n") !== this.source.tags.join("\n"),
  );
  /** 一覧にない、まだ保存していないレシピ */
  readonly unsaved: Array<Recipe> = $derived(
    [this.draft, ...this.#kept]
      .flatMap((draft): Array<Recipe> => {
        if (isBlank(draft) || this.all.some(({ id }) => id === draft.source)) {
          return [];
        }
        return [
          {
            id: draft.source,
            name: draft.name ?? i18n.t.recipe.unnamed,
            tags: localTags(draft.tags ?? []),
            favorite: false,
            settings: draft.settings,
            builtIn: false,
            createdAt: 0,
            updatedAt: 0,
          },
        ];
      })
      .toSorted((a, b) => a.id.localeCompare(b.id)),
  );
  readonly canUndo: boolean = $derived(this.#past.length > 0);
  readonly canRedo: boolean = $derived(this.#future.length > 0);

  async start(): Promise<void> {
    try {
      const [mine, marks] = await Promise.all([db.all("recipes"), db.all("marks")]);
      this.#mine = mine;
      this.#marks = marks;
    } catch {
      this.blocked = true;
    }
    this.reloadEdits();
    this.#started = true;
    this.#share();
    await this.#finishMarks();
  }

  /** 前に開いたとき、保存が終わる前にページが閉じられたお気に入りとタグを、保存する */
  async #finishMarks(): Promise<void> {
    if (this.blocked) {
      return;
    }
    const isDone: Array<boolean> = [];
    for (const { recipe: id, favorite, added = [], removed = [] } of takeUnwritten()) {
      const find = () => this.all.find((item) => item.id === id);
      const recipe = find();
      if (recipe && favorite !== undefined) {
        isDone.push(await this.#favorite(recipe, favorite));
      }
      const latest = find();
      if (latest && added.length + removed.length > 0) {
        const kept = latest.tags.filter((tag) => !removed.includes(tag));
        isDone.push(await this.#tag(latest, cleanTags([...new Set([...kept, ...added])])));
      }
    }
    if (isDone.includes(false)) {
      notices.fail(() => i18n.t.failures.favoriteNotSaved);
    }
  }

  /**
   * 保存していない編集を読みなおす。1 つのレシピの編集は、どのタブでも同じ内容にする。
   * key は、ほかのタブで変わった保存のキー
   */
  reloadEdits(key: string | null = null): void {
    const { draft } = this;
    const last = parsed(this.#shared.seen(draft.source));
    const wasShared = last !== null && isSameEdit(last, draft);
    const isOwn = this.changed && !wasShared;
    const drafts = this.#shared.read();
    if (!drafts) {
      return;
    }
    // 読めない編集が 1 件あっても、ほかの編集は残す
    const edits = drafts.map((item) => readable(item)).filter((item) => item !== null);
    // ブラウザに残せなかった編集は、この画面にしかない
    const unkept = this.#isUnkept ? this.#kept.filter((item) => !edits.some((other) => isFrom(item, other))) : [];
    this.#kept = [...edits.filter((item) => !isFrom(item, draft)), ...unkept];
    if (edits.length < drafts.length) {
      notices.fail(() => i18n.t.failures.editsUnreadable);
    }
    const theirs = edits.find((item) => isFrom(item, draft));
    if (theirs && !isSameEdit(theirs, draft)) {
      if (isOwn) {
        this.#part(draft, theirs);
      } else {
        this.#follow(theirs);
      }
    } else if (!theirs && wasShared && key === editKeyOf(draft.source)) {
      void this.#followSaved(draft);
    }
  }

  /** ほかのタブでの変更に合わせる。このタブで見ていた内容には、取り消しで戻れる */
  #follow(theirs: Draft): void {
    if (this.#started) {
      this.change(theirs, "elsewhere");
      const text = () => i18n.t.recipe.followed;
      // 別のタブでスライダーを動かしている間、同じ知らせを出し直さない
      if (notices.current?.text() === text()) {
        notices.hold(false);
      } else {
        notices.show(text);
      }
    } else {
      this.#keep(theirs);
    }
  }

  /** ほかのタブで、いまの編集が保存されたか、破棄されたとき */
  async #followSaved(draft: Draft): Promise<void> {
    await this.refresh().catch(() => undefined);
    // レシピごと削除されていれば、編集はこのタブに残す
    if (this.draft === draft && this.source && this.changed) {
      this.#follow(open(this.source));
    }
  }

  /** ほかのタブの編集とぶつかったとき、このタブの編集を未保存の新しいレシピに分け、どちらも残す */
  #part(own: Draft, theirs: Draft): void {
    const recipe = this.all.find(({ id }) => id === own.source);
    const original = own.name ?? recipe?.name ?? i18n.t.recipe.unnamed;
    const name = this.#unique(original, this.unsaved);
    const tags = own.tags ?? recipe?.tags ?? [];
    const source = newSource();
    const move = (item: Draft): Draft => ({
      ...item,
      source,
      base: null,
      name: item === own ? name : (item.name ?? name),
      tags: [...(item.tags ?? tags)],
    });
    const others = this.#kept.filter((item) => !isFrom(item, own));
    if (own === this.draft) {
      this.#past = this.#past.map(move);
      this.#future = this.#future.map(move);
      this.#kept = [theirs, ...others];
      this.#keep(move(own));
    } else {
      this.#keepEdits([theirs, move(own), ...others]);
    }
    notices.show(() => i18n.t.recipe.parted(original, name), { kind: "problem" });
  }

  /** いまの編集も含めて残す。2 つのタブを閉じても、どちらの編集も失わない */
  #share(): void {
    // 自分のレシピを読みおわるまでは、変更があるかどうかが分からない
    if (!this.#started) {
      return;
    }
    const { draft, changed } = this;
    const others = this.#kept.filter(({ source }) => source !== draft.source);
    const wanted = changed && !isBlank(draft) ? [draft, ...others] : others;
    for (const item of wanted) {
      const theirs = parsed(this.#shared.unseen(item.source));
      if (theirs && !isSameEdit(theirs, item)) {
        // 分けたあとの内容で、もう一度ここに来る
        this.#part(item, theirs);
        return;
      }
    }
    const isKept = this.#shared.write(wanted);
    // 保存の領域がまったく使えないときは、画面の上に出しつづけている
    if (!isKept && !this.#isUnkept && !this.blocked) {
      notices.fail(() => i18n.t.failures.editsNotKept);
    }
    this.#isUnkept = !isKept;
  }

  /** ほかのタブで保存した分を読みなおす */
  async refresh(): Promise<void> {
    if (this.blocked) {
      return;
    }
    const [mine, marks] = await Promise.all([db.all("recipes"), db.all("marks")]);
    const { source, changed } = this;
    const gone = this.#mine.filter(({ id }) => !mine.some((item) => item.id === id));
    this.#mine = mine;
    this.#marks = marks;
    for (const recipe of gone) {
      this.#orphan(recipe);
    }
    const now = mine.find(({ id }) => id === source?.id);
    if (!now || now.updatedAt === this.draft.base) {
      return;
    }
    if (!changed) {
      // 手を加えていなければ、ほかのタブで保存した内容に合わせる
      this.#replace(open(now));
    } else if (!this.changed) {
      // ほかのタブで保存されたのは、このタブにも反映していた編集。続きは、同じレシピに上書きできる
      const { base } = this.draft;
      this.#eachFrom(now.id, (draft) => (draft.base === base ? { ...draft, base: now.updatedAt } : draft));
      this.#replace(open(now));
    }
  }

  #replace(draft: Draft): void {
    const { draft: leaving, changed } = this;
    if (draft.source !== leaving.source) {
      const others = this.#kept.filter(({ source }) => source !== leaving.source && source !== draft.source);
      this.#keepEdits(changed && !isBlank(leaving) ? [leaving, ...others] : others);
      this.#histories.set(leaving.source, { past: this.#past, future: this.#future });
      ({ past: this.#past, future: this.#future } = this.#histories.get(draft.source) ?? { past: [], future: [] });
      this.#merge.key = "";
    }
    this.#keep(draft);
  }

  #keep(draft: Draft): void {
    this.draft = draft;
    remember(DRAFT, JSON.stringify(draft), true);
    this.#share();
  }

  #keepEdits(kept: ReadonlyArray<Draft>): void {
    this.#kept = kept;
    this.#share();
  }

  #forgetEdits(source: string): void {
    this.#keepEdits(this.#kept.filter((draft) => draft.source !== source));
  }

  /** そのレシピの、保存していない編集。なければ null */
  editsOf({ id }: Recipe): Draft | null {
    if (id === this.draft.source) {
      return this.changed ? this.draft : null;
    }
    return this.#kept.find(({ source }) => source === id) ?? null;
  }

  /** 取り消しの履歴も含めて、あるレシピをもとにした編集をすべて書きかえる */
  #eachFrom(source: string, change: (draft: Draft) => Draft): void {
    const update = (draft: Draft) => (draft.source === source ? change(draft) : draft);
    this.#past = this.#past.map(update);
    this.#future = this.#future.map(update);
    const { past, future } = this.#histories.get(source) ?? { past: [], future: [] };
    this.#histories.set(source, { past: past.map(update), future: future.map(update) });
    this.#keepEdits(this.#kept.map(update));
    this.#keep(update(this.draft));
  }

  /** もとのレシピが一覧からなくなっても、写真に当てている内容と名前は残す。レシピが戻れば、またつながる */
  #orphan({ id, name, tags }: Recipe): void {
    this.#eachFrom(id, (draft) => ({ ...draft, name: draft.name ?? name, tags: draft.tags ?? [...tags] }));
  }

  /** merge が同じ操作が続く間は、取り消しの 1 回にまとめる */
  change(next: Partial<Draft>, merge = ""): void {
    notices.edited();
    if (next.source !== undefined && next.source !== this.draft.source) {
      this.#replace({ ...this.draft, ...next });
      return;
    }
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
    notices.edited();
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
    notices.edited();
    this.#future = rest;
    this.#past = [...this.#past, this.draft];
    this.#merge.key = "";
    this.#replace(next);
  }

  /** 保存していない編集があれば、その続きを開く */
  select(recipe: Recipe): void {
    if (recipe.id !== this.draft.source) {
      this.change(this.#kept.find(({ source }) => source === recipe.id) ?? open(recipe));
    }
  }

  /** 標準の値から、新しいレシピを作り始める */
  create(): void {
    this.change({ source: newSource(), base: null, name: null, tags: [], settings: { ...DEFAULTS } });
  }

  revert(): void {
    const { source } = this;
    if (!source) {
      return;
    }
    this.change(open(source));
    notices.show(() => i18n.t.recipe.reverted, {
      untilEdit: true,
      action: undoAction(() => this.undo(), true),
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

  async #store(
    recipes: ReadonlyArray<Recipe>,
    failure: () => Failure = () => i18n.t.failures.recipeNotAdded,
  ): Promise<boolean> {
    if (this.blocked) {
      return true;
    }
    // 空き容量が減ったときに、ブラウザがレシピを消さないように頼む。断られても保存は続ける
    void navigator.storage?.persist?.().catch(() => undefined);
    try {
      await db.putAll("recipes", recipes);
      return true;
    } catch {
      notices.fail(failure);
      return false;
    }
  }

  /** 保存の領域が使えないときは、保存したとは言わず、書き出せるようにする */
  #announce(recipe: Recipe, text: () => string | ReadonlyArray<string>): void {
    if (!this.blocked) {
      notices.show(text);
      return;
    }
    const plain = $state.snapshot(recipe);
    notices.show(() => i18n.t.recipe.notStored(plain.name), { kind: "problem", action: exportOf(plain) });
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
    const changes = { name: this.name, tags: draft.tags && [...this.tags], settings: { ...draft.settings } };
    let recipe: Recipe | null = null;
    const builtIn = source?.builtIn ? source : null;
    if (source && !source.builtIn) {
      try {
        recipe = await this.#overwrite($state.snapshot(source), draft.base, changes);
      } catch {
        notices.fail(() => i18n.t.failures.recipeNotSaved);
        return;
      }
    }
    // 保存を待つ間に編集していれば、その編集を残す
    const untouched = () => this.draft === draft;
    const apart = source !== null && !source.builtIn && recipe === null;
    let isGone = false;
    if (recipe) {
      // 保存する前の状態へ取り消しても、同じレシピの続きとして保存できるようにする
      const { id, updatedAt } = recipe;
      const still = untouched();
      this.#keepEdits(this.#kept.filter((item) => item !== draft));
      this.#eachFrom(id, (item) => (item.base === draft.base ? { ...item, base: updatedAt } : item));
      this.#upsert([recipe]);
      if (still) {
        this.#replace(open(recipe));
      }
    } else {
      if (apart) {
        await this.refresh().catch(() => undefined);
        isGone = !this.#mine.some(({ id }) => id === source.id);
      }
      recipe = this.#make(changes.name, changes.settings, this.tags);
      if (!(await this.#store([recipe], () => i18n.t.failures.recipeNotSaved))) {
        return;
      }
      this.#upsert([recipe]);
      if (this.draft.source === draft.source) {
        // 保存は取り消しの対象にしない。いまの内容の置き場所が変わるだけなので、履歴も移す
        const { id: source, updatedAt: base } = recipe;
        const move = (item: Draft): Draft => ({ ...item, source, base });
        this.#histories.set(source, { past: this.#past.map(move), future: this.#future.map(move) });
        this.#replace(untouched() ? open(recipe) : move(this.draft));
      }
      this.#histories.delete(draft.source);
      this.#forgetEdits(draft.source);
    }
    const { name } = recipe;
    this.#announce(recipe, () => {
      const { savedAgain, savedApart, savedFrom, saved } = i18n.t.recipe;
      if (apart) {
        return (isGone ? savedAgain : savedApart)(name);
      }
      return builtIn ? savedFrom(builtIn.name, name) : saved(name);
    });
  }

  /** 編集を始めたときから変わっていなければ書きかえる。ほかのタブで変わったか消されていれば null */
  async #overwrite(
    own: Recipe,
    base: number | null,
    { tags, ...changes }: Pick<Recipe, "name" | "settings"> & Pick<Draft, "tags">,
  ): Promise<Recipe | null> {
    const change = (stored: Recipe): Recipe | null =>
      stored.updatedAt === base
        ? { ...stored, ...changes, tags: tags ?? stored.tags, updatedAt: Math.max(Date.now(), stored.updatedAt + 1) }
        : null;
    return this.blocked ? change(own) : db.amend("recipes", own.id, change);
  }

  /** カメラから読んだ登録などを、いまの編集に触れずに一覧へ足す */
  async add(
    name: string,
    settings: Settings,
    tags: ReadonlyArray<string>,
    done: () => (name: string) => string | ReadonlyArray<string>,
  ): Promise<void> {
    const recipe = this.#make(cleanName(name) || i18n.t.recipe.unnamed, settings, tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    this.#upsert([recipe]);
    this.#announce(recipe, () => done()(recipe.name));
  }

  async duplicate(): Promise<void> {
    const recipe = this.#make(this.name, this.draft.settings, this.tags);
    if (!(await this.#store([recipe]))) {
      return;
    }
    this.#upsert([recipe]);
    this.change(open(recipe));
    this.#announce(recipe, () => i18n.t.recipe.duplicated(recipe.name));
  }

  /** 名前、タグ、設定が同じレシピ。名前が重なって番号が付いたものも同じとみなす。付属レシピは、別の言語で書き出したものも同じとみなす */
  #same({ name, tags, settings }: RecipeFile["recipes"][number]): Recipe | undefined {
    return this.all.find((recipe) => {
      if (!sameSettings(recipe.settings, settings)) {
        return false;
      }
      const preset = presetOf(recipe);
      return preset
        ? Object.values(TEXTS).some(({ presets }) => presets[preset.id] === name)
        : withoutNumber(recipe.name) === withoutNumber(name) && recipe.tags.join("\n") === localTags(tags).join("\n");
    });
  }

  /** 同じ内容のレシピは増やさない。保存できなければ null */
  async import(list: RecipeFile["recipes"]): Promise<Imported | null> {
    const added: Array<Recipe> = [];
    const starred: Array<Recipe> = [];
    const tagged: Array<[recipe: Recipe, tags: Array<string>]> = [];
    const start = Date.now();
    let same = 0;
    for (const item of list) {
      const existing = this.#same(item);
      if (existing) {
        same++;
        if (item.favorite && !existing.favorite) {
          starred.push(existing);
        }
        const tags = localTags([...existing.tags, ...item.tags]);
        if (existing.builtIn && tags.length > existing.tags.length) {
          tagged.push([existing, tags.slice(0, TAGS_MAX)]);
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
    const isDone: Array<boolean> = [];
    for (const recipe of starred) {
      isDone.push(await this.#favorite(recipe, true));
    }
    for (const [recipe, tags] of tagged) {
      isDone.push(await this.#tag(recipe, tags));
    }
    const isChanged = added.length > 0 || isDone.includes(true);
    const undo = async () => {
      await this.#withdraw(added);
      const undone = [
        ...(await Promise.all(starred.map(async (recipe) => this.#favorite(recipe, false)))),
        ...(await Promise.all(tagged.map(async ([recipe]) => this.#tag(recipe, recipe.tags)))),
      ];
      if (undone.includes(false)) {
        notices.fail(() => i18n.t.failures.favoriteNotSaved);
      }
    };
    return { added, same, isComplete: !isDone.includes(false), undo: isChanged ? undo : null };
  }

  /** 読み込んだばかりのレシピを、一覧から外す */
  async #withdraw(list: ReadonlyArray<Recipe>): Promise<void> {
    const ids = new Set(list.map(({ id }) => id));
    try {
      if (!this.blocked) {
        await Promise.all([...ids].map(async (id) => db.remove("recipes", id)));
      }
    } catch {
      notices.fail(() => i18n.t.failures.recipeNotDeleted);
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
      notices.fail(() => i18n.t.failures.recipeNotDeleted);
      return;
    }
    const at = this.all.findIndex(({ id }) => id === recipe.id);
    const isOpen = this.draft.source === recipe.id;
    const edits = this.editsOf(recipe);
    this.#mine = this.#mine.filter(({ id }) => id !== recipe.id);
    this.#orphan(recipe);
    // 消したレシピが編集の画面に残らないように、隣のレシピを開く
    const next = this.all[at] ?? this.all[0];
    if (isOpen && next) {
      this.#replace(open(next));
    }
    this.#forgetEdits(recipe.id);
    const { draft } = this;
    const putBack = async () => {
      try {
        if (!this.blocked) {
          await db.put("recipes", plain);
        }
      } catch {
        notices.fail(() => i18n.t.failures.recipeNotPutBack(plain.name), { action: exportOf(plain) });
        return;
      }
      this.#upsert([plain]);
      if (isOpen && this.draft === draft) {
        this.#replace(edits ?? open(plain));
      } else if (edits && this.draft.source !== recipe.id) {
        this.#keepEdits([edits, ...this.#kept.filter(({ source }) => source !== recipe.id)]);
      }
    };
    notices.removed(
      () => i18n.t.recipe.deleted(plain.name),
      () => putBack(),
    );
  }

  /** まだ保存していないレシピを捨てる */
  discard(): void {
    const { name, draft } = this;
    const next = this.all[0];
    if (!next) {
      return;
    }
    this.#replace(open(next));
    this.#forgetEdits(draft.source);
    notices.removed(
      () => i18n.t.recipe.deleted(name),
      () => this.#replace(draft),
    );
  }

  async favorite(recipe: Recipe): Promise<void> {
    if (!(await this.#favorite(recipe, !recipe.favorite))) {
      notices.fail(() => i18n.t.failures.favoriteNotSaved);
    }
  }

  /** 保存できなければ、画面も変えずに false を返す */
  async #favorite(recipe: Recipe, on: boolean): Promise<boolean> {
    const written = noteUnwritten({ recipe: recipe.id, favorite: on });
    const isSaved = await (recipe.builtIn
      ? this.#mark(recipe.id, () => (on ? { id: recipe.id } : null))
      : this.#amend(recipe, (stored) => ({ ...stored, favorite: on })));
    written();
    return isSaved;
  }

  /** 自分のレシピのお気に入りとタグを、保存していない編集に触れずに変える */
  async #amend({ id }: Recipe, change: (stored: Recipe) => Recipe): Promise<boolean> {
    const before = this.#mine;
    this.#mine = before.map((item) => (item.id === id ? change(item) : item));
    if (this.blocked) {
      return true;
    }
    try {
      if (!(await db.amend("recipes", id, change))) {
        await this.refresh();
        notices.fail(() => i18n.t.failures.recipeGone);
      }
      return true;
    } catch {
      const old = before.find((item) => item.id === id);
      this.#mine = this.#mine.map((item) =>
        item.id === id && old ? { ...item, favorite: old.favorite, tags: old.tags } : item,
      );
      return false;
    }
  }

  /** 付属レシピについての記録を書きかえる。change が null を返せば消す */
  async #mark(id: string, change: (stored: Mark | null) => Mark | null): Promise<boolean> {
    const before = this.#marks.find((item) => item.id === id) ?? null;
    const put = (now: Mark | null) => {
      const others = this.#marks.filter((item) => item.id !== id);
      this.#marks = now ? [...others, now] : others;
    };
    put(change(before));
    if (this.blocked) {
      return true;
    }
    try {
      await db.revise("marks", id, change);
      return true;
    } catch {
      put(before);
      return false;
    }
  }

  /**
   * いま開いているレシピのタグ。お気に入りと同じく、付けたらすぐに保存し、付属レシピにも付けられる。
   * 編集中の付属レシピは新しいレシピとして保存されるので、タグもそちらに付ける
   */
  async tag(tags: Array<string>): Promise<void> {
    const { source } = this;
    if (!source || (source.builtIn && this.changed)) {
      this.change({ tags });
      return;
    }
    if (this.draft.tags) {
      this.#eachFrom(source.id, (draft) => ({ ...draft, tags: null }));
    }
    if (!(await this.#tag(source, tags))) {
      notices.fail(() => i18n.t.failures.tagsNotSaved);
    }
  }

  /** 付けたばかりのタグと違い、消したタグは打ち直しになるので、取り消せるようにする */
  untag(tag: string): void {
    const before = [...this.tags];
    const { source, draft } = this;
    void this.tag(before.filter((item) => item !== tag));
    const text = () => i18n.t.recipe.tagRemoved(localTags([tag])[0] ?? tag);
    // 保存していない編集のタグは、編集の取り消しで戻る
    if (this.draft !== draft && this.draft.tags !== null) {
      notices.show(text, { untilEdit: true, action: undoAction(() => this.undo(), true) });
      return;
    }
    notices.removed(text, async () => {
      const now = this.all.find(({ id }) => id === source?.id);
      if (!now) {
        return false;
      }
      const kept = before.filter((item) => item === tag || now.tags.includes(item));
      const isSaved = await this.#tag(now, [...new Set([...kept, ...now.tags])]);
      if (!isSaved) {
        notices.fail(() => i18n.t.failures.tagsNotSaved);
      }
      return isSaved;
    });
  }

  async #tag(recipe: Recipe, tags: Array<string>): Promise<boolean> {
    const { tags: before } = recipe;
    const added = tags.filter((tag) => !before.includes(tag));
    const removed = before.filter((tag) => !tags.includes(tag));
    const written = noteUnwritten({ recipe: recipe.id, added, removed });
    /** 別のタブで付けたタグが、まだこのタブに出ていないことがある。足した分と外した分だけを当てる */
    const merge = (stored: ReadonlyArray<string>): Array<string> => {
      const now = localTags(stored);
      if (now.join("\n") === before.join("\n")) {
        return tags;
      }
      return [...new Set([...now.filter((tag) => !removed.includes(tag)), ...added])].slice(0, TAGS_MAX);
    };
    const isSaved = await this.#storeTags(recipe, merge);
    written();
    return isSaved;
  }

  async #storeTags(recipe: Recipe, merge: (stored: ReadonlyArray<string>) => Array<string>): Promise<boolean> {
    if (!recipe.builtIn) {
      return this.#amend(recipe, (stored) => ({ ...stored, tags: merge(stored.tags) }));
    }
    const id = TAGGED + recipe.id;
    const plain = (presetOf(recipe)?.tags ?? []).map((tag) => i18n.t.tags[tag]);
    const change = (stored: Mark | null): Mark | null => {
      const tags = merge(stored?.tags ?? plain);
      return tags.join("\n") === plain.join("\n") ? null : { id, tags };
    };
    return this.#mark(id, change);
  }

  /** 共有のリンクから。まだ保存していない新しいレシピとして開く */
  receive(name: string, settings: Settings, tags: ReadonlyArray<string>): void {
    const same = this.#same({ name: cleanName(name), tags: [...tags], settings, favorite: false });
    if (same && !this.editsOf(same)) {
      this.select(same);
      notices.show(() => i18n.t.recipe.alreadyListed(this.all.find(({ id }) => id === same.id)?.name ?? same.name));
      return;
    }
    this.change({ source: newSource(), base: null, name: cleanName(name) || null, tags: [...tags], settings });
    const shown = this.name;
    notices.show(() => i18n.t.recipe.received(shown));
  }
}

export const recipes = new Recipes();
