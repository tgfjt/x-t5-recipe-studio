import { tick } from "svelte";
import { matches } from "../recipe/recipe.ts";
import type { Recipe } from "../recipe/recipe.ts";
import { gridSteps, isGrid, makeStrip, nudge } from "../recipe/strip.ts";
import type { GridKey, Step, StripKey } from "../recipe/strip.ts";
import { DEFAULTS } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { NEEDS_CLOSE_UP, NOT_PREVIEWED } from "../engine/look.ts";
import { camera } from "../store/camera.svelte.ts";
import { photos } from "../store/photos.svelte.ts";
import { recipes } from "../store/recipes.svelte.ts";
import { i18n, remember, remembered } from "../text/i18n.svelte.ts";

export type View = "photo" | "recipes" | "photos";
export type LibraryFilter = "all" | "favorites" | "mine" | "builtIn";

export interface OpenStrip {
  id: string;
  key: StripKey | "recipes";
  title: string;
  columns: number;
  rows: number;
  steps: Array<Step>;
  current: number;
  /** 写真には出ない設定。帯に分けず、目盛りだけを出す */
  hidden: boolean;
}

export interface Pair {
  left: Settings | "original";
  leftLabel: string;
  rightLabel: string;
}

const BANDS = 10;
const VISITED = "test-strip.visited";

class Ui {
  view: View = $state("photo");
  panel: "recipe" | "camera" = $state("recipe");
  onlyPhoto: boolean = $state(false);
  dialog: "keys" | "about" | null = $state(null);
  stripKey: StripKey | "recipes" | null = $state(null);
  /** 格子の間隔。gridSteps の何番目か */
  readonly gridStep: Record<GridKey, number> = $state({ shift: 2, tint: 1 });
  compare: boolean = $state(false);
  /** 押している間だけ元を見せる */
  peek: boolean = $state(false);
  #repeat: boolean | null = $state(null);
  /** はじめて開いたときの一言を出しているか */
  welcome: boolean = $state(false);
  /** 最後の操作がキーボードだったか。マウスで選んだあとに、フォーカスの枠を出さないために見る */
  byKeyboard = false;

  words: string = $state("");
  filter: LibraryFilter = $state("all");
  tag: string | null = $state(null);

  readonly shown: Array<Recipe> = $derived(
    recipes.all.filter(
      (recipe) =>
        (this.filter === "all" ||
          (this.filter === "favorites" && recipe.favorite) ||
          (this.filter === "mine" && !recipe.builtIn) ||
          (this.filter === "builtIn" && recipe.builtIn)) &&
        (this.tag === null || recipe.tags.includes(this.tag)) &&
        matches(recipe, this.words, i18n.t.sims[recipe.settings.sim]),
    ),
  );
  readonly allTags: Array<string> = $derived([...new Set(recipes.all.flatMap(({ tags }) => tags))]);

  /** 帯に並べるレシピ。いまのレシピが入るように切り出す */
  readonly #bench: Array<Recipe> = $derived.by(() => {
    const at = this.shown.findIndex(({ id }) => id === recipes.draft.source);
    const from = Math.max(0, Math.min(at - BANDS + 1, this.shown.length - BANDS));
    return this.shown.slice(from, from + BANDS);
  });

  readonly strip: OpenStrip | null = $derived.by(() => {
    const { t } = i18n;
    const key = this.stripKey;
    if (key === null) {
      return null;
    }
    if (key === "recipes") {
      const steps = this.#bench.map(({ name, settings }) => ({ settings, short: name, label: name }));
      const current = this.#bench.findIndex(({ id }) => id === recipes.draft.source);
      return {
        id: `recipes ${this.#bench[0]?.id}`,
        key,
        title: t.recipe.shelf,
        columns: Math.max(1, steps.length),
        rows: 1,
        steps,
        current,
        hidden: false,
      };
    }
    const strip = makeStrip(key, recipes.settings, t, this.#gridStep(key));
    const id = `${key} ${this.#gridStep(key) ?? ""}`;
    return { ...strip, id, title: t.settings[key], hidden: NOT_PREVIEWED.has(key as keyof Settings) };
  });
  readonly splits: boolean = $derived(this.strip !== null && !this.strip.hidden && this.strip.steps.length > 0);

  readonly needsCloseUp: boolean = $derived(
    this.stripKey !== null && NEEDS_CLOSE_UP.has(this.stripKey as keyof Settings),
  );
  readonly repeat: boolean = $derived(this.splits && (this.#repeat ?? this.needsCloseUp));

  /** 保存していない変更があるときは、もとのレシピと見分けられる名前にする */
  readonly recipeName: string = $derived(
    recipes.source && recipes.changed ? i18n.t.recipe.edited(recipes.name) : recipes.name,
  );

  readonly pair: Pair | null = $derived.by(() => {
    if (this.splits) {
      return null;
    }
    const { t } = i18n;
    if (this.panel === "camera") {
      const { developed, slot } = camera;
      if (developed?.photo === photos.current.id) {
        return { left: "original", leftLabel: t.photo.byCamera, rightLabel: t.photo.approximate };
      }
      if (slot) {
        return { left: slot.settings, leftLabel: t.camera.now(`C${slot.number}`), rightLabel: this.recipeName };
      }
    }
    if (!this.compare) {
      return null;
    }
    const { kind, shot } = photos.current;
    if (kind === "sample") {
      return { left: DEFAULTS, leftLabel: t.photo.originalSample, rightLabel: this.recipeName };
    }
    const leftLabel = (kind === "raf" ? t.photo.originalRaf : t.photo.originalFile)(shot && t.sims[shot]);
    return { left: "original", leftLabel, rightLabel: this.recipeName };
  });

  #gridStep(key: StripKey): number | undefined {
    return isGrid(key) ? gridSteps(key)[this.gridStep[key]] : undefined;
  }

  start(): void {
    if (remembered(VISITED) === null && photos.current.kind === "sample") {
      this.welcome = true;
      this.stripKey = "sim";
    }
  }

  leaveWelcome(): void {
    if (!this.welcome) {
      return;
    }
    this.welcome = false;
    remember(VISITED, "1");
  }

  toggleRepeat(): void {
    this.#repeat = !this.repeat;
  }

  /** 帯を閉じると、押していたボタンごと消える。キーボードの操作を、帯を開いたボタンへ戻す */
  #returnFocus(): void {
    const key = this.stripKey;
    void tick().then(() => {
      if (key !== null && this.byKeyboard && document.activeElement === document.body) {
        document.querySelector<HTMLElement>(`[data-key="${key}"]`)?.focus({ preventScroll: true });
      }
    });
  }

  openStrip(key: StripKey | "recipes"): void {
    if (this.stripKey === key) {
      this.cancelStrip();
      return;
    }
    if (this.view === "recipes") {
      this.view = "photo";
    }
    this.compare = false;
    this.#repeat = null;
    this.stripKey = key;
  }

  cancelStrip(): void {
    this.#returnFocus();
    this.stripKey = null;
    this.leaveWelcome();
  }

  pick(index: number): void {
    const { strip } = this;
    const step = strip?.steps[index];
    if (!strip || !step) {
      return;
    }
    if (strip.key === "recipes") {
      const recipe = this.#bench[index];
      if (recipe) {
        recipes.select(recipe);
      }
    } else {
      recipes.set(step.settings);
    }
    this.#returnFocus();
    this.stripKey = null;
    this.leaveWelcome();
  }

  nudge(key: Exclude<StripKey, GridKey>, direction: 1 | -1): void {
    recipes.set(nudge(key, recipes.settings, direction, i18n.t), `nudge ${key}`);
  }

  show(view: View): void {
    this.view = view;
    if (view === "recipes") {
      this.stripKey = null;
    }
    if (view !== "photo") {
      this.compare = false;
    }
    this.leaveWelcome();
  }

  stepRecipe(direction: 1 | -1): void {
    const at = this.shown.findIndex(({ id }) => id === recipes.draft.source);
    const next = at === -1 ? this.shown[0] : this.shown[at + direction];
    if (next) {
      recipes.select(next);
    }
  }

  toggleCamera(): void {
    this.panel = this.panel === "camera" ? "recipe" : "camera";
    if (this.panel === "camera" && this.view === "recipes") {
      this.view = "photo";
    }
    this.stripKey = null;
    this.compare = false;
    this.leaveWelcome();
  }

  clearFilters(): void {
    this.words = "";
    this.filter = "all";
    this.tag = null;
  }
}

export const ui = new Ui();
