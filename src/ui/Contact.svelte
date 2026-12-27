<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Scale from "./Scale.svelte";
  import Thumb from "./Thumb.svelte";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  let hovered = $state(-1);
  const strip = $derived(ui.splits ? ui.strip : null);
  const settings = $derived(
    !strip
      ? [recipes.settings]
      : hovered >= 0
        ? strip.steps.slice(hovered, hovered + 1).map((step) => step.settings)
        : strip.steps.map((step) => step.settings),
  );

  /** 帯を開いているときは押した帯を選び、閉じているときは写真を選ぶ */
  function press(event: MouseEvent, entry: PhotoEntry): void {
    if (!strip || event.detail === 0) {
      photos.select(entry.id);
      return;
    }
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const column = Math.floor(((event.clientX - box.left) / box.width) * strip.columns);
    const row = Math.floor(((event.clientY - box.top) / box.height) * strip.rows);
    ui.pick(row * strip.columns + column);
  }
</script>

<section class="contact" aria-label={t.views.photos}>
  <ul>
    {#each photos.all as entry (entry.id)}
      {const name = $derived(photos.nameOf(entry))}
      <li>
        <button
          aria-current={entry.id === photos.current.id}
          aria-label={name}
          onclick={(event) => press(event, entry)}
          ondblclick={() => !strip && ui.show("photo")}
        >
          <Thumb {entry} {settings} columns={hovered >= 0 ? 1 : (strip?.columns ?? 1)} />
        </button>
        <span>{name}</span>
      </li>
    {/each}
  </ul>
</section>
<Scale onhover={(index) => (hovered = index)} {hovered} onchoose={(index) => ui.pick(index)} />

<style>
  .contact {
    grid-area: stage;
    min-height: 0;
    padding: 4px;
    margin: -4px;
    overflow-y: auto;
    scrollbar-width: none;
  }
  ul {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(218px, 1fr));
    gap: 14px 12px;
  }
  button {
    display: block;
    width: 100%;
    aspect-ratio: 4 / 3;
  }
  button[aria-current="true"] {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  span {
    display: block;
    margin-top: 5px;
    font-size: 12px;
  }
</style>
