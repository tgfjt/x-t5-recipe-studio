<script lang="ts">
  import { tick } from "svelte";
  import { photos } from "../store/photos.svelte.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { PHOTO_TYPES, chooseFiles } from "./files.ts";
  import Failed from "./Failed.svelte";
  import Filmstrip from "./Filmstrip.svelte";
  import Icon from "./Icon.svelte";
  import { openFiles } from "./library.ts";
  import { ratioOf } from "./ratios.ts";
  import Thumb from "./Thumb.svelte";
  import { thumbs } from "./thumbs.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  let list: HTMLUListElement;
  /** 一覧の下のほうを見ていても、読み込んだ写真が見えるようにする */
  async function add(): Promise<void> {
    const before = photos.current.id;
    await openFiles(await chooseFiles(PHOTO_TYPES, true));
    await tick();
    if (photos.current.id !== before) {
      list?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
    }
  }
  /** 押したボタンが消えるので、キーボードの位置を、同じ場所に来た写真へ移す */
  async function remove(entry: PhotoEntry): Promise<void> {
    const at = photos.all.indexOf(entry);
    photos.remove(entry);
    await tick();
    if (document.activeElement === document.body) {
      const left = list.querySelectorAll<HTMLElement>(".photo");
      left[Math.min(at, left.length - 1)]?.focus();
    }
  }
</script>

<section class="photos" aria-label={t.views.photos}>
  <div class="tools">
    <h2>{t.photo.applied(ui.recipeName)}</h2>
    <p class="quiet">{t.photo.local}<br />{t.photo.types}</p>
    <button class="primary" disabled={photos.adding !== null} onclick={add}>
      {t.photo.add}
    </button>
  </div>
  <div class="scroll" {@attach ui.keepPlace("photos", () => photos.current.id)}>
    {#if photos.all.some(({ id }) => thumbs.failed.has(id))}
      <div class="failed" role="alert">
        <Failed failure={t.failures.sampleFailed} />
        <button class="plain" onclick={() => thumbs.retry()}>{t.photo.retry}</button>
      </div>
    {/if}
    <ul bind:this={list}>
      {#each photos.all as entry (entry.id)}
        {const name = $derived(photos.nameOf(entry))}
        <li style:--ratio={ratioOf(entry)}>
          <button
            class="photo pick-photo frame"
            aria-current={entry.id === photos.current.id}
            aria-label={name}
            title={name}
            onclick={() => {
              photos.select(entry.id);
              ui.openEdit();
            }}
          >
            <Thumb {entry} settings={recipes.settings} />
          </button>
          {#if entry.kind !== "sample"}
            <button
              class="icon remove"
              aria-label="{t.photo.remove}: {name}"
              title={t.photo.remove}
              onclick={() => remove(entry)}
            >
              <Icon name="close" />
            </button>
          {/if}
        </li>
      {/each}
    </ul>
  </div>
  <Filmstrip />
</section>

<style>
  .photos {
    display: grid;
    grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
    min-height: 0;
  }
  .tools {
    display: flex;
    gap: 14px;
    align-items: center;
    min-height: 34px;
    flex-wrap: wrap;
    padding: 4px 24px 12px;
  }
  h2 {
    flex: 1;
    font-size: 15px;
    font-weight: 500;
  }
  .quiet {
    font-size: 12px;
  }
  .scroll {
    padding: 6px 24px 24px;
    overflow-y: auto;
  }
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  ul::after {
    flex: 1e6;
    content: "";
  }
  li {
    position: relative;
    flex: var(--ratio) 1 calc(var(--ratio) * 200px);
    max-width: calc(var(--ratio) * 290px);
    aspect-ratio: var(--ratio);
  }
  .photo {
    display: block;
    width: 100%;
    height: 100%;
  }
  .photo:hover {
    outline: 2px solid var(--track);
    outline-offset: 3px;
  }
  .photo[aria-current="true"] {
    outline: 2px solid var(--ink);
    outline-offset: 3px;
  }
  .remove {
    position: absolute;
    top: 6px;
    right: 6px;
    background: var(--paper);
  }
  @media (width < 960px) {
    .scroll {
      overflow: visible;
    }
  }
</style>
