<script lang="ts">
  import Failed from "./Failed.svelte";
  import { Developer } from "../engine/developer.ts";
  import type { Finished, Photo } from "../engine/developer.ts";
  import type { Film } from "../engine/film.ts";
  import { lookOf } from "../engine/look.ts";
  import { DEFAULTS, sameSettings } from "../recipe/settings.ts";
  import type { Settings } from "../recipe/settings.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { photos } from "../store/photos.svelte.ts";
  import type { PhotoEntry } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import type { Pixels } from "../photo/pixels.ts";
  import { untrack } from "svelte";
  import Icon from "./Icon.svelte";
  import { Stage } from "./stage.ts";
  import type { Cell, Layout } from "./stage.ts";
  import { CAPTION, CAPTION_TWO, arrange } from "./tiles.ts";
  import { ui } from "./ui.svelte.ts";
  import type { Choices } from "./ui.svelte.ts";

  interface Props {
    film: Film;
    onfatal: () => void;
    /** 拡大率が変わったとき */
    onview: (view: { percent: number; zoomed: boolean }) => void;
  }
  let { film, onfatal, onview }: Props = $props();
  const t = $derived(i18n.t);

  let canvas: HTMLCanvasElement;
  let host: HTMLDivElement;
  let stage: Stage | null = $state.raw(null);
  let developer: Developer | null = null;
  let photo: Photo | null = $state.raw(null);
  let photoOf = $state("");
  let phase: "loading" | "ready" | "failed" = $state("loading");
  let attempt = $state(0);
  let layout = $state.raw<Layout | null>(null);
  /** 本来の大きさの写真で位置を決めおえたか */
  let isSettled = $state(false);
  let room = $state.raw({ width: 0, height: 0 });
  let zoomed = $state(false);
  /** 縮めて読みこんだ写真では 1 より小さい。元の写真の 1 画素が、手元の何画素か */
  let detail = $state(1);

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
        isSettled = phase === "ready";
        zoomed = !engine.isFit;
      };
      stage = engine;
      photo = null;
      photoOf = "";
      return true;
    };
    if (!build()) {
      return;
    }
    const measure = () => {
      room = { width: host.clientWidth, height: host.clientHeight };
      engine.resize(room.width, room.height, Math.min(devicePixelRatio, 2));
    };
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
      // ブラウザが同時に持てる数には限りがあるので、使い終えたらすぐに返す
      canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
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
    isSettled = false;
    const swap = (pixels: Pixels, keepView: boolean, original: ImageBitmap | null = null) => {
      if (!developer) {
        return;
      }
      const next = developer.add(pixels, original);
      const old = photo;
      photo = next;
      photoOf = entry.id;
      detail = pixels.width / (pixels.sourceWidth ?? pixels.width);
      engine.setPhoto(next, keepView, detail);
      if (old) {
        developer.remove(old);
      }
    };
    void (async () => {
      try {
        const small = await photos.small(entry);
        if (gone || !developer) {
          return;
        }
        swap(small, false);
        const full = await photos.full(entry);
        if (gone || !developer) {
          return;
        }
        swap(full.pixels, true, full.original);
        phase = "ready";
      } catch {
        if (!gone) {
          phase = "failed";
        }
      }
    })();
    return () => (gone = true);
  });

  const cell = (settings: Settings | Finished, entry: PhotoEntry): Cell =>
    typeof settings === "string" ? settings : lookOf(settings, entry.kelvin);

  $effect(() => {
    const entry = photos.current;
    const own = entry.kind === "sample" ? DEFAULTS : "original";
    stage?.setWhole(cell(ui.peek ? own : recipes.settings, entry));
  });

  $effect(() => {
    const { developed } = camera;
    if (photo && developer && developed?.photo === photoOf) {
      developer.setByCamera(photo, developed.image);
      stage?.wake();
    }
  });

  // ── 1 つの設定の値を並べる

  /** 写真の一部を大きく見せるときの枠の横縦比 */
  const CLOSE_UP_RATIO = 1.4;
  /** 枠が狭いと、長いフィルムシミュレーション名は 1 行に収まらない */
  const NARROW = 190;
  /** 「モノクロ+Gフィルター」は、「フィルター」の前で折り返す */
  const breakable = (label: string) => label.split(/(?<=\+(?:Ye|R|G))(?=フ)/);
  const tiles = $derived.by(() => {
    const { choices } = ui;
    if (!choices || !photo || room.width === 0) {
      return null;
    }
    const ratio = choices.closeUp ? CLOSE_UP_RATIO : photo.width / photo.height;
    const fit = (caption: number) => ({
      caption,
      boxes: arrange(choices.steps.length, ratio, room, choices.columns, caption),
    });
    const oneLine = fit(CAPTION);
    const isNarrow = choices.key === "sim" && (oneLine.boxes[0]?.width ?? 0) < NARROW;
    return isNarrow ? fit(CAPTION_TWO) : oneLine;
  });
  const boxes = $derived(tiles?.boxes ?? null);
  /** 閉じたあと、選んだ枠から写真を広げるために覚えておく */
  let last: Choices | null = null;

  $effect(() => {
    const engine = stage;
    const { choices } = ui;
    if (!engine || !developer) {
      return;
    }
    if (choices && boxes && photo) {
      const entry = photos.current;
      const cells = choices.steps.map(({ settings }) => cell(settings, entry));
      const wanted = choices.key === "grain" ? "plain" : "detail";
      const at = choices.closeUp ? developer.closeUp(photo, lookOf(DEFAULTS, entry.kelvin), wanted) : null;
      engine.tiles({ cells, boxes, at }, choices.current);
      last = choices;
    } else if (!choices && last) {
      const { steps, current } = last;
      const chosen = steps.findIndex(({ settings }) => sameSettings(settings, recipes.settings));
      engine.endTiles(chosen === -1 ? current : chosen);
      last = null;
    }
  });

  /** 開いたとき、キーボードの操作を今の値へ移す */
  const focusCurrent = (list: HTMLElement) => {
    if (ui.byKeyboard) {
      (list.querySelector<HTMLElement>("[aria-current=true]") ?? list.querySelector<HTMLElement>("button"))?.focus();
    }
  };
  function keyTiles(event: KeyboardEvent & { currentTarget: HTMLElement }): void {
    const list = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const top = boxes?.[0]?.y;
    const across = boxes?.filter(({ y }) => y === top).length ?? 1;
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -across, ArrowDown: across };
    const move = moves[event.key];
    if (move === undefined) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    (at === -1 ? list[0] : list[at + move])?.focus();
  }

  // ── 2 つに分けて比べる

  let dividerAt = $state(50);
  /** 2 つに分けている Stage。描画が作り直されると、別のものになる */
  let paired: Stage | null = null;
  $effect(() => {
    const engine = stage;
    const { pair } = ui;
    if (!engine) {
      return;
    }
    if (pair) {
      const right = pair.right ? cell(pair.right, photos.current) : null;
      const kept = paired === engine ? engine.divider : untrack(() => dividerAt) / 100;
      engine.pair(cell(pair.left, photos.current), right, paired ? kept : 0.5);
      dividerAt = Math.round(engine.divider * 100);
      paired = engine;
    } else if (paired) {
      engine.endPair();
      paired = null;
    }
  });

  export const zoom = {
    in: () => stage?.step(1.5),
    out: () => stage?.step(1 / 1.5),
    fit: () => stage?.fit(),
    actual: () => stage?.actual(),
    toggle: () => (zoomed ? stage?.fit() : stage?.actual()),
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
      dragging = zoomed;
      if (zoomed) {
        engine.panBy(dx, dy);
      }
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
    if (zoomed) {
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
    // 狭い画面では写真がほとんどを占めるので、ページを送れるようにする。拡大は Ctrl を押しながら
    const page = document.documentElement;
    if (!event.ctrlKey && !ui.onlyPhoto && page.scrollHeight > page.clientHeight) {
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
  const percent = $derived(Math.round((layout?.scale ?? 1) * 100));
  // 小さい写真を引きのばしている間の拡大率は、元の写真に対する値ではないので伝えない
  $effect(() => {
    if (isSettled && percent > 0) {
      onview({ percent, zoomed });
    }
  });
  const name = $derived(photos.nameOf(photos.current));
</script>

<div class="stage" bind:this={host}>
  <!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role -->
  <canvas
    class={{ zoomed, dragging }}
    bind:this={canvas}
    role="img"
    aria-label={t.photo.alt(name, ui.recipeName)}
    aria-busy={phase === "loading"}
    onpointerdown={down}
    onpointermove={move}
    onpointerup={up}
    onpointercancel={() => (press = null)}
    onwheel={wheel}
  ></canvas>

  {#if ui.choices && boxes}
    {const { steps, current, title } = $derived(ui.choices)}
    <!-- svelte-ignore a11y_interactive_supports_focus -->
    <div class="tiles" role="toolbar" aria-label={title} onkeydown={keyTiles} {@attach focusCurrent}>
      {#each boxes as box, i (i)}
        {const step = $derived(steps[i])}
        {#if step}
          <button
            aria-current={i === current}
            style:left="{box.x}px"
            style:top="{box.y}px"
            style:width="{box.width}px"
            style:height="{box.height + (tiles?.caption ?? CAPTION)}px"
            onclick={() => ui.pick(step)}
          >
            <span class="photo frame" style:height="{box.height}px"></span>
            <span class={["caption", { two: tiles?.caption === CAPTION_TWO }]} title={step.label}>
              {#if i === current && tiles?.caption === CAPTION}<Icon name="check" />{/if}{#each
                breakable(step.label) as part, at (at)
              }
                {#if at > 0}<wbr />{/if}{part}
              {/each}
            </span>
          </button>
        {/if}
      {/each}
    </div>
  {/if}

  {#if ui.pair && layout}
    {const { frame, line } = $derived(layout)}
    <p
      class="side"
      style:left="{frame.x + 10}px"
      style:top="{frame.y + 10}px"
      style:max-width="{line - frame.x - 24}px"
    >
      {ui.pair.leftLabel}
    </p>
    <p
      class="side"
      style:right="{Math.max(room.width - frame.x - frame.width + 10, ui.onlyPhoto && frame.y < 48 ? 58 : 0)}px"
      style:top="{frame.y + 10}px"
      style:max-width="{frame.x + frame.width - line - 24}px"
    >
      {ui.pair.rightLabel}
    </p>
    <div
      class="divider"
      style:left="{line}px"
      style:top="{frame.y}px"
      style:height="{frame.height}px"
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

  {#if ui.peek && !ui.pair && !ui.choices && layout}
    <p class="side" style:left="{layout.frame.x + 10}px" style:top="{layout.frame.y + 10}px">{ui.originalLabel}</p>
  {/if}

  {#if phase === "ready" && detail < 1 && layout && layout.scale > detail * 1.01 && !ui.choices}
    <p class="side reduced">{t.photo.reduced}</p>
  {/if}

  {#if phase === "loading" && !ui.choices && layout}
    {const { frame } = $derived(layout)}
    <p
      class="side waiting"
      role="status"
      style:left="{frame.x + 10}px"
      style:bottom="{room.height - frame.y - frame.height + 10}px"
    >
      {photos.current.kind === "raf" ? t.photo.loadingRaf : t.photo.loading}
    </p>
  {/if}

  {#if phase === "failed"}
    <div class="failed" role="alert">
      {#if photos.current.kind === "sample"}
        <Failed failure={t.failures.sampleFailed} />
        <button class="plain" onclick={() => attempt++}>{t.photo.retry}</button>
      {:else}
        <Failed failure={t.failures.photoMissing} />
        <button class="plain" onclick={() => photos.remove(photos.current)}>{t.photo.remove}</button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .stage {
    position: relative;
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
    cursor: grab;
  }
  canvas.dragging {
    cursor: grabbing;
  }
  .tiles button {
    position: absolute;
    display: flex;
    flex-direction: column;
  }
  .photo {
    display: block;
    flex: none;
  }
  .tiles button:hover .photo {
    outline: 2px solid var(--track);
    outline-offset: 2px;
  }
  .tiles [aria-current="true"] .photo {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .tiles button:focus-visible {
    outline: none;
  }
  .caption {
    display: block;
    padding-top: 5px;
    overflow: hidden;
    color: var(--quiet);
    font-size: 12px;
    line-height: 20px;
    text-overflow: ellipsis;
    white-space: nowrap;
    animation: appear 0.3s 0.12s both;
  }
  .two {
    line-height: 17px;
    white-space: normal;
    word-break: keep-all;
  }
  .caption :global(svg) {
    display: inline-block;
    width: 14px;
    height: 14px;
    margin-right: 3px;
    vertical-align: -2px;
  }
  [aria-current="true"] .caption {
    color: var(--ink);
    font-weight: 600;
  }
  @keyframes appear {
    from {
      opacity: 0;
    }
  }
  .side {
    position: absolute;
    padding: 3px 9px;
    overflow: hidden;
    color: #fff;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
    pointer-events: none;
    background: rgb(0 0 0 / 66%);
    border-radius: 5px;
  }
  /* すぐに出る写真では、文をちらつかせない */
  .waiting {
    animation: appear 0.01s 0.4s both;
  }
  @keyframes appear {
    from {
      visibility: hidden;
    }
  }
  .reduced {
    bottom: 10px;
    left: 10px;
  }
  .divider {
    position: absolute;
    width: 28px;
    margin-left: -14px;
    cursor: ew-resize;
    touch-action: none;
  }
  .divider::before {
    content: "";
    position: absolute;
    inset: 0 13px;
    background: #fff;
    box-shadow: 0 0 3px rgb(0 0 0 / 60%);
  }
  .divider::after {
    content: "";
    position: absolute;
    top: 50%;
    left: 4px;
    width: 20px;
    height: 36px;
    margin-top: -18px;
    background:
      linear-gradient(var(--ink), var(--ink)) 7px 50% / 1.5px 12px no-repeat,
      linear-gradient(var(--ink), var(--ink)) 11.5px 50% / 1.5px 12px no-repeat,
      #fff;
    border-radius: 6px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 40%);
  }
  .divider:focus-visible {
    outline: none;
  }
  .divider:focus-visible::after {
    outline: 2px solid var(--ink);
    outline-offset: 2px;
  }
  .failed {
    position: absolute;
    inset: 0;
    display: grid;
    gap: 12px;
    place-content: center;
    justify-items: center;
    background: var(--back);
  }
</style>
