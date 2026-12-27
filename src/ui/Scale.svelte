<script lang="ts">
  import { tick } from "svelte";
  import { camera } from "../store/camera.svelte.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import type { Layout } from "./stage.ts";
  import { gridSteps, isGrid } from "../recipe/strip.ts";
  import type { GridKey } from "../recipe/strip.ts";
  import { ui } from "./ui.svelte.ts";

  interface Props {
    layout?: Layout | null;
    hovered?: number;
    zoomed?: boolean;
    loading?: boolean;
    onhover: (index: number) => void;
    onchoose: (index: number) => void;
    zoom?: Record<"in" | "out" | "fit" | "actual", () => void>;
  }
  let { layout = null, hovered = -1, zoomed = false, loading = false, onhover, onchoose, zoom }: Props = $props();
  const t = $derived(i18n.t);
  const { strip } = $derived(ui);
  const photo = $derived(photos.current);

  /** 入りきらないときに使う、11px の字幅の割合 */
  const SMALL = 0.89;
  /** 縦の目盛りの名前に要る幅 */
  const ROW_LABEL = 56;

  let labels: HTMLElement | undefined = $state();
  let rows: HTMLElement | undefined = $state();
  let room = $state(0);

  /** 帯の境目に合わせて、名前の位置を動かす。毎コマ呼ばれるので、画面の状態を通さない */
  export function place(next: Layout): void {
    if (labels && strip && !strip.hidden) {
      const items = labels.children;
      for (let i = 0; i < items.length; i++) {
        const [left = 0, right = 0] = next.columns.slice(i, i + 2);
        const item = items[i] as HTMLElement;
        item.style.transform = `translateX(${left}px)`;
        item.style.width = `${right - left}px`;
      }
    }
    if (rows) {
      for (let i = 0; i < rows.children.length; i++) {
        const [top = 0, bottom = 0] = next.rows.slice(i, i + 2);
        (rows.children[i] as HTMLElement).style.transform =
          `translateY(${(top + bottom) / 2 - next.frame.y - next.frame.height}px)`;
      }
      // 写真の右に入らないときは、写真の右端に重ねる
      const edge = next.frame.x + next.frame.width;
      const over = edge + ROW_LABEL > room;
      rows.classList.toggle("over", over);
      rows.style.left = `${over ? edge : edge + 6}px`;
    }
  }

  // 帯を並べたら、キーボードの操作も帯へ移す
  $effect(() => {
    const id = strip?.id;
    if (!id) {
      return;
    }
    void tick().then(() => {
      if (layout) {
        place(layout);
      }
      cursor = Math.max(0, strip?.current ?? 0);
      // はじめて開いたときは、まだ何も選んでいないので枠を出さない
      if (!ui.welcome) {
        focusAt(cursor);
      }
    });
  });

  let cursor = $state(0);
  function focusAt(index: number): void {
    if (!strip) {
      return;
    }
    cursor = Math.min(strip.steps.length - 1, Math.max(0, index));
    // 格子では、列の名前が代表して受けもつ
    const items = labels?.querySelectorAll<HTMLElement>("[role=radio]");
    items?.[strip.rows > 1 ? cursor % strip.columns : cursor]?.focus({ preventScroll: true });
  }

  function key(event: KeyboardEvent): void {
    if (!strip || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const { columns, steps } = strip;
    const moves: Record<string, number> = {
      ArrowLeft: cursor % columns > 0 ? -1 : 0,
      ArrowRight: cursor % columns < columns - 1 ? 1 : 0,
      ArrowUp: strip.rows > 1 && cursor >= columns ? -columns : 0,
      ArrowDown: strip.rows > 1 && cursor + columns < steps.length ? columns : 0,
      Home: -(cursor % columns),
      End: columns - 1 - (cursor % columns),
    };
    const move = moves[event.key];
    if (move !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      focusAt(cursor + move);
      onhover(cursor);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      onchoose(cursor);
    }
  }

  // 操作の列を写真の左右にそろえる。縦長の写真では狭すぎるので、列の幅いっぱいに使う
  const wideEnough = $derived(layout !== null && layout.frame.width >= 560);
  const inset = $derived(layout && wideEnough ? layout.frame.x : 0);
  const evenly = $derived(layout === null || (strip?.hidden ?? false));
  // 名前がどれも帯に入るかを測り、入らないときは、今の帯と指した帯の名前だけを出す
  let probe: HTMLElement | undefined = $state();
  let natural = $state(0);
  $effect(() => {
    void columnLabels;
    natural = probe ? Math.max(0, ...[...probe.children].map((item) => (item as HTMLElement).offsetWidth)) : 0;
  });
  const band = $derived((evenly ? room - 2 * inset : (layout?.frame.width ?? 0)) / Math.max(1, strip?.columns ?? 1));
  const small = $derived(natural + 5 > band);
  const sparse = $derived(natural * SMALL + 3 > band);
  const active = $derived(strip ? (hovered >= 0 ? hovered : strip.current) : -1);
  const columnLabels = $derived.by(() => {
    if (!strip) {
      return [];
    }
    if (strip.rows === 1) {
      return strip.steps.map((step) => ({ short: step.short, label: step.label }));
    }
    return strip.steps.slice(0, strip.columns).map((step, i) => ({
      short: step.short.split("  ")[0] ?? "",
      label: strip.steps[Math.floor(cursor / strip.columns) * strip.columns + i]?.label ?? "",
    }));
  });
  const rowLabels = $derived(
    strip && strip.rows > 1
      ? Array.from({ length: strip.rows }, (_, i) => strip.steps[i * strip.columns]?.label.split("  ")[1] ?? "")
      : [],
  );
  const isAt = (column: number, index: number) => strip !== null && index >= 0 && index % strip.columns === column;
  const kind = $derived(photo.kind === "picture" ? t.photo.fromJpeg : t.photo.approximate);
</script>

{#snippet about(spare = false)}
  <button class={["about", { spare }]} onclick={() => (ui.dialog = "about")} aria-label="{kind} — {t.photo.about}">
    {kind}
  </button>
{/snippet}

<div class="scale" bind:clientWidth={room}>
  <div class="first">
    {#if strip && strip.steps.length > 0}
      <!-- svelte-ignore a11y_interactive_supports_focus -->
      <div
        style:padding={evenly ? `0 ${inset}px` : undefined}
        class={["labels", { evenly, small: small && !sparse, sparse }]}
        bind:this={labels}
        role="radiogroup"
        aria-label={t.strip.label(strip.title)}
        onkeydown={key}
        onfocusout={() => onhover(-1)}
      >
        {#each columnLabels as item, i (i)}
          <button
            class={{
              on: isAt(i, strip.current),
              hover: hovered >= 0 && isAt(i, hovered),
              late: i >= columnLabels.length / 2,
            }}
            role="radio"
            aria-checked={isAt(i, strip.current)}
            aria-label={item.label}
            tabindex={isAt(i, cursor) ? 0 : -1}
            onpointerenter={() => strip.rows === 1 && onhover(i)}
            onpointerleave={() => onhover(-1)}
            onclick={() =>
              onchoose(strip.rows > 1 ? Math.floor(Math.max(0, cursor) / strip.columns) * strip.columns + i : i)
            }
          >
            <span>
              {sparse ? item.label : item.short}
            </span>
          </button>
        {/each}
      </div>
      <div class="labels probe" bind:this={probe} aria-hidden="true">
        {#each columnLabels as item, i (i)}<b class={{ broken: item.short.includes("\n") }}>{item.short}</b>{/each}
      </div>
      {#if rowLabels.length > 0 && layout}
        <div class="rows" bind:this={rows} aria-hidden="true">
          {#each rowLabels as label, i (i)}
            <span class={{ on: Math.floor(active / strip.columns) === i }}>{label}</span>
          {/each}
        </div>
      {/if}
    {:else if ui.pair && layout}
      {const { frame, columns } = $derived(layout)}
      {const middle = $derived(columns[1] ?? 0)}
      <div class="sides">
        <span style:left="{frame.x}px" style:width="{Math.max(0, middle - frame.x - 10)}px">{ui.pair.leftLabel}</span>
        <span
          class="right"
          style:left="{Math.min(middle + 10, room - 120)}px"
          style:max-width="{Math.max(120, frame.x + frame.width - middle - 10)}px"
        >
          {ui.pair.rightLabel}
        </span>
      </div>
    {:else}
      <div class="caption" style:padding="9px {inset}px 0 {layout?.frame.x ?? 0}px">
        <strong>{photos.nameOf(photo)}</strong>
        {#if photo.kind === "sample"}<span>{t.photo.credit}</span>{/if}
        {#if loading}
          <span class="loading" role="status">{photo.kind === "raf" ? t.photo.loadingRaf : t.photo.loading}</span>
        {/if}
        {#if layout}{@render about()}{/if}
      </div>
    {/if}
  </div>

  <div class="second" style:padding="0 {inset}px">
    {#if ui.welcome && strip}
      <p class="welcome">{t.hint}</p>
    {:else if strip}
      <p class={["title", { spare: layout !== null && (strip.key === "sim" || isGrid(strip.key)) }]}>{strip.title}</p>
      <p class="pointed">{strip.steps[active]?.label ?? ""}</p>
      {#if isGrid(strip.key)}
        {#if !layout}<p class="note">{t.strip.axes[strip.key]}</p>{/if}
        {const { key } = $derived(strip)}
        <div class="segments" role="group" aria-label={t.strip.step}>
          {#each gridSteps(key as GridKey) as step, i (step)}
            <button aria-pressed={ui.gridStep[key as GridKey] === i} onclick={() => (ui.gridStep[key as GridKey] = i)}>
              ±{step}
            </button>
          {/each}
        </div>
      {/if}
      {#if ui.splits && layout}
        <button class="switch" role="switch" aria-checked={ui.repeat} onclick={() => ui.toggleRepeat()}>
          {t.strip.repeat}
        </button>
      {/if}
      {#if ui.repeat && layout}<p class="note spare">{t.strip.dragHint}</p>{/if}
      {#if strip.hidden}<p class="note whole">{t.strip.notPreviewed}</p>{/if}
      <button class="line" onclick={() => ui.cancelStrip()}>{t.strip.cancel}</button>
      {#if !strip.hidden && !ui.repeat}{@render about(true)}{/if}
    {:else if !layout}
      <button class="line" data-key="recipes" onclick={() => ui.openStrip("recipes")}>{t.strip.recipes}</button>
    {:else}
      {#if camera.slot === null || ui.panel === "recipe"}
        <button class="switch" role="switch" aria-checked={ui.compare} onclick={() => (ui.compare = !ui.compare)}>
          {t.photo.compare}
        </button>
      {/if}
      <button class={["line", { spare: ui.pair !== null }]} data-key="recipes" onclick={() => ui.openStrip("recipes")}>
        {t.strip.recipes}
      </button>
      {#if ui.pair}{@render about()}{/if}
    {/if}
    {#if zoom && layout && !ui.welcome && (!strip || ui.repeat || zoomed)}
      <div class={["zoom", { zoomed }]} role="group" aria-label={t.photo.zoom}>
        <button class="step" aria-label={t.photo.zoomOut} disabled={!zoomed} onclick={zoom.out}>−</button>
        <output>{Math.round(layout.scale * 100)}%</output>
        <button class="step" aria-label={t.photo.zoomIn} onclick={zoom.in}>+</button>
        <button class={["line fit", { spare: strip !== null }]} disabled={!zoomed} onclick={zoom.fit}>
          {t.photo.fit}
        </button>
        {#if !strip}
          <button class="line only" onclick={() => (ui.onlyPhoto = true)}>{t.photo.onlyPhoto}</button>
        {/if}
      </div>
    {/if}
  </div>
</div>

<style>
  .scale {
    grid-area: scale;
    position: relative;
    min-width: 0;
  }
  .first {
    position: relative;
    height: 44px;
  }
  .second {
    display: flex;
    align-items: center;
    gap: 16px;
    height: 32px;
    white-space: nowrap;
    container-type: inline-size;
  }
  .second > * {
    flex: none;
  }
  .labels button {
    position: absolute;
    top: 0;
    left: 0;
    height: 44px;
    padding: 7px 4px 0 6px;
    overflow: hidden;
    font-size: 12px;
    font-stretch: 74%;
    letter-spacing: -0.03em;
    word-break: keep-all;
    line-height: 1.25;
    text-align: left;
    vertical-align: top;
    white-space: pre-line;
    border-left: 1px solid #000;
  }
  .labels span {
    position: absolute;
    top: 8px;
    left: 5px;
    right: 0;
  }
  .labels .on,
  .labels .hover {
    color: #fff;
  }
  /* いまの値は、写真の縁に付く白い帯で示す */
  .labels .on::before {
    content: "";
    position: absolute;
    top: 0;
    left: -1px;
    right: 0;
    height: 4px;
    background: #fff;
  }
  .labels button:focus-visible {
    outline-offset: -4px;
    box-shadow: none;
  }
  .probe {
    visibility: hidden;
    position: absolute;
    overflow: hidden;
    height: 0;
  }
  .probe b {
    font-size: 12px;
    font-stretch: 74%;
    line-height: 1.25;
    letter-spacing: -0.03em;
    display: block;
    width: min-content;
    font-weight: 400;
    word-break: keep-all;
  }
  .probe .broken {
    white-space: pre;
  }
  .small button {
    font-size: 11px;
    font-stretch: 70%;
    letter-spacing: -0.045em;
  }
  .small span {
    left: 3px;
  }
  .sparse span {
    display: none;
  }
  .sparse button {
    overflow: visible;
    border-left: 0;
  }
  /* 名前が帯をまたぐので、目盛りは短くして文字に重ねない */
  .sparse button::after {
    content: "";
    position: absolute;
    top: 0;
    left: 0;
    width: 1px;
    height: 9px;
    background: #000;
  }
  .sparse span {
    top: 13px;
  }
  .sparse .hover span,
  .sparse:not(:has(.hover)) .on span,
  .sparse:not(:has(.hover)) button:focus-visible span {
    display: block;
    right: auto;
    white-space: nowrap;
  }
  /* 帯より名前のほうが広いので、枠は名前を囲む */
  .sparse button:focus-visible {
    outline: none;
  }
  .sparse button:focus-visible span {
    outline: 2px solid #fff;
    outline-offset: 2px;
  }
  /* 右端の帯では、名前を左へ伸ばす */
  .sparse .late span {
    right: 0;
    left: auto !important;
  }
  .labels.evenly {
    display: flex;
    height: 100%;
  }
  .labels.evenly button {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
  }
  .rows {
    position: absolute;
    top: -4px;
    left: 0;
    font-size: 12px;
    font-stretch: 88%;
  }
  .rows span {
    position: absolute;
    white-space: nowrap;
    margin-top: -8px;
  }
  .rows:global(.over) span {
    right: 0;
    padding: 0 5px;
    background: var(--gray);
  }
  .rows .on {
    color: #fff;
  }
  .caption {
    display: flex;
    align-items: baseline;
    gap: 14px;
    white-space: nowrap;
  }
  .caption > * {
    flex: none;
  }
  .caption strong {
    font-size: 14px;
  }
  .caption .about {
    margin-left: auto;
  }
  .caption span:not(.loading) {
    flex: 0 1 auto;
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
  }
  .sides span {
    position: absolute;
    top: 9px;
    overflow: hidden;
    font-size: 14px;
    font-weight: 700;
    text-align: right;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sides .right {
    color: #fff;
    text-align: left;
  }
  .title {
    font-weight: 700;
    white-space: nowrap;
  }
  .second .pointed {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    color: #fff;
    text-overflow: ellipsis;
    white-space: pre;
  }
  .second .welcome {
    flex: 0 1 auto;
    color: #fff;
    font-size: 14px;
    line-height: 1.25;
    white-space: normal;
  }
  .second .note {
    flex: 0 100 auto;
    overflow: hidden;
    font-size: 12px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .second .whole {
    line-height: 1.25;
    white-space: normal;
  }
  .about {
    font-size: 12px;
    text-decoration: underline dotted 1px;
    text-underline-offset: 4px;
  }
  .about:hover {
    color: #fff;
  }
  .loading {
    color: #fff;
    font-size: 12px;
  }
  .zoom {
    display: flex;
    align-items: center;
    gap: 4px;
    margin-left: auto;
  }
  .zoom output {
    min-width: 44px;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .zoom .line {
    margin-left: 8px;
  }
  /* 狭いときは、今の状態で使わないボタンをしまう */
  @container (max-width: 700px) {
    .zoom:not(.zoomed) .fit,
    .zoom.zoomed .only,
    .spare {
      display: none;
    }
  }
</style>
