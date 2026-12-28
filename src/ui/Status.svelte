<script lang="ts">
  import { SLOT_COUNT } from "../camera/properties.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { notices } from "../store/notice.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const isCameraOpen = $derived(ui.view === "edit" && ui.panel === "camera" && !ui.onlyPhoto);
  // 画面を閉じて待っている間に終わったら、結果を知らせる。失敗は、直るまで下の帯に出る
  let isWriting = false;
  $effect(() => {
    const { phase, result } = camera;
    if (phase === "ready" && isWriting && result && !isCameraOpen && ui.doneTitle(result)) {
      notices.show(() => ui.doneTitle(result) ?? "", {
        action: { label: () => i18n.t.camera.look, run: () => ui.showCamera() },
      });
    }
    isWriting = phase === "writing";
  });
  const c = (number: number) => `C${number}`;
</script>

<!-- 使う人が知らないと困る状態は、どの画面にいても、直るまで出しておく -->
<div class="banner">
  {#if camera.phase === "writing" && !isCameraOpen}
    <p role="status">
      <span>
        {camera.job && t.camera.writing[camera.job.kind](c(camera.job.slot), camera.job.recipe)}
        {camera.simulated ? "" : t.camera.keepCable}
      </span>
      <progress max={SLOT_COUNT * 2 + 1} value={camera.progress.done} aria-label={t.camera.title}></progress>
      <button class="plain" onclick={() => ui.showCamera()}>{t.camera.look}</button>
    </p>
  {:else if camera.pending[0] && !isCameraOpen}
    {const [first] = $derived(camera.pending)}
    <p role="alert">
      <span>{ui.pendingTitle(first)}</span>
      <button class="plain" onclick={() => ui.showCamera()}>{t.camera.look}</button>
    </p>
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
