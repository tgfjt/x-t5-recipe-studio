<script lang="ts">
  import { tick } from "svelte";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Failed from "./Failed.svelte";
  import Icon from "./Icon.svelte";
  import { isSave } from "./keys.ts";
  import { exportRecipes, importRecipes } from "./library.ts";
  import PhotoPicker from "./PhotoPicker.svelte";
  import { ratioOf } from "./ratios.ts";
  import Thumb from "./Thumb.svelte";
  import { thumbs } from "./thumbs.ts";
  import { ui } from "./ui.svelte.ts";
  import type { LibraryFilter } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const filters: ReadonlyArray<LibraryFilter> = ["all", "favorites", "mine", "builtIn"];
  /** 1 件もないわけ。検索したのか、まだ 1 つも作っていないのか */
  const empty = $derived.by(() => {
    const isPlain = ui.words === "" && ui.tag === "";
    if (isPlain && ui.filter === "mine") {
      return [t.library.emptyMine, t.library.emptyMineHint, t.library.showAll];
    }
    if (isPlain && ui.filter === "favorites") {
      return [t.library.emptyFavorites, t.library.emptyFavoritesHint, t.library.showAll];
    }
    return [t.library.emptySearch, t.library.emptySearchHint, t.library.clearSearch];
  });
  const ratio = $derived(ratioOf(photos.current));

  export function focusSearch(): void {
    search?.focus();
  }
  let search: HTMLInputElement | undefined = $state();
  let menu: HTMLElement;
  const act = (run: () => void | Promise<void>) => () => {
    menu.hidePopover();
    void run();
  };
</script>

<section class="recipes" aria-label={t.views.recipes}>
  <div class="tools">
    <PhotoPicker />
    <input
      type="search"
      bind:this={search}
      bind:value={ui.words}
      placeholder={t.library.search}
      aria-label={t.library.search}
      onkeydown={(event) => {
        if (isSave(event)) return;
        event.stopPropagation();
        // ブラウザが欄だけを空にすると、絞り込みが残る
        if (event.key === "Escape" && !event.isComposing) {
          event.preventDefault();
          ui.words = "";
        }
      }}
    />
    <div class="segments" role="group" aria-label={t.library.filter}>
      {#each filters as filter (filter)}
        <button aria-pressed={ui.filter === filter} onclick={() => (ui.filter = filter)}>{t.library[filter]}</button>
      {/each}
    </div>
    <select aria-label={t.recipe.tags} bind:value={ui.tag}>
      <option value="">{t.library.allTags}</option>
      {#each ui.allTags as tag (tag)}<option>{tag}</option>{/each}
    </select>
    <div class="files">
      <button class="icon menu" popovertarget="files-menu" aria-label={t.library.files} title={t.library.files}>
        <Icon name="more" />
      </button>
      <div id="files-menu" class="actions" popover bind:this={menu}>
        <button onclick={act(importRecipes)}>{t.library.import}</button>
        <button disabled={ui.shown.length === 0} onclick={act(() => exportRecipes(ui.shownNow))}>
          {t.library.exportShown(ui.shown.length)}
        </button>
      </div>
      <button
        class="primary"
        onclick={() => {
          ui.create();
          void tick().then(() => document.querySelector<HTMLInputElement>(".panel input.name")?.select());
        }}
      >
        {t.recipe.create}
      </button>
    </div>
  </div>

  <!-- 検索や絞り込みの結果を、読み上げでも伝える -->
  <p class="visually-hidden" role="status">
    {ui.shown.length === 0 ? empty[0] : t.library.count(ui.shown.length)}
  </p>
  <div class="scroll" {@attach ui.keepPlace("recipes", () => recipes.draft.source)}>
    {#if ui.welcome && ui.shown.length > 0 && !thumbs.failed.has(photos.current.id)}<p class="hint">{t.hint}</p>{/if}
    {#if thumbs.failed.has(photos.current.id)}
      <div class="failed" role="alert">
        <Failed failure={photos.current.kind === "sample" ? t.failures.sampleFailed : t.failures.photoMissing} />
        <button class="plain" onclick={() => thumbs.retry(photos.current)}>{t.photo.retry}</button>
      </div>
    {/if}
    <ul style:--ratio={ratio}>
      {#each ui.shown as recipe (recipe.id)}
        {const { name, mark, settings } = $derived(ui.look(recipe))}
        <li>
          <button
            class="recipe"
            aria-current={!ui.welcome && recipe.id === recipes.draft.source}
            title={name + mark}
            onclick={() => ui.edit(recipe)}
          >
            <span class="photo frame">
              <Thumb entry={photos.current} {settings} />
              {#if mark}<span class="mark" aria-hidden="true">{mark.replace(/[（）()]/g, "").trim()}</span>{/if}
            </span>
            <span class="name">{name}<span class="visually-hidden">{mark}</span></span>
            <span class="sim">{t.sims[settings.sim]}</span>
          </button>
          {#if !recipes.unsaved.includes(recipe)}
            <button
              class={["icon star", { on: recipe.favorite }]}
              aria-pressed={recipe.favorite}
              aria-label="{t.recipe.favorite}: {recipe.name}"
              title={t.recipe.favorite}
              onclick={() => recipes.favorite(recipe)}
            >
              <Icon name={recipe.favorite ? "starred" : "star"} />
            </button>
          {/if}
        </li>
      {:else}
        <li class="empty">
          <h2>{empty[0]}</h2>
          <p>{empty[1]}</p>
          <button class="plain" onclick={() => ui.clearFilters()}>{empty[2]}</button>
        </li>
      {/each}
    </ul>
  </div>
</section>

<style>
  .recipes {
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 12px;
    align-items: center;
    padding: 4px 24px 12px;
  }
  .menu {
    anchor-name: --files-menu;
  }
  #files-menu {
    position-anchor: --files-menu;
  }
  .files {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  input {
    flex: 1 1 120px;
    min-width: 0;
    max-width: 330px;
    height: 34px;
    padding: 0 12px;
    background: var(--fill);
    border: 0;
    border-radius: var(--round);
  }
  input::placeholder {
    color: var(--quiet);
  }
  .segments button {
    padding-block: 5px;
  }
  select {
    height: 34px;
  }
  .scroll {
    flex: 1;
    min-height: 0;
    padding: 6px 24px 32px;
    overflow-y: auto;
  }
  .hint {
    margin-bottom: 14px;
    font-size: 15px;
  }
  ul {
    /* 縦の写真でも横の写真でも、1 枚の面積をだいたいそろえる */
    --wide: calc(290px * pow(var(--ratio) / 1.5, 0.6));
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--wide), 1fr));
    gap: 24px 20px;
  }
  li {
    position: relative;
    min-width: 0;
  }
  .recipe {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    width: 100%;
    padding-right: 34px;
    line-height: 1.6;
  }
  .photo {
    position: relative;
    aspect-ratio: var(--ratio);
    margin: 0 -34px 7px 0;
  }
  .recipe:hover .photo {
    outline: 2px solid var(--track);
    outline-offset: 3px;
  }
  .recipe[aria-current="true"] .photo {
    outline: 2px solid var(--ink);
    outline-offset: 3px;
  }
  .recipe:focus-visible {
    outline: none;
  }
  .name {
    display: -webkit-box;
    overflow: hidden;
    font-size: 14px;
    font-weight: 500;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
  }
  .mark {
    bottom: 6px;
    left: 6px;
    font-size: 12px;
    line-height: 20px;
  }
  .sim {
    overflow: hidden;
    color: var(--quiet);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .star {
    position: absolute;
    right: -8px;
    bottom: 12px;
    color: #767676;
  }
  .star.on {
    color: var(--ink);
  }
  @media (width < 1120px) {
    .tools {
      gap: 8px;
    }
  }
  @media (width < 960px) {
    .scroll {
      overflow: visible;
    }
  }
  @media (width < 1040px) {
    .tools > :global(.open) {
      max-width: 150px;
    }
    .segments button {
      padding-inline: 8px;
    }
  }
  .empty {
    display: grid;
    grid-column: 1 / -1;
    gap: 8px;
    justify-items: center;
    padding: 18vh 0;
    text-align: center;
  }
  .empty h2 {
    font-size: 18px;
  }
  .empty button {
    margin-top: 8px;
  }
</style>
