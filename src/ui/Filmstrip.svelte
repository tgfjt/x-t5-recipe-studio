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
  // Tab では選んだレシピだけに止まり、矢印で前後へ移る
  const hasCurrent = $derived(ui.all.some(({ id }) => id === recipes.draft.source));
  const ratio = $derived(Math.min(1.6, Math.max(1, ratioOf(photos.current))));
</script>

<nav aria-label={i18n.t.recipe.list}>
  <ul bind:this={list} style:--ratio={ratio}>
    {#each ui.all as recipe, i (recipe.id)}
      {const on = $derived(recipe.id === recipes.draft.source)}
      {const { name, mark, settings } = $derived(ui.look(recipe))}
      <li>
        <button
          aria-current={on}
          tabindex={on || (i === 0 && !hasCurrent) ? 0 : -1}
          onclick={() => recipes.select(recipe)}
          title={name + mark}
        >
          <span class="photo frame">
            <Thumb entry={photos.current} {settings} />
          </span>
          <span class="name">{name}<span class="visually-hidden">{mark}</span></span>
          {#if mark}<span class="mark" aria-hidden="true">{mark.replace(/[（）()]/g, "").trim()}</span>{/if}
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
    width: max(96px, 72px * var(--ratio));
  }
  button {
    position: relative;
    display: block;
    width: 100%;
  }
  .photo {
    display: block;
    /* 縦の写真でも、名前の幅は縮めない */
    width: calc(72px * var(--ratio));
    height: 72px;
  }
  button:hover .photo {
    outline: 2px solid var(--track);
    outline-offset: 2px;
  }
  button[aria-current="true"] .photo {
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
  /* 長い名前でも切れないように、写真に重ねる */
  .mark {
    display: block;
    position: absolute;
    top: 54px;
    left: 3px;
    padding: 0 4px;
    color: #fff;
    font-size: 10px;
    line-height: 15px;
    white-space: nowrap;
    background: rgb(0 0 0 / 72%);
    border-radius: 3px;
  }
  .mark::first-letter {
    text-transform: uppercase;
  }
  button[aria-current="true"] .name {
    color: var(--ink);
    font-weight: 500;
  }
</style>
