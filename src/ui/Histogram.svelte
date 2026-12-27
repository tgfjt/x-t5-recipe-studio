<script lang="ts">
  import type { Histogram } from "../engine/developer.ts";
  import { i18n } from "../text/i18n.svelte.ts";

  let { data }: { data: Histogram | null } = $props();

  const HEIGHT = 72;
  const channels = ["r", "g", "b"] as const;
  const top = $derived.by(() => {
    if (!data) {
      return 1;
    }
    // 両端の白とびと黒つぶれは振りきれてよいので、高さを決めるときは外す
    const inner = channels.flatMap((key) => [...data[key].subarray(3, 253)]);
    return Math.max(1, ...inner);
  });

  function path(values: Uint32Array): string {
    const points = Array.from({ length: 128 }, (_, i) => {
      const value = Math.max(values[i * 2] ?? 0, values[i * 2 + 1] ?? 0);
      return `L${i * 2 + 1} ${(HEIGHT * (1 - Math.min(1, Math.sqrt(value / top)))).toFixed(1)}`;
    });
    return `M0 ${HEIGHT}${points.join("")}L256 ${HEIGHT}Z`;
  }
</script>

<svg viewBox="0 0 256 {HEIGHT}" preserveAspectRatio="none" role="img" aria-label={i18n.t.photo.histogram}>
  <rect width="256" height={HEIGHT} fill="#000" />
  {#if data}
    <path d={path(data.r)} fill="#f00" />
    <path d={path(data.g)} fill="#0f0" />
    <path d={path(data.b)} fill="#00f" />
  {/if}
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    height: 72px;
    isolation: isolate;
  }
  path {
    mix-blend-mode: screen;
    fill-opacity: 0.86;
  }
</style>
