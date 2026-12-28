<script lang="ts">
  import { SLOT_COUNT } from "../camera/properties.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import { problemOf, titleOf } from "./outcome.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const isCameraOpen = $derived(ui.view === "edit" && ui.panel === "camera" && !ui.onlyPhoto);
  const c = (number: number) => `C${number}`;

  /** カメラの操作の、終わった結果。成功も失敗も、画面を閉じている間に終わったら、見るか閉じるまで出す */
  const outcome = $derived(camera.result ?? camera.problem ?? camera.developed);
  let seen: unknown = $state.raw(null);
  $effect(() => {
    if (isCameraOpen) {
      seen = outcome;
    }
  });
  const title = $derived.by(() => {
    if (camera.result) {
      return titleOf(camera.result, t);
    }
    if (camera.problem) {
      return problemOf(camera.problem, camera.untouched, t).title;
    }
    return t.camera.developDone;
  });
  const progress = $derived.by(() => {
    const { done, total } = camera.progress;
    switch (camera.phase) {
      case "choosing":
        return { text: t.camera.waiting };
      case "connecting":
        return { text: t.camera.connecting };
      case "reading":
        return { text: t.camera.reading(done, total), done, total };
      case "developing":
        return { text: t.camera.developStages[camera.stage ?? "sending"] };
      case "writing": {
        const what = camera.job ? t.camera.writing[camera.job.kind](c(camera.job.slot), camera.job.recipe) : "";
        return { text: [what, camera.simulated ? "" : t.camera.keepCable].join(" "), done, total: SLOT_COUNT * 2 + 1 };
      }
      default:
        return null;
    }
  });
</script>

<!-- 使う人が知らないと困る状態は、どの画面にいても、直るまで出しておく -->
<div class="banner">
  {#if !isCameraOpen}
    {#if progress}
      <p role="status">
        <span>{progress.text}</span>
        {#if progress.total}
          <progress max={progress.total} value={progress.done} aria-label={t.camera.title}></progress>
        {/if}
        <button class="plain" onclick={() => ui.showCamera()}>{t.camera.look}</button>
      </p>
    {:else if outcome !== null && outcome !== seen}
      <p role={camera.result || camera.problem ? "alert" : "status"}>
        <span>{title}</span>
        <button class="plain" onclick={() => ui.showCamera()}>{t.camera.look}</button>
        <button class="icon" aria-label={t.common.dismiss} title={t.common.dismiss} onclick={() => (seen = outcome)}>
          <Icon name="close" />
        </button>
      </p>
    {:else if camera.pending[0]}
      {const [first] = $derived(camera.pending)}
      <p role="alert">
        <span>{ui.pendingTitle(first)}</span>
        <button class="plain" onclick={() => ui.showCamera()}>{t.camera.look}</button>
      </p>
    {/if}
  {/if}
  {#if recipes.blocked}
    <p role="alert"><span>{t.library.storageBlocked}</span></p>
  {/if}
</div>

<style>
  .banner {
    position: relative;
    z-index: 7;
    grid-row: 2;
  }
  p {
    display: flex;
    gap: 16px;
    align-items: center;
    justify-content: center;
    min-height: 46px;
    padding: 6px 24px;
    font-weight: 500;
    background: var(--paper);
    border-block: 2px solid var(--ink);
  }
  p + p {
    border-top: 0;
  }
  progress {
    width: 140px;
    height: 4px;
    appearance: none;
  }
  progress::-webkit-progress-bar {
    background: var(--line);
  }
  progress::-webkit-progress-value {
    background: var(--ink);
  }
</style>
