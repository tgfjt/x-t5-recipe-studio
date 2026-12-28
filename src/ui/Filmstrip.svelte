<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { follow } from "./list.ts";
  import { ratioOf } from "./ratios.ts";
  import Thumb from "./Thumb.svelte";
  import { ui } from "./ui.svelte.ts";

  let list: HTMLUListElement;
  // 選んだレシピを、見える位置まで送る
  $effect(() => {
    void recipes.draft.source;
    follow(list);
  });
  const ratio = $derived(Math.min(1.6, Math.max(1, ratioOf(photos.current))));
</script>

<nav aria-label={i18n.t.recipe.list}>
  <ul bind:this={list} style:--ratio={ratio}>
    {#each recipes.all as recipe (recipe.id)}
      {const on = $derived(recipe.id === recipes.draft.source)}
      <li>
        <button aria-current={on} onclick={() => recipes.select(recipe)} title={on ? ui.recipeName : recipe.name}>
          <span class="photo">
            <Thumb entry={photos.current} settings={on ? recipes.settings : recipe.settings} />
          </span>
          <span class="name">{on ? ui.recipeName : recipe.name}</span>
        </button>
      </li>
    {/each}
  </ul>
</nav>

<style>
  nav {
    min-width: 0;
    border-top: 1px solid var(--line);
  }
  ul {
    display: flex;
    gap: 10px;
    padding: 12px 24px 10px;
    overflow-x: auto;
    scrollbar-width: thin;
    scrollbar-color: var(--track) transparent;
  }
  li {
    flex: none;
    width: calc(72px * var(--ratio));
  }
  button {
    display: block;
    width: 100%;
  }
  .photo {
    display: block;
    height: 72px;
  }
  button:hover .photo {
    outline: 2px solid var(--track);
    outline-offset: 2px;
  }
  button[aria-current="true"] .photo,
  button:focus-visible .photo {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  button:focus-visible {
    outline: none;
  }
  .name {
    display: -webkit-box;
    height: 32px;
    margin-top: 6px;
    overflow: hidden;
    color: var(--quiet);
    font-size: 11px;
    line-height: 16px;
    -webkit-box-orient: vertical;
    line-clamp: 2;
    -webkit-line-clamp: 2;
  }
  button[aria-current="true"] .name {
    color: var(--ink);
    font-weight: 500;
  }
</style>
