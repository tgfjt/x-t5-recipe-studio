<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import { isSave } from "./keys.ts";
  import { exportRecipes, importRecipes } from "./library.ts";
  import PhotoPicker from "./PhotoPicker.svelte";
  import { ratioOf } from "./ratios.ts";
  import Thumb from "./Thumb.svelte";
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
        if (event.key === "Escape") event.currentTarget.blur();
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
      <button class="plain" onclick={() => importRecipes()}>{t.library.import}</button>
      <button class="plain" disabled={ui.shown.length === 0} onclick={() => exportRecipes(ui.shown)}>
        {t.library.exportShown(ui.shown.length)}
      </button>
      <button
        class="primary"
        onclick={() => {
          recipes.create();
          ui.show("edit");
        }}
      >
        {t.recipe.create}
      </button>
    </div>
  </div>

  <div class="scroll">
    {#if ui.welcome && ui.shown.length > 0}<p class="hint">{t.hint}</p>{/if}
    <ul style:--ratio={ratio}>
      {#each ui.shown as recipe (recipe.id)}
        {const on = $derived(recipe.id === recipes.draft.source)}
        {const settings = $derived(on ? recipes.settings : recipe.settings)}
        <li>
          <button class="recipe" aria-current={on} onclick={() => ui.edit(recipe)}>
            <span class="photo"><Thumb entry={photos.current} {settings} /></span>
            <span class="name">{on ? ui.recipeName : recipe.name}</span>
            <span class="sim">{t.sims[settings.sim]}</span>
          </button>
          <button
            class={["icon star", { on: recipe.favorite }]}
            aria-pressed={recipe.favorite}
            aria-label="{t.recipe.favorite}: {recipe.name}"
            title={t.recipe.favorite}
            onclick={() => recipes.favorite(recipe)}
          >
            <Icon name={recipe.favorite ? "starred" : "star"} />
          </button>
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
    padding: 4px 28px 14px;
  }
  .files {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  input {
    flex: 1 1 220px;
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
    padding: 4px 28px 32px;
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
    aspect-ratio: var(--ratio);
    margin: 0 -34px 7px 0;
  }
  .recipe:hover .photo {
    outline: 2px solid var(--track);
    outline-offset: 3px;
  }
  .recipe[aria-current="true"] .photo,
  .recipe:focus-visible .photo {
    outline: 2px solid var(--ink);
    outline-offset: 3px;
  }
  .recipe:focus-visible {
    outline: none;
  }
  .name {
    overflow: hidden;
    font-size: 14px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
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
