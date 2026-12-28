<script lang="ts">
  import { onMount } from "svelte";
  import type { Film } from "../engine/film.ts";
  import { isMono } from "../recipe/settings.ts";
  import type { RowKey } from "../recipe/values.ts";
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
  /** 値をすべては並べない設定。何を省いたかを添える */
  const hasNote = (key: RowKey): key is keyof typeof t.values.notes => key in t.values.notes;
  // 狭い画面ではページ全体が動くので、前の画面の位置を引きつがない
  onMount(() => (document.documentElement.scrollTop = 0));
  let stage: Stage | undefined = $state();
  let view = $state.raw<{ percent: number | null; zoomed: boolean }>({ percent: null, zoomed: false });

  export const zoom = () => (ui.choices ? undefined : stage?.zoom);
</script>

<section class={["edit", { only: ui.onlyPhoto }]} aria-label={t.views.edit}>
  <div class="left">
    <div class="tools">
      {#if ui.choices}
        {const { key, title, closeUp } = $derived(ui.choices)}
        <h2>{title}</h2>
        <p class="quiet">
          {closeUp ? t.values.closeUp : hasNote(key) ? t.values.notes[key] : ""}
        </p>
        <button class="plain end" onclick={() => ui.endChoosing()}>{t.values.close}</button>
      {:else}
        <PhotoPicker />
        <button class="about" onclick={() => (ui.dialog = "about")}>
          {photos.current.kind !== "picture"
            ? t.photo.approximate
            : photos.current.shot && isMono(photos.current.shot)
              ? t.photo.fromMono
              : t.photo.fromJpeg}
        </button>
        <button
          class="plain end versus"
          aria-label={t.photo.compare}
          title={t.photo.compare}
          aria-pressed={ui.compare}
          disabled={ui.pair !== null && !ui.compare}
          onclick={() => (ui.compare = !ui.compare)}
        >
          <Icon name="versus" /><span>{t.photo.compare}</span>
        </button>
        <div class="zoom">
          <button class="icon" aria-label={t.photo.zoomOut} title={t.photo.zoomOut} onclick={() => stage?.zoom.out()}>
            <Icon name="minus" />
          </button>
          <button
            class="percent"
            aria-label="{view.percent === null ? '' : `${view.percent}% `}{view.zoomed ? t.photo.fit : t.photo.actual}"
            title={view.zoomed ? t.photo.fit : t.photo.actual}
            onclick={() => stage?.zoom.toggle()}
          >
            {view.percent === null ? "" : `${view.percent}%`}
          </button>
          <button class="icon" aria-label={t.photo.zoomIn} title={t.photo.zoomIn} onclick={() => stage?.zoom.in()}>
            <Icon name="plus" />
          </button>
        </div>
        <button
          class="icon enter"
          aria-label={t.photo.onlyPhoto}
          title={t.photo.onlyPhoto}
          onclick={() => ui.setOnlyPhoto(true)}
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
    onclick={() => ui.setOnlyPhoto(false)}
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
    flex: none;
    font-size: 15px;
  }
  .end {
    margin-left: auto;
  }
  .versus {
    display: flex;
    gap: 7px;
    align-items: center;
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
    .versus {
      padding: 5px 9px;
    }
    .versus span {
      display: none;
    }
  }
  @media (width < 960px) {
    .edit {
      grid-template: max(520px, 80dvh) auto / minmax(0, 1fr);
    }
    .edit > :global(.panel) {
      border-top: 1px solid var(--line);
      border-left: 0;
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
