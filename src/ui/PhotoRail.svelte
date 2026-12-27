<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import Thumb from "./Thumb.svelte";
  import { chooseFiles, PHOTO_TYPES } from "./files.ts";

  const t = $derived(i18n.t);
  let list: HTMLUListElement;

  // 選んだ写真を、見える位置まで送る
  $effect(() => {
    void photos.current.id;
    list.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });

  async function add(): Promise<void> {
    await photos.open(await chooseFiles(PHOTO_TYPES, true));
  }
</script>

<nav class="rail" aria-label={t.photo.list}>
  <button class="add" onclick={add} disabled={photos.adding !== null}>
    <Icon name="plus" />
    <span>{t.photo.add}</span>
  </button>
  <ul bind:this={list}>
    {#each photos.all as entry (entry.id)}
      {const name = $derived(photos.nameOf(entry))}
      <li>
        <button
          class="photo"
          aria-current={entry.id === photos.current.id}
          aria-label={name}
          title={name}
          onclick={() => photos.select(entry.id)}
        >
          <Thumb {entry} settings={[recipes.settings]} />
        </button>
        {#if entry.kind !== "sample"}
          <button
            class="remove"
            aria-label="{t.photo.remove}: {name}"
            title={t.photo.remove}
            onclick={() => photos.remove(entry)}
          >
            <Icon name="close" />
          </button>
        {/if}
      </li>
    {/each}
  </ul>
</nav>

<style>
  .rail {
    grid-area: rail;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 0;
  }
  .add {
    display: grid;
    grid-template-columns: 14px 1fr;
    gap: 6px;
    align-items: center;
    width: 84px;
    min-height: 34px;
    margin-left: 4px;
    font-size: 12px;
    line-height: 1.25;
  }
  .add:hover {
    color: #fff;
  }
  ul {
    display: grid;
    gap: 8px;
    align-content: start;
    min-height: 0;
    padding: 4px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  li {
    position: relative;
  }
  .photo {
    display: block;
    width: 84px;
    height: 63px;
  }
  .photo[aria-current="true"] {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  .remove {
    position: absolute;
    top: 0;
    right: 0;
    display: grid;
    place-content: center;
    width: 24px;
    height: 24px;
    color: #fff;
    background: #000;
    opacity: 0;
  }
  li:hover .remove,
  .remove:focus-visible {
    opacity: 1;
  }
</style>
