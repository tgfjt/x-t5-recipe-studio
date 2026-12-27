<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import Thumb from "./Thumb.svelte";
  import { exportRecipes, importRecipes } from "./library.ts";
  import { isSave } from "./keys.ts";
  import { ui } from "./ui.svelte.ts";
  import type { LibraryFilter } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const filters: ReadonlyArray<LibraryFilter> = ["all", "favorites", "mine", "builtIn"];
  const noneOfMine = $derived(ui.filter === "mine" && ui.words === "" && ui.tag === null);

  export function focusSearch(): void {
    search?.focus();
  }
  let search: HTMLInputElement | undefined = $state();
</script>

<section class="library" aria-label={t.views.recipes}>
  <div class="tools">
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
    <div class="files">
      <button class="line" onclick={() => importRecipes()}>{t.library.import}</button>
      <button class="line" disabled={ui.shown.length === 0} onclick={() => exportRecipes(ui.shown)}>
        {t.library.exportShown(ui.shown.length)}
      </button>
    </div>
  </div>
  <div class="tags" role="group" aria-label={t.recipe.tags}>
    {#each ui.allTags as tag (tag)}
      <button aria-pressed={ui.tag === tag} onclick={() => (ui.tag = ui.tag === tag ? null : tag)}>{tag}</button>
    {/each}
  </div>

  <ul>
    {#each ui.shown as recipe (recipe.id)}
      {const on = $derived(recipe.id === recipes.draft.source)}
      <li>
        <button
          class="recipe"
          aria-current={on}
          onclick={() => recipes.select(recipe)}
          ondblclick={() => ui.show("photo")}
        >
          <span class="print">
            <Thumb entry={photos.current} settings={[on ? recipes.settings : recipe.settings]} />
          </span>
          <span class="name">{on ? ui.recipeName : recipe.name}</span>
          <span class="sim">{t.sims[(on ? recipes.settings : recipe.settings).sim]}</span>
        </button>
        <button
          class="star"
          aria-pressed={recipe.favorite}
          aria-label="{t.recipe.favorite}: {recipe.name}"
          onclick={() => recipes.favorite(recipe)}
        >
          <Icon name={recipe.favorite ? "starred" : "star"} />
        </button>
      </li>
    {:else}
      <li class="empty">
        <h2>{noneOfMine ? t.library.emptyMine : t.library.emptySearch}</h2>
        <p>{noneOfMine ? t.library.emptyMineHint : t.library.emptySearchHint}</p>
        <button class="line" onclick={() => ui.clearFilters()}>{t.library.clearSearch}</button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .library {
    grid-row: stage / shelf;
    grid-column: stage;
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .tools {
    display: flex;
    flex-wrap: wrap;
    gap: 10px 20px;
    align-items: center;
  }
  input {
    flex: 1 1 260px;
    max-width: 380px;
    height: 32px;
    padding: 0;
    font-size: 14px;
    background: none;
    border: 0;
    border-bottom: 1px solid #000;
  }
  input::-webkit-search-cancel-button {
    filter: brightness(0);
  }
  input::placeholder {
    color: #000;
    opacity: 1;
  }
  input:focus {
    border-bottom: 2px solid #fff;
    outline: none;
    box-shadow: none;
  }
  .files {
    display: flex;
    gap: 8px;
    margin-left: auto;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin: 12px 0 14px;
    font-size: 12px;
  }
  .tags button:hover {
    color: #fff;
  }
  .tags button[aria-pressed="true"] {
    color: #fff;
    box-shadow: 0 2px 0 #fff;
  }
  ul {
    display: grid;
    flex: 1;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 22px 18px;
    align-content: start;
    min-height: 0;
    padding: 4px 4px 24px;
    margin: 0 -4px;
    overflow-y: auto;
    scrollbar-width: none;
  }
  li {
    position: relative;
  }
  .recipe {
    display: block;
    width: 100%;
  }
  .print {
    display: block;
    aspect-ratio: 4 / 3;
  }
  .recipe[aria-current="true"] .print {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  .name,
  .sim {
    display: block;
    padding-right: 30px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    margin-top: 9px;
    font-size: 14px;
    font-weight: 700;
  }
  .sim {
    font-size: 12px;
  }
  .recipe[aria-current="true"] .name,
  .recipe:hover .name {
    color: #fff;
  }
  .star {
    position: absolute;
    right: -6px;
    bottom: 10px;
    display: grid;
    place-content: center;
    width: 28px;
    height: 28px;
  }
  .star:hover,
  .star[aria-pressed="true"] {
    color: #fff;
  }
  .empty {
    grid-column: 1 / -1;
    display: grid;
    gap: 8px;
    justify-items: start;
    padding-top: 12vh;
  }
  .empty h2 {
    font-size: 20px;
  }
  .empty .line {
    margin-top: 10px;
  }
</style>
