<script lang="ts">
  import { Developer } from "../engine/developer.ts";
  import type { Photo } from "../engine/developer.ts";
  import type { Film } from "../engine/film.ts";
  import { TONE_OF, lookOf } from "../engine/look.ts";
  import { DEFAULTS } from "../recipe/settings.ts";
  import type { Settings } from "../recipe/settings.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { photos } from "../store/photos.svelte.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Scale from "./Scale.svelte";
  import { Stage } from "./stage.ts";
  import type { Cell, Layout } from "./stage.ts";
  import { ui } from "./ui.svelte.ts";

  let { film, onfatal }: { film: Film; onfatal: () => void } = $props();
  const t = $derived(i18n.t);

  let canvas: HTMLCanvasElement;
  let host: HTMLDivElement;
  let scale: Scale | undefined = $state();
  let stage: Stage | null = $state.raw(null);
  let developer: Developer | null = null;
  let photo: Photo | null = $state.raw(null);
  let photoOf = $state("");
  let phase: "loading" | "ready" | "failed" = $state("loading");
  let attempt = $state(0);
  let layout = $state.raw<Layout | null>(null);
  let hovered = $state(-1);
  let zoomed = $state(false);

  const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

  $effect(() => {
    let engine: Stage;
    const build = () => {
      try {
        developer = new Developer(canvas, film);
      } catch {
        onfatal();
        return false;
      }
      engine = new Stage(developer, still);
      engine.onlayout = (next) => {
        layout = next;
        zoomed = !engine.isFit;
        scale?.place(next);
      };
      stage = engine;
      photo = null;
      photoOf = "";
      return true;
    };
    if (!build()) {
      return;
    }
    const measure = () => engine.resize(host.clientWidth, host.clientHeight, Math.min(devicePixelRatio, 2));
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    const lost = (event: Event) => event.preventDefault();
    const restored = () => {
      if (build()) {
        measure();
      }
      attempt++;
    };
    canvas.addEventListener("webglcontextlost", lost);
    canvas.addEventListener("webglcontextrestored", restored);
    return () => {
      watch.disconnect();
      canvas.removeEventListener("webglcontextlost", lost);
      canvas.removeEventListener("webglcontextrestored", restored);
      engine.dispose();
    };
  });

  // 写真を選ぶと、まず小さい写真を引きのばして見せ、本来の大きさが届いたら差しかえる
  $effect(() => {
    const entry = photos.current;
    const engine = stage;
    void attempt;
    if (!engine) {
      return;
    }
    let gone = false;
    phase = "loading";
    const swap = (next: Photo, keepView: boolean) => {
      const old = photo;
      const first = photoOf === "";
      photo = next;
      photoOf = entry.id;
      engine.setPhoto(next, keepView);
      if (old) {
        developer?.remove(old);
      }
      if (first && ui.welcome) {
        engine.expose(55);
      }
    };
    void (async () => {
      try {
        const small = await photos.small(entry);
        if (gone || !developer) {
          return;
        }
        if (photoOf !== "") {
          swap(developer.add(small), false);
        }
        const full = await photos.full(entry);
        if (gone || !developer) {
          return;
        }
        swap(developer.add(full.pixels, full.original), photoOf === entry.id);
        phase = "ready";
      } catch {
        if (!gone) {
          phase = "failed";
        }
      }
    })();
    return () => (gone = true);
  });

  const cell = (settings: Settings | "original", entry: PhotoEntry): Cell =>
    settings === "original" ? settings : lookOf(settings, entry.kelvin);

  $effect(() => {
    const entry = photos.current;
    const own = entry.kind === "sample" ? DEFAULTS : "original";
    stage?.setWhole(cell(ui.peek ? own : recipes.settings, entry));
  });

  // カメラが現像した画像は、比べる相手として写真に持たせる
  $effect(() => {
    const { developed } = camera;
    if (photo && developer && developed?.photo === photoOf) {
      developer.setOriginal(photo, developed.image);
      stage?.wake();
    }
  });

  let dividerAt = $state(50);
  let opened = "";
  let lastStep = -1;
  $effect(() => {
    const engine = stage;
    const { strip, splits, pair } = ui;
    const entry = photos.current;
    if (!engine) {
      return;
    }
    if (strip && splits) {
      const cells = strip.steps.map((step) => cell(step.settings, entry));
      engine.open({ id: strip.id, columns: strip.columns, rows: strip.rows, cells, current: strip.current });
      if (opened !== strip.id) {
        hovered = -1;
      }
      opened = strip.id;
      lastStep = strip.current;
    } else if (pair) {
      engine.pair(cell(pair.left, entry), opened === "pair" ? engine.divider : 0.5);
      dividerAt = Math.round(engine.divider * 100);
      opened = "pair";
    } else if (opened) {
      engine.close(chosen ?? lastStep);
      opened = "";
      chosen = null;
    }
  });

  let repeating = false;
  let closeUp = false;
  let detailOf = "";
  $effect(() => {
    const engine = stage;
    const target = photo;
    const { repeat, needsCloseUp, stripKey } = ui;
    const tone = stripKey ? TONE_OF[stripKey as keyof Settings] : undefined;
    const place = `${photoOf} ${tone ?? ""}`;
    if (!engine || !target || !developer) {
      return;
    }
    if (!repeat) {
      if (repeating) {
        engine.repeat(null);
        if (closeUp) {
          engine.fit();
        }
      }
      repeating = false;
      detailOf = "";
      return;
    }
    // 開いたまま写真や設定を変えたら、違いの見える場所へ移る
    if (repeating && detailOf === place) {
      return;
    }
    if (engine.isFit || repeating) {
      closeUp = needsCloseUp;
      const at = developer.detail(target, lookOf(DEFAULTS, photos.current.kelvin), tone);
      engine.repeat(at, needsCloseUp ? 2 : undefined);
    } else {
      closeUp = false;
      engine.repeat(engine.center);
    }
    repeating = true;
    detailOf = place;
  });

  $effect(() => stage?.hover(hovered));

  $effect(() => {
    if (stage) {
      stage.low = !ui.onlyPhoto;
      stage.wake();
    }
  });

  let chosen: number | null = null;
  export function choose(index: number): void {
    chosen = index;
    ui.pick(index);
  }

  export const zoom = {
    in: () => stage?.zoomBy(1.5),
    out: () => stage?.zoomBy(1 / 1.5),
    fit: () => stage?.fit(),
    actual: () => stage?.actual(),
  };

  // ── ポインター

  let press: { id: number; x: number; y: number; moved: boolean } | null = null;
  let dragging = $state(false);

  function local(event: MouseEvent): [number, number] {
    const box = host.getBoundingClientRect();
    return [event.clientX - box.left, event.clientY - box.top];
  }

  function down(event: PointerEvent): void {
    if (event.button !== 0) {
      return;
    }
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    canvas.setPointerCapture(event.pointerId);
  }

  function move(event: PointerEvent): void {
    const engine = stage;
    if (!engine) {
      return;
    }
    if (press?.id === event.pointerId) {
      const dx = event.clientX - press.x;
      const dy = event.clientY - press.y;
      if (!press.moved && Math.hypot(dx, dy) < 4) {
        return;
      }
      press = { ...press, x: event.clientX, y: event.clientY, moved: true };
      const movable = zoomed || ui.repeat;
      dragging = movable;
      if (movable) {
        engine.panBy(dx, dy);
      }
      return;
    }
    if (event.pointerType !== "touch") {
      hovered = engine.indexAt(...local(event));
    }
  }

  function up(event: PointerEvent): void {
    const clicked = press?.id === event.pointerId && !press.moved;
    press = null;
    dragging = false;
    if (!clicked || !stage) {
      return;
    }
    const [x, y] = local(event);
    if (ui.splits) {
      const index = stage.indexAt(x, y);
      if (index >= 0) {
        choose(index);
      }
    } else if (zoomed) {
      stage.fit();
    } else {
      // 押した場所を中心に、写真の 1 画素が見える大きさまで寄る
      stage.zoomBy(Math.max(2, 1 / (layout?.scale ?? 1)), x, y);
    }
  }

  function wheel(event: WheelEvent): void {
    if (!stage) {
      return;
    }
    event.preventDefault();
    // ホイールの 1 目盛りとピンチは拡大、トラックパッドの 2 本指は移動
    const isWheel = event.deltaX === 0 && (event.deltaMode !== 0 || Math.abs(event.deltaY) >= 80);
    if (event.ctrlKey || isWheel || !zoomed) {
      const amount = event.deltaMode === 1 ? event.deltaY * 24 : event.deltaY;
      const speed = event.ctrlKey && Math.abs(amount) < 50 ? 0.01 : 0.0022;
      const direct = !isWheel;
      stage.zoomBy(Math.exp(-amount * speed), ...local(event), direct);
    } else {
      stage.panBy(-event.deltaX, -event.deltaY);
    }
  }

  // ── 境目

  function slide(at: number): void {
    dividerAt = Math.round(Math.min(100, Math.max(0, at * 100)));
    stage?.drag(dividerAt / 100);
  }
  function dragDivider(event: PointerEvent): void {
    const { frame } = layout ?? {};
    if (!frame || !(event.currentTarget as HTMLElement).hasPointerCapture(event.pointerId)) {
      return;
    }
    slide((local(event)[0] - frame.x) / frame.width);
  }
  function keyDivider(event: KeyboardEvent): void {
    const steps: Record<string, number> = { ArrowLeft: -2, ArrowRight: 2, Home: -100, End: 100 };
    const step = steps[event.key];
    if (step === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    slide((dividerAt + step) / 100);
  }
  const line = $derived(layout?.columns[1] ?? 0);
  const name = $derived(photos.nameOf(photos.current));
</script>

<div class="stage" bind:this={host}>
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    class={{ strip: ui.splits, zoomed, dragging }}
    bind:this={canvas}
    role="img"
    aria-label={t.photo.alt(name, ui.recipeName)}
    aria-busy={phase === "loading"}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (press = null)}
    onpointerleave={() => (hovered = -1)}
    onwheel={wheel}
  ></canvas>
  {#if ui.strip && ui.splits && ui.strip.rows > 1 && layout}
    {const { columns, rows, frame } = $derived(layout)}
    {const at = $derived(ui.strip)}
    {const column = $derived(at.current % at.columns)}
    {const row = $derived(Math.floor(at.current / at.columns))}
    <div class="grid" aria-hidden="true">
      {#each columns.slice(1, -1) as x, i (i)}
        <i style:left="{x}px" style:top="{frame.y}px" style:width="1px" style:height="{frame.height}px"></i>
      {/each}
      {#each rows.slice(1, -1) as y, i (i)}
        <i style:left="{frame.x}px" style:top="{y}px" style:width="{frame.width}px" style:height="1px"></i>
      {/each}
      {#if at.current >= 0}
        <b
          style:left="{columns[column]}px"
          style:top="{rows[row]}px"
          style:width="{(columns[column + 1] ?? 0) - (columns[column] ?? 0)}px"
          style:height="{(rows[row + 1] ?? 0) - (rows[row] ?? 0)}px"
        ></b>
      {/if}
    </div>
  {/if}
  {#if ui.pair && layout}
    <div
      class="divider"
      style:left="{line}px"
      style:top="{layout.frame.y}px"
      style:height="{layout.frame.height}px"
      role="slider"
      tabindex="0"
      aria-label={t.photo.divider}
      aria-valuemin="0"
      aria-valuemax="100"
      aria-valuenow={dividerAt}
      aria-valuetext="{ui.pair.leftLabel} {dividerAt}%"
      onpointerdown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onpointermove={dragDivider}
      onkeydown={keyDivider}
    ></div>
  {/if}
  {#if phase === "failed"}
    <div class="failed" role="alert">
      <p>{t.photo.failed}</p>
      <button class="line" onclick={() => attempt++}>{t.photo.retry}</button>
    </div>
  {/if}
</div>
<Scale
  bind:this={scale}
  {layout}
  {hovered}
  {zoomed}
  loading={phase === "loading"}
  onhover={(index) => (hovered = index)}
  onchoose={choose}
  {zoom}
/>

<style>
  .stage {
    position: relative;
    grid-area: stage;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }
  canvas {
    position: absolute;
    inset: 0;
    display: block;
    width: 100%;
    height: 100%;
    touch-action: none;
    cursor: zoom-in;
  }
  canvas.zoomed {
    cursor: zoom-out;
  }
  canvas.strip {
    cursor: pointer;
  }
  canvas.dragging {
    cursor: grabbing;
  }
  .grid {
    position: absolute;
    inset: 0;
    pointer-events: none;
  }
  .grid i,
  .grid b {
    position: absolute;
  }
  .grid i {
    background: rgb(0 0 0 / 60%);
  }
  .grid b {
    border: 2px solid #fff;
  }
  .divider {
    position: absolute;
    width: 25px;
    margin-left: -12px;
    cursor: ew-resize;
    touch-action: none;
  }
  .divider::before {
    content: "";
    position: absolute;
    inset: 0 11px;
    background: #fff;
    box-shadow: 0 0 0 1px #000;
  }
  .divider::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 5px;
    width: 15px;
    height: 32px;
    margin-top: -16px;
    background:
      linear-gradient(#000, #000) 5px 50% / 1px 14px no-repeat,
      linear-gradient(#000, #000) 9px 50% / 1px 14px no-repeat,
      #fff;
    box-shadow: 0 0 0 1px #000;
  }
  .divider:focus-visible {
    outline: none;
    box-shadow: none;
  }
  .divider:focus-visible::after {
    outline: 2px solid #fff;
    outline-offset: 3px;
  }
  .failed {
    position: absolute;
    inset: 0;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 16px;
    background: var(--gray);
    font-size: 15px;
  }
</style>
