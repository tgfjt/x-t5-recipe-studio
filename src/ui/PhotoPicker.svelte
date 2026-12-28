<script lang="ts">
  import { DEFAULTS } from "../recipe/settings.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { PHOTO_TYPES, chooseFiles } from "./files.ts";
  import Icon from "./Icon.svelte";
  import { openFiles } from "./library.ts";
  import { ratioOf } from "./ratios.ts";
  import Thumb from "./Thumb.svelte";

  const t = $derived(i18n.t);
  const name = $derived(photos.nameOf(photos.current));
  let popup: HTMLElement;
  let isOpen = $state(false);

  async function add(): Promise<void> {
    const files = await chooseFiles(PHOTO_TYPES, true);
    if (files.length > 0) {
      popup.hidePopover();
      await openFiles(files);
    }
  }
</script>

<button class="open" popovertarget="photo-picker" aria-label={t.photo.choose(name)} title={t.photo.choose(name)}>
  <span class="small"><Thumb entry={photos.current} settings={DEFAULTS} /></span>
  <span class="name">{name}</span>
  <Icon name="down" />
</button>
<div
  id="photo-picker"
  popover
  role="group"
  aria-label={t.photo.list}
  bind:this={popup}
  ontoggle={(event) => (isOpen = event.newState === "open")}
>
  {#if isOpen}
    <div class="add">
      <button class="plain" disabled={photos.adding !== null} onclick={add}>{t.photo.add}</button>
      <p class="quiet">{t.photo.local}<br />{t.photo.types}</p>
    </div>
    <ul>
      {#each photos.all as entry (entry.id)}
        {const label = $derived(photos.nameOf(entry))}
        <li style:--ratio={ratioOf(entry)}>
          <button
            class="pick-photo frame"
            aria-current={entry.id === photos.current.id}
            aria-label={label}
            title={label}
            onclick={() => {
              photos.select(entry.id);
              popup.hidePopover();
            }}
          >
            <Thumb {entry} settings={DEFAULTS} />
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .open {
    display: flex;
    gap: 10px;
    align-items: center;
    min-width: 0;
    height: 34px;
    padding: 0 10px 0 3px;
    font-weight: 500;
    background: var(--fill);
    border-radius: var(--round);
    anchor-name: --photo-picker;
  }
  .open:hover {
    background: #dcdcdc;
  }
  .small {
    flex: none;
    width: 40px;
    height: 28px;
    overflow: hidden;
    border-radius: 5px;
  }
  .name {
    display: -webkit-box;
    overflow: hidden;
    text-align: left;
    -webkit-box-orient: vertical;
    line-clamp: 1;
    -webkit-line-clamp: 1;
  }
  /* 狭い画面では、名前を切らずに 2 行で出す */
  @media (width < 1120px) {
    .name {
      font-size: 12px;
      line-height: 15px;
      line-clamp: 2;
      -webkit-line-clamp: 2;
    }
  }
  [popover] {
    top: anchor(bottom);
    left: anchor(left);
    width: 588px;
    max-height: min(620px, 78vh);
    padding: 16px;
    overflow-y: auto;
    position-anchor: --photo-picker;
  }
  .add {
    display: flex;
    gap: 12px;
    align-items: center;
    margin-bottom: 14px;
    font-size: 12px;
  }
  ul {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  ul::after {
    flex: 1e6;
    content: "";
  }
  li {
    flex: var(--ratio) 1 calc(var(--ratio) * 88px);
    max-width: calc(var(--ratio) * 130px);
    aspect-ratio: var(--ratio);
  }
  li button {
    display: block;
    width: 100%;
    height: 100%;
  }
  li button:hover {
    outline: 2px solid var(--track);
    outline-offset: 1px;
  }
  li button[aria-current="true"] {
    outline: 2px solid var(--ink);
    outline-offset: 1px;
  }
</style>
