<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Thumb from "./Thumb.svelte";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  let list: HTMLUListElement;
  $effect(() => {
    void recipes.draft.source;
    list
      .querySelector("[aria-current=true]")
      ?.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
  });
</script>

<section class="shelf" aria-label={t.recipe.shelf}>
  <ul bind:this={list}>
    {#each ui.shown as recipe (recipe.id)}
      {const on = $derived(recipe.id === recipes.draft.source)}
      <li>
        <button aria-current={on} onclick={() => recipes.select(recipe)}>
          <span class="print">
            <Thumb entry={photos.current} settings={[on ? recipes.settings : recipe.settings]} />
          </span>
          <span class="name">
            <span>{on ? recipes.name : recipe.name}</span>
            {#if on && recipes.changed}<b>{t.recipe.changed}</b>{/if}
          </span>
        </button>
      </li>
    {:else}
      <li class="none">
        {t.library.emptySearch}
        <button class="line" onclick={() => ui.clearFilters()}>{t.library.clearSearch}</button>
      </li>
    {/each}
  </ul>
</section>

<style>
  .shelf {
    grid-area: shelf;
    min-width: 0;
  }
  ul {
    display: flex;
    gap: 10px;
    padding: 4px 4px 6px;
    margin: 0 -4px;
    overflow-x: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  li button:not(.line) {
    display: block;
    width: 100px;
  }
  .print {
    display: block;
    height: 66px;
  }
  .name {
    display: flex;
    gap: 5px;
    margin-top: 6px;
    font-size: 12px;
    white-space: nowrap;
  }
  .name span {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name b {
    flex: none;
  }
  button[aria-current="true"] .print {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  button[aria-current="true"] .name,
  button:not(.line):hover .name {
    color: #fff;
  }
  .none {
    display: flex;
    align-items: center;
    gap: 16px;
    height: 88px;
  }
</style>
