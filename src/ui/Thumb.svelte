<script lang="ts">
  import { lookOf } from "../engine/look.ts";
  import type { Settings } from "../recipe/settings.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { THUMB_LIMIT, thumbs } from "./thumbs.ts";

  interface Props {
    entry: PhotoEntry;
    settings: ReadonlyArray<Settings>;
    columns?: number;
    fit?: "cover" | "contain";
  }
  let { entry, settings, columns = 1, fit = "cover" }: Props = $props();

  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let height = $state(0);
  let near = $state(false);
  let restored = $state(0);

  $effect(() => {
    const seen = new IntersectionObserver(([item]) => (near = item?.isIntersecting ?? false), { rootMargin: "200px" });
    seen.observe(canvas);
    const stop = thumbs.onrestore(() => restored++);
    return () => {
      seen.disconnect();
      stop();
      thumbs.cancel(canvas);
    };
  });

  $effect(() => {
    void restored;
    if (!near || width === 0 || height === 0) {
      return;
    }
    const ratio = Math.min(devicePixelRatio, 2, THUMB_LIMIT / Math.max(width, height));
    const size = [Math.round(width * ratio), Math.round(height * ratio)] as const;
    if (canvas.width !== size[0]) {
      canvas.width = size[0];
    }
    if (canvas.height !== size[1]) {
      canvas.height = size[1];
    }
    thumbs.request(canvas, { entry, columns, fit, cells: settings.map((item) => lookOf(item, entry.kelvin)) });
  });
</script>

<canvas bind:this={canvas} bind:clientWidth={width} bind:clientHeight={height} aria-hidden="true"></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    height: 100%;
    /* 焼きあがるまでの紙の色 */
    background: #5c5c5c;
  }
</style>
