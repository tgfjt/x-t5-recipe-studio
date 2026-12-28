<script lang="ts">
  import type { Histogram } from "../engine/developer.ts";
  import { lookOf } from "../engine/look.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { thumbs } from "./thumbs.ts";

  let data: Histogram | null = $state.raw(null);
  // 値を続けて動かしている間は待ち、止まってから数える
  $effect(() => {
    const entry = photos.current;
    const look = lookOf(recipes.settings, entry.kelvin);
    let gone = false;
    const timer = setTimeout(() => {
      thumbs
        .histogram(entry, look)
        .catch(() => null)
        .then((next) => {
          if (!gone) {
            data = next;
          }
        });
    }, 60);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  });

  const HEIGHT = 72;
  const channels = ["r", "g", "b"] as const;
  const top = $derived.by(() => {
    const counts = data;
    if (!counts) {
      return 1;
    }
    // 両端の白とびと黒つぶれは振りきれてよいので、高さを決めるときは外す
    const inner = channels.flatMap((key) => [...counts[key].subarray(3, 253)]);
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
  <!-- 3 色が重なった所が、色のない灰色になる組み合わせ -->
  {#if data}
    <path d={path(data.r)} fill="#ff8f8f" />
    <path d={path(data.g)} fill="#8ad48a" />
    <path d={path(data.b)} fill="#8fa6ff" />
  {/if}
</svg>

<style>
  svg {
    display: block;
    width: 100%;
    height: 56px;
    background: var(--back);
    isolation: isolate;
  }
  path {
    mix-blend-mode: multiply;
  }
</style>
