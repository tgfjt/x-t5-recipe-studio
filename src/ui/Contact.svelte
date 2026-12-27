<script lang="ts">
  import { photos } from "../store/photos.svelte.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Scale from "./Scale.svelte";
  import Thumb from "./Thumb.svelte";
  import { ui } from "./ui.svelte.ts";
  import type { OpenStrip } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  let hovered = $state(-1);
  /** 写真の上で指している帯 */
  let pointed: { photo: string; index: number } | null = $state(null);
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
    ui.pick(bandAt(event, strip));
    pointed = null;
  }

  function bandAt(event: MouseEvent, { columns, rows }: OpenStrip): number {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const cell = (at: number, size: number, count: number) =>
      Math.min(count - 1, Math.max(0, Math.floor((at / size) * count)));
    return (
      cell(event.clientY - box.top, box.height, rows) * columns + cell(event.clientX - box.left, box.width, columns)
    );
  }

  /** 帯 1 本の位置。写真の幅と高さに対する割合 */
  function place(index: number, { columns, rows }: OpenStrip): string {
    const [width, height] = [100 / columns, 100 / rows];
    const [left, top] = [(index % columns) * width, Math.floor(index / columns) * height];
    return `left: ${left}%; top: ${top}%; width: ${width}%; height: ${height}%`;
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
          onpointermove={(event) =>
            event.pointerType !== "touch" &&
            (pointed = strip && hovered < 0 ? { photo: entry.id, index: bandAt(event, strip) } : null)
          }
          onpointerleave={() => (pointed = null)}
        >
          <Thumb {entry} {settings} columns={hovered >= 0 ? 1 : (strip?.columns ?? 1)} />
          {#if strip && strip.rows > 1}
            <em style:background-size="{100 / strip.columns}% {100 / strip.rows}%"></em>
            {#if strip.current >= 0 && hovered < 0}<b style={place(strip.current, strip)}></b>{/if}
          {/if}
          {#if strip && pointed?.photo === entry.id}<i style={place(pointed.index, strip)}></i>{/if}
        </button>
        <span>{name}</span>
      </li>
    {/each}
  </ul>
</section>
<Scale
  onhover={(index) => (hovered = index)}
  hovered={pointed && strip ? pointed.index : hovered}
  onchoose={(index) => ui.pick(index)}
/>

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
    position: relative;
    display: block;
    width: 100%;
    aspect-ratio: 4 / 3;
  }
  i,
  b,
  em {
    position: absolute;
    pointer-events: none;
  }
  i {
    border: 2px solid #fff;
    outline: 1px solid #000;
  }
  b {
    border: 1px solid #fff;
  }
  /* 縦にも値が変わることが分かるように、格子の境目を引く */
  em {
    inset: 0;
    background:
      linear-gradient(90deg, transparent calc(100% - 1px), rgb(0 0 0 / 60%) 0),
      linear-gradient(transparent calc(100% - 1px), rgb(0 0 0 / 60%) 0);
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
