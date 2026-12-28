<script lang="ts">
  import type { Film } from "../engine/film.ts";
  import { isGrid } from "../recipe/values.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import CameraPanel from "./CameraPanel.svelte";
  import Filmstrip from "./Filmstrip.svelte";
  import Icon from "./Icon.svelte";
  import Inspector from "./Inspector.svelte";
  import PhotoPicker from "./PhotoPicker.svelte";
  import Stage from "./Stage.svelte";
  import { ui } from "./ui.svelte.ts";

  let { film, onfatal }: { film: Film; onfatal: () => void } = $props();
  const t = $derived(i18n.t);
  let stage: Stage | undefined = $state();
  let view = $state.raw({ percent: 100, zoomed: false });

  export const zoom = () => (ui.choices ? undefined : stage?.zoom);
</script>

<section class={["edit", { only: ui.onlyPhoto }]} aria-label={t.views.edit}>
  <div class="left">
    <div class="tools">
      {#if ui.choices}
        {const { key, title, closeUp } = $derived(ui.choices)}
        <h2>{title}</h2>
        <p class="quiet">
          {#if closeUp}{t.values.closeUp}{:else if isGrid(key)}{t.values.axes[key]}{/if}
        </p>
        <button class="plain end" onclick={() => ui.endChoosing()}>{t.values.close}</button>
      {:else}
        <PhotoPicker />
        <button class="about" onclick={() => (ui.dialog = "about")}>
          {photos.current.kind === "picture" ? t.photo.fromJpeg : t.photo.approximate}
        </button>
        <button
          class="plain end"
          aria-pressed={ui.compare}
          disabled={ui.pair !== null && !ui.compare}
          onclick={() => (ui.compare = !ui.compare)}
        >
          {t.photo.compare}
        </button>
        <div class="zoom">
          <button class="icon" aria-label={t.photo.zoomOut} title={t.photo.zoomOut} onclick={() => stage?.zoom.out()}>
            <Icon name="minus" />
          </button>
          <button
            class="percent"
            aria-label="{view.percent}% {view.zoomed ? t.photo.fit : t.photo.actual}"
            title={view.zoomed ? t.photo.fit : t.photo.actual}
            onclick={() => stage?.zoom.toggle()}
          >
            {view.percent}%
          </button>
          <button class="icon" aria-label={t.photo.zoomIn} title={t.photo.zoomIn} onclick={() => stage?.zoom.in()}>
            <Icon name="plus" />
          </button>
        </div>
        <button
          class="icon"
          aria-label={t.photo.onlyPhoto}
          title={t.photo.onlyPhoto}
          onclick={() => (ui.onlyPhoto = true)}
        >
          <Icon name="expand" />
        </button>
      {/if}
    </div>
    <Stage bind:this={stage} {film} {onfatal} onview={(next) => (view = next)} />
    {#if !ui.choices && !ui.onlyPhoto}<Filmstrip />{/if}
  </div>
  {#if !ui.onlyPhoto}
    {#if ui.panel === "camera"}<CameraPanel />{:else}<Inspector />{/if}
  {/if}
</section>
{#if ui.onlyPhoto}
  <button
    class="icon leave"
    aria-label={t.photo.leaveOnlyPhoto}
    title={t.photo.leaveOnlyPhoto}
    onclick={() => (ui.onlyPhoto = false)}
  >
    <Icon name="close" />
  </button>
{/if}

<style>
  .edit {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 340px;
    min-height: 0;
    border-top: 1px solid var(--line);
  }
  .left {
    display: grid;
    grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
    min-height: 0;
  }
  .left > :global(.stage) {
    margin: 4px 24px 18px;
  }
  .tools {
    display: flex;
    gap: 12px;
    align-items: center;
    min-width: 0;
    height: 54px;
    padding: 0 24px;
  }
  .tools h2 {
    font-size: 15px;
  }
  .end {
    margin-left: auto;
  }
  .about {
    overflow: hidden;
    color: var(--quiet);
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-decoration: underline;
    text-decoration-color: var(--track);
    text-underline-offset: 3px;
  }
  .about:hover {
    color: var(--ink);
  }
  .zoom {
    display: flex;
    align-items: center;
  }
  .percent {
    width: 48px;
    height: 32px;
    text-align: center;
    border-radius: var(--round);
    font-variant-numeric: tabular-nums;
  }
  .percent:hover {
    background: var(--fill);
  }
  @media (width < 1120px) {
    .tools {
      gap: 8px;
      padding: 0 16px 0 20px;
    }
  }
  .only {
    position: fixed;
    inset: 0;
    z-index: 5;
    grid-template-columns: minmax(0, 1fr);
    background: var(--back);
    border: 0;
  }
  .only .left {
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  }
  .only .tools {
    display: none;
  }
  .only .left > :global(.stage) {
    margin: 0;
  }
  .leave {
    position: fixed;
    top: 14px;
    right: 14px;
    z-index: 6;
    background: var(--paper);
  }
</style>
