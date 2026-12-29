import { tick, untrack } from "svelte";
import type { Attachment } from "svelte/attachments";
import { notices } from "../store/notice.svelte.ts";
import type { Finished } from "../engine/developer.ts";
import { NEEDS_CLOSE_UP } from "../engine/look.ts";
import { OTHER_NAMES, matches } from "../recipe/recipe.ts";
import type { Recipe } from "../recipe/recipe.ts";
import { DEFAULTS, sameSettings } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { isGrid, valuesOf } from "../recipe/values.ts";
import type { RowKey, Step } from "../recipe/values.ts";
import { camera } from "../store/camera.svelte.ts";
import type { PendingWrite } from "../store/db.ts";
import { photos } from "../store/photos.svelte.ts";
import { presetOf, recipes } from "../store/recipes.svelte.ts";
import { TEXTS, i18n, remember, remembered, localTags } from "../text/i18n.svelte.ts";

const VISITED = "test-strip.visited";

export type View = "recipes" | "edit" | "photos";
export type LibraryFilter = "all" | "favorites" | "mine" | "builtIn";

/** 1 つの設定の値を並べた比較 */
export interface Choices {
  key: RowKey;
  title: string;
  steps: Array<Step>;
  current: number;
  /** 縦と横に値をとる設定の列の数 */
  columns: number | null;
  /** 写真の一部を大きくしないと差が見えない設定 */
  closeUp: boolean;
}

export interface Pair {
  left: Settings | Finished;
  /** なければ、編集中のレシピ */
  right?: Settings;
  leftLabel: string;
  rightLabel: string;
}

/** 日本語と英語のどちらの名前でも探せるようにする */
function searchNames(recipe: Recipe): Array<string> {
  const preset = presetOf(recipe);
  return [
    recipe.name,
    ...recipe.tags,
    ...OTHER_NAMES.flatMap(([sim, words]) => (recipe.settings.sim.startsWith(sim) ? [words] : [])),
    ...Object.values(TEXTS).flatMap(({ sims, presets, tags }) => [
      sims[recipe.settings.sim],
      ...(preset ? [presets[preset.id], ...preset.tags.map((tag) => tags[tag])] : []),
    ]),
  ];
}

/** ブラウザの履歴に残した画面 */
const viewIn = (state: unknown): View | null => {
  const view = state && typeof state === "object" && "view" in state ? state.view : null;
  return view === "recipes" || view === "edit" || view === "photos" ? view : null;
};

class Ui {
  /** 読みこみ直しても、同じ画面を開く */
  view: View = $state(viewIn(globalThis.history?.state) ?? "recipes");
  /** 一覧ごとの、最後に見ていた位置と、そのとき選んでいたもの */
  readonly #places = new Map<View, { top: number; chosen: string | null }>();
  /** 初めて開いたときだけ、最初の画面に使い方を 1 行出す。レシピを 1 つ開いたら終わり */
  welcome: boolean = $state(remembered(VISITED) === null);
  panel: "recipe" | "camera" = $state("recipe");
  onlyPhoto: boolean = $state(false);
  dialog: "keys" | "about" | null = $state(null);
  choosing: RowKey | null = $state(null);
  compare: boolean = $state(false);
  /** 押している間だけ元の写真を見せる */
  peek: boolean = $state(false);
  /** 最後の操作がキーボードだったか。マウスで選んだあとに、フォーカスの枠を出さないために見る */
  byKeyboard = false;

  words: string = $state("");
  filter: LibraryFilter = $state("all");
  #tag: string = $state("");

  /** まだ保存していないレシピも含めた一覧 */
  readonly all: Array<Recipe> = $derived([...recipes.unsaved, ...recipes.all]);
  readonly allTags: Array<string> = $derived([...new Set(this.all.flatMap(({ tags }) => tags))]);
  /** 絞り込みに使うタグ。言語を変えても続け、そのタグのレシピがなくなれば解除する */
  readonly #kept: string = $derived(this.#tag === "" ? "" : (localTags([this.#tag])[0] ?? ""));
  get tag(): string {
    return this.allTags.includes(this.#kept) ? this.#kept : "";
  }
  set tag(tag: string) {
    this.#tag = tag;
  }
  readonly shown: Array<Recipe> = $derived(
    this.all.filter(
      (recipe) =>
        (this.filter === "all" ||
          (this.filter === "favorites" && recipe.favorite) ||
          (this.filter === "mine" && !recipe.builtIn) ||
          (this.filter === "builtIn" && recipe.builtIn)) &&
        (this.tag === "" || recipe.tags.includes(this.tag)) &&
        matches(searchNames(recipe), this.words),
    ),
  );

  readonly choices: Choices | null = $derived.by(() => {
    const key = this.choosing;
    if (key === null) {
      return null;
    }
    const { t } = i18n;
    const { steps, current, columns } = valuesOf(key, recipes.settings, t);
    return {
      key,
      title: t.settings[key],
      steps,
      current,
      columns: isGrid(key) ? columns : null,
      closeUp: NEEDS_CLOSE_UP.has(key as keyof Settings),
    };
  });

  /** 保存していない変更があるときは、もとのレシピと見分けられる名前にする */
  readonly recipeName: string = $derived(
    recipes.source && recipes.changed ? recipes.name + i18n.t.recipe.edited : recipes.name,
  );

  readonly pair: Pair | null = $derived.by(() => {
    if (this.choosing !== null) {
      return null;
    }
    const { t } = i18n;
    if (this.panel === "camera" && !this.compare) {
      const { developed, slot, opened } = camera;
      // 別のレシピに変えたら、違うレシピどうしを並べないように、この比較は終える
      if (developed?.photo === photos.current.id && sameSettings(developed.settings, recipes.settings)) {
        return {
          left: "byCamera",
          leftLabel: t.photo.byCamera(developed.recipe),
          rightLabel: t.photo.approximate,
        };
      }
      // 戻す前に、今の設定がどう変わるかを見せる
      if (opened) {
        const now = camera.slots.find(({ number }) => number === opened.number);
        return {
          left: now ? now.settings : recipes.settings,
          leftLabel: now ? t.camera.now(`C${opened.number}`) : this.recipeName,
          right: opened.settings,
          rightLabel: t.camera.saved(`C${opened.number}`),
        };
      }
      if (slot) {
        return { left: slot.settings, leftLabel: t.camera.now(`C${slot.number}`), rightLabel: this.recipeName };
      }
    }
    if (!this.compare) {
      return null;
    }
    const left = photos.current.kind === "sample" ? DEFAULTS : "original";
    return { left, leftLabel: this.originalLabel, rightLabel: this.recipeName };
  });

  /** 比べる相手の、元の写真の呼び名 */
  readonly originalLabel: string = $derived.by(() => {
    const { t } = i18n;
    const { kind, shot } = photos.current;
    if (kind === "sample") {
      return t.photo.originalSample;
    }
    return (kind === "raf" ? t.photo.originalRaf : t.photo.originalFile)(shot && t.sims[shot]);
  });

  /** カメラの設定と比べている間でも、押せば元の写真と比べ、もう一度押せば戻る */
  toggleCompare(): void {
    this.compare = !this.compare;
  }

  show(view: View): void {
    if (view !== this.view) {
      notices.moveOn();
      history.pushState({ view }, "");
      this.view = view;
    }
    this.onlyPhoto = false;
    this.choosing = null;
  }

  edit(recipe: Recipe): void {
    this.welcome = false;
    remember(VISITED, "1");
    recipes.select(recipe);
    this.panel = "recipe";
    this.openEdit();
  }

  create(): void {
    recipes.create();
    this.panel = "recipe";
    this.show("edit");
  }

  /** ブラウザの「戻る」と「進む」。キーボードで操作しているときは、選んでいたものにフォーカスを置く */
  back(state: unknown): void {
    this.view = viewIn(state) ?? "recipes";
    this.onlyPhoto = false;
    this.choosing = null;
    if (this.byKeyboard) {
      void tick().then(() => document.querySelector<HTMLElement>("main > section [aria-current=true]")?.focus());
    }
  }

  /** 一覧に戻ったとき、離れたときと同じ位置を出す。その間に別のものを選んでいたら、それが見える位置にする */
  keepPlace(view: View, chosen: () => string | null): Attachment<HTMLElement> {
    return (list) => {
      const scroller = () => (getComputedStyle(list).overflowY === "visible" ? document.documentElement : list);
      const place = this.#places.get(view);
      scroller().scrollTop = place?.top ?? 0;
      if (place && place.chosen !== untrack(chosen)) {
        list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
      }
      const keep = () => this.#places.set(view, { top: scroller().scrollTop, chosen: untrack(chosen) });
      keep();
      addEventListener("scroll", keep, { capture: true, passive: true });
      return () => removeEventListener("scroll", keep, { capture: true });
    };
  }

  /** 一覧から選ぶと、押したボタンが画面ごと消える。キーボードの操作を、下の列の同じレシピへ移す */
  openEdit(): void {
    this.show("edit");
    if (this.byKeyboard) {
      void tick().then(() => document.querySelector<HTMLElement>("section.edit nav [aria-current=true]")?.focus());
    }
  }

  /** 狭い画面では、写真と設定が縦に並ぶ。開いたものが画面の外にあれば、そこまで送る。focus には、開いたものの見出しを渡す */
  #reveal(selector: string, focus?: string): void {
    void tick().then(() => {
      if (matchMedia("(width < 960px)").matches) {
        document.querySelector(selector)?.scrollIntoView({ block: "start" });
        if (focus) {
          document.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
        }
      }
    });
  }

  /** 並べた比較を閉じると、押したボタンが消える。キーボードの操作を、開いたボタンへ戻す */
  #returnFocus(key: RowKey): void {
    void tick().then(() => {
      if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus();
      }
    });
  }

  choose(key: RowKey): void {
    if (this.choosing === key) {
      this.endChoosing();
      return;
    }
    this.show("edit");
    this.panel = "recipe";
    this.compare = false;
    this.choosing = key;
    this.#reveal(".edit .tools");
  }

  endChoosing(): void {
    const key = this.choosing;
    this.choosing = null;
    if (key !== null) {
      this.#returnFocus(key);
    }
  }

  pick({ settings }: Step): void {
    recipes.set(settings);
    this.endChoosing();
  }

  /** 一覧に出す名前と設定。保存していない編集があれば、その内容で出し、名前のうしろに mark を付ける */
  look(recipe: Recipe): { name: string; mark: string; settings: Settings } {
    const { t } = i18n;
    const edits = recipes.editsOf(recipe);
    if (recipes.unsaved.some(({ id }) => id === recipe.id)) {
      return { name: recipe.name, mark: t.recipe.unsaved, settings: recipe.settings };
    }
    return edits
      ? { name: edits.name ?? recipe.name, mark: t.recipe.edited, settings: edits.settings }
      : { name: recipe.name, mark: "", settings: recipe.settings };
  }

  /** 一覧に出しているレシピ。保存していない編集があれば、その内容にする */
  readonly shownNow: Array<Recipe> = $derived(
    this.shown.map((recipe) => {
      const { name, tags, settings } = recipes.editsOf(recipe) ?? recipe;
      return { ...recipe, name: name ?? recipe.name, tags: tags ?? recipe.tags, settings };
    }),
  );

  stepRecipe(direction: 1 | -1): void {
    const at = this.all.findIndex(({ id }) => id === recipes.draft.source);
    const next = at === -1 ? this.all[0] : this.all[at + direction];
    if (next) {
      recipes.select(next);
    }
  }

  /** ほかの画面から、カメラの画面を開く */
  showCamera(): void {
    this.show("edit");
    this.panel = "camera";
    this.compare = false;
    this.#reveal(".edit > .panel", ".edit > .panel h2");
  }

  /** 写真だけの表示では、残るボタンは 1 つなので、フォーカスをそこへ移す。戻ったら、開いたボタンに戻す */
  setOnlyPhoto(on: boolean): void {
    this.onlyPhoto = on;
    void tick().then(() => document.querySelector<HTMLElement>(on ? ".leave" : ".enter")?.focus());
  }

  /** 元に戻していない登録の見出し。中断した直後の知らせと同じ言葉を使う */
  pendingTitle({ slot, backupId, cause, kind }: PendingWrite): string {
    const { interrupted, pendingTitles } = i18n.t.camera;
    const reason = camera.backups.find(({ id }) => id === backupId)?.reason;
    if (cause === "other") {
      return pendingTitles.other(`C${slot}`, reason ? `C${reason.slot}` : null);
    }
    if (cause && kind === "checked") {
      return i18n.t.camera.checkFailed(`C${slot}`);
    }
    if (cause && kind === "restored") {
      return i18n.t.camera.mismatchRestored(`C${slot}`);
    }
    return (cause ? pendingTitles[cause] : interrupted[kind ?? reason?.kind ?? "written"])(`C${slot}`);
  }

  /** 閉じたときにフォーカスを戻す、カメラの画面を開いたボタン */
  #opener = ".camera";

  openCamera(): void {
    const isOpen = this.view === "edit" && this.panel === "camera";
    this.show("edit");
    this.panel = isOpen ? "recipe" : "camera";
    this.compare = false;
    if (!isOpen) {
      this.#opener = document.activeElement?.matches(".register") ? ".register" : ".camera";
      this.#reveal(".edit > .panel", ".edit > .panel h2");
      return;
    }
    void tick().then(() => {
      if (document.activeElement === document.body) {
        document.querySelector<HTMLElement>(this.#opener)?.focus();
      }
    });
  }

  clearFilters(): void {
    this.words = "";
    this.filter = "all";
    this.tag = "";
  }
}

export const ui = new Ui();
