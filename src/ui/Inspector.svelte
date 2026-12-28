<script lang="ts">
  import { tick } from "svelte";
  import { CHOICES, FILTERS, RANGES, isInactive, joinSim, splitSim } from "../recipe/settings.ts";
  import type { Settings } from "../recipe/settings.ts";
  import { isGrid, valueText } from "../recipe/values.ts";
  import type { RowKey } from "../recipe/values.ts";
  import { NOT_PREVIEWED } from "../engine/look.ts";
  import { NAME_MAX, TAGS_MAX, TAG_MAX } from "../recipe/recipe.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Histogram from "./Histogram.svelte";
  import Icon from "./Icon.svelte";
  import { KEY_NAMES, isSave } from "./keys.ts";
  import { copyLink, currentRecipe, exportRecipes } from "./library.ts";
  import Pad from "./Pad.svelte";
  import Thumb from "./Thumb.svelte";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const { settings, source } = $derived(recipes);
  const mono = $derived(splitSim(settings.sim));

  type SliderKey = "kelvin" | "highlight" | "shadow" | "color" | "clarity" | "sharpness" | "noise";
  /** 選択肢が 4 つ以上あるもの */
  type SelectKey = "wb" | "priority" | "dr" | "grain";
  const isSelect = (key: RowKey): key is SelectKey => ["wb", "priority", "dr", "grain"].includes(key);
  type SegmentKey = "chrome" | "chromeBlue" | "skin";

  /** カメラのメニューと同じように、色、明るさ、質感の順に分ける */
  const groups: ReadonlyArray<ReadonlyArray<RowKey>> = $derived([
    [
      ...(mono ? (["filter", "tint"] as const) : []),
      "wb",
      ...(settings.wb === "kelvin" ? (["kelvin"] as const) : []),
      "shift",
      "color",
      "chrome",
      "chromeBlue",
    ],
    ["priority", "dr", "highlight", "shadow"],
    ["clarity", "sharpness", "grain"],
    ["noise", "skin"],
  ]);
  const isSlider = (key: RowKey): key is SliderKey => key === "kelvin" || (key in RANGES && !isGrid(key));
  const locked = (key: RowKey) => key !== "filter" && !isGrid(key) && isInactive(settings, key);
  const isHidden = (key: RowKey) => NOT_PREVIEWED.has(key as keyof Settings);

  const apply = (change: Partial<Settings>, merge?: string) => recipes.set({ ...settings, ...change }, merge);
  /** 値を変えても、プレビューには同じ色で出るもの */
  function sameAs(key: RowKey): string {
    if (locked(key)) {
      return "";
    }
    if (key === "wb" && settings.wb.startsWith("custom")) {
      return t.values.sameAs(t.wbs[settings.wb], t.wbs.auto);
    }
    if (key === "dr" && settings.dr === "auto") {
      return [t.values.sameAs(t.ranges.auto, t.ranges["100"]), t.values.drAuto].join(i18n.lang === "ja" ? "" : " ");
    }
    if (key === "priority" && settings.priority === "auto") {
      return t.values.sameAs(t.priorities.auto, t.priorities.weak);
    }
    return "";
  }
  const segments = (key: SegmentKey): ReadonlyArray<string> => CHOICES[key];

  /** 欄の中でも ⌘S / Ctrl+S で保存できるように、入力を終えてから画面全体のキー操作へ渡す */
  function finishAndSave(event: KeyboardEvent & { currentTarget: HTMLInputElement }): boolean {
    if (!isSave(event)) {
      return false;
    }
    const input = event.currentTarget;
    input.blur();
    // 保存したあとも、同じ欄で続けられる。タグの欄は、確定すると閉じる
    if (input !== tagInput) {
      input.focus();
    }
    return true;
  }
  /** 名前の欄に入力中で、まだ確定していない変更がある */
  let typing = $state(false);
  function finishName(event: Event): void {
    typing = false;
    const input = event.currentTarget as HTMLInputElement;
    recipes.rename(input.value);
    input.value = recipes.name;
  }

  /** 範囲の外の数は、いちばん近い値にする */
  function finishKelvin({ currentTarget: input }: Event & { currentTarget: HTMLInputElement }): void {
    const { min, max, step } = RANGES.kelvin;
    if (Number.isFinite(input.valueAsNumber)) {
      apply({ kelvin: Math.min(max, Math.max(min, Math.round(input.valueAsNumber / step) * step)) });
    }
    input.value = String(settings.kelvin);
  }

  let adding = $state(false);
  let tagInput: HTMLInputElement | undefined = $state();
  $effect(() => tagInput?.focus());
  let tagList: HTMLElement;
  /** 押したボタンが消えるので、続けて操作できるように、残ったボタンへフォーカスを移す */
  const focusTags = () =>
    void tick().then(() => {
      if (document.activeElement === document.body) {
        (tagList.querySelector<HTMLElement>(".add") ?? document.querySelector<HTMLElement>(".panel .more"))?.focus();
      }
    });
  function finishTag(value: string): void {
    adding = false;
    focusTags();
    const tags = value
      .split(/[,、\s]+/)
      .map((tag) => tag.replace(/^#/, ""))
      .filter(Boolean);
    if (tags.length > 0) {
      recipes.tag([...new Set([...recipes.tags, ...tags])].slice(0, TAGS_MAX));
    }
  }

  let isScrolled = $state(false);
  let menu: HTMLElement;
  const act = (run: () => void | Promise<void>) => () => {
    menu.hidePopover();
    void run();
  };
</script>

{#snippet compare(key: RowKey)}
  <button
    class="icon compare"
    data-key={key}
    aria-label={t.values.compare(t.settings[key])}
    title={t.values.compare(t.settings[key])}
    aria-pressed={ui.choosing === key}
    disabled={locked(key)}
    onclick={() => ui.choose(key)}
  >
    <Icon name="grid" />
  </button>
{/snippet}

<section class="panel" aria-label={t.recipe.values}>
  <header class={{ over: isScrolled }}>
    <div class="title">
      <input
        class="name"
        aria-label={t.recipe.name}
        title={t.recipe.name}
        value={recipes.name}
        maxlength={NAME_MAX}
        spellcheck="false"
        oninput={(event) => (typing = !["", recipes.name].includes(event.currentTarget.value.trim()))}
        onchange={finishName}
        onblur={() => (typing = false)}
        onkeydown={(event) => {
          if (finishAndSave(event)) return;
          event.stopPropagation();
          if (event.isComposing) return;
          if (event.key === "Escape") event.currentTarget.value = recipes.name;
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
      />
      <button
        class="icon"
        aria-pressed={source?.favorite ?? false}
        aria-label={source ? t.recipe.favorite : t.recipe.favoriteLater}
        title={source ? t.recipe.favorite : t.recipe.favoriteLater}
        disabled={!source}
        onclick={() => source && recipes.favorite(source)}
      >
        <Icon name={source?.favorite ? "starred" : "star"} />
      </button>
      <button class="icon more" popovertarget="recipe-menu" aria-label={t.recipe.menu} title={t.recipe.menu}>
        <Icon name="more" />
      </button>
      <div id="recipe-menu" class="actions" popover bind:this={menu}>
        <button onclick={act(() => recipes.duplicate())}>{t.recipe.duplicate}</button>
        <button onclick={act(copyLink)}>{t.recipe.share}</button>
        <button onclick={act(() => exportRecipes([currentRecipe()]))}>{t.recipe.export}</button>
        <button disabled={!source || !recipes.changed} onclick={act(() => recipes.revert())}>{t.recipe.revert}</button>
        {#if source?.builtIn}
          <p class="quiet">{t.recipe.builtInStays}</p>
        {:else}
          <button onclick={act(() => (source ? recipes.remove(source) : recipes.discard()))}>{t.recipe.delete}</button>
        {/if}
      </div>
    </div>
    <ul class="tags" aria-label={t.recipe.tags} bind:this={tagList}>
      {#each recipes.tags as tag (tag)}
        <li>
          <span class="tag">
            {tag}<button
              aria-label={t.recipe.removeTag(tag)}
              title={t.recipe.removeTag(tag)}
              onclick={() => {
                recipes.untag(tag);
                focusTags();
              }}
            >
              <Icon name="close" />
            </button>
          </span>
        </li>
      {/each}
      <li>
        {#if adding}
          <input
            bind:this={tagInput}
            aria-label={t.recipe.addTag}
            placeholder={t.recipe.tagName}
            maxlength={TAG_MAX}
            onblur={(event) => finishTag(event.currentTarget.value)}
            onkeydown={(event) => {
              if (finishAndSave(event)) return;
              event.stopPropagation();
              if (event.isComposing) return;
              if (event.key === "Escape") event.currentTarget.value = "";
              if (event.key === "Enter" || event.key === "Escape") {
                // 移した先のボタンを、同じ Enter で押さない
                event.preventDefault();
                event.currentTarget.blur();
              }
            }}
          />
        {:else if recipes.tags.length < TAGS_MAX}
          <button class="add" onclick={() => (adding = true)}><Icon name="plus" />{t.recipe.addTag}</button>
        {:else}
          <span class="quiet full">{t.recipe.tagsFull(TAGS_MAX)}</span>
        {/if}
      </li>
    </ul>
    {#if !source}<p class="quiet later">{t.recipe.favoriteLater}</p>{/if}
  </header>

  <div class="scroll" onscroll={(event) => (isScrolled = event.currentTarget.scrollTop > 0)}>
    <div class="histogram"><Histogram /></div>
    <button
      class="film"
      data-key="sim"
      aria-expanded={ui.choosing === "sim"}
      title={t.values.compare(t.settings.sim)}
      onclick={() => ui.choose("sim")}
    >
      <span class="small"><Thumb entry={photos.current} {settings} /></span>
      <span class="what">
        <span class="quiet">{t.settings.sim}</span>
        <span class="value">{valueText("sim", settings, t)}</span>
      </span>
      <Icon name="right" />
    </button>

    {#each groups as keys, i (i)}
      <div class="group">
        {#if keys.every(isHidden)}<h2>{t.values.notPreviewed}</h2>{/if}
        {#each keys as key (key)}
          {const off = $derived(locked(key))}
          {const label = $derived(t.settings[key])}
          <div class={["row", { off, tall: isGrid(key) }]}>
            <span class="label" id="label-{key}">
              {label}
              {#if isGrid(key)}<span class="value">{valueText(key, settings, t)}</span>{/if}
            </span>
            {#if key === "shift"}
              <Pad x="shiftR" y="shiftB" names={["R", "B"]} />
            {:else if key === "tint"}
              <Pad x="monoWarm" y="monoMagenta" names={["WC", "MG"]} />
            {:else if isSelect(key)}
              <select
                aria-labelledby="label-{key}"
                disabled={off}
                value={settings[key]}
                onchange={(event) => apply({ [key]: event.currentTarget.value })}
              >
                {#each CHOICES[key] as choice (choice)}
                  <option value={choice}>{valueText(key, { ...settings, [key]: choice }, t)}</option>
                {/each}
              </select>
            {:else if key === "filter"}
              <div class="segments" role="radiogroup" aria-labelledby="label-filter">
                {#each FILTERS as filter (filter)}
                  <label>
                    <input
                      type="radio"
                      name="filter"
                      checked={mono?.filter === filter}
                      onchange={() => mono && apply({ sim: joinSim(mono.base, filter) })}
                    />{t.filters[filter]}
                  </label>
                {/each}
              </div>
            {:else if isSlider(key)}
              {const { min, max, step } = $derived(RANGES[key])}
              <input
                type="range"
                aria-labelledby="label-{key}"
                aria-valuetext={valueText(key, settings, t)}
                style:--zero={min < 0 ? `${(-min / (max - min)) * 100}%` : null}
                {min}
                {max}
                {step}
                disabled={off}
                value={settings[key]}
                oninput={(event) => apply({ [key]: event.currentTarget.valueAsNumber }, key)}
              />
              {#if key === "kelvin"}
                <span class="number">
                  <input
                    type="number"
                    aria-labelledby="label-kelvin"
                    {min}
                    {max}
                    {step}
                    value={settings.kelvin}
                    onchange={finishKelvin}
                    onkeydown={(event) => {
                      if (finishAndSave(event)) return;
                      event.stopPropagation();
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                  />K
                </span>
              {:else}
                <output>{off ? "—" : valueText(key, settings, t)}</output>
              {/if}
            {:else}
              {const name = $derived(key as SegmentKey)}
              <div class="segments" role="radiogroup" aria-labelledby="label-{key}">
                {#each segments(name) as choice (choice)}
                  <label>
                    <input
                      type="radio"
                      {name}
                      disabled={off}
                      checked={!off && settings[name] === choice}
                      onchange={() => apply({ [name]: choice })}
                    />{valueText(name, { ...settings, [name]: choice }, t)}
                  </label>
                {/each}
              </div>
            {/if}
            {#if isHidden(key)}<span class="gap"></span>{:else}{@render compare(key)}{/if}
          </div>
          {#if sameAs(key)}<p>{sameAs(key)}</p>{/if}
        {/each}
        {#if i === 0 && locked("color")}<p class="quiet">{t.recipe.colorOnly}</p>{/if}
        {#if i === 1 && locked("dr")}<p class="quiet">{t.recipe.locked}</p>{/if}
      </div>
    {/each}
  </div>

  <!-- 押したあとに使えなくなっても、キーボードの位置を失わないように、disabled にしない -->
  <footer>
    <button
      class="icon"
      aria-label={t.recipe.undo}
      title="{t.recipe.undo}  {KEY_NAMES.undo}"
      aria-disabled={!recipes.canUndo}
      onclick={() => recipes.undo()}
    >
      <Icon name="undo" />
    </button>
    <button
      class="icon"
      aria-label={t.recipe.redo}
      title="{t.recipe.redo}  {KEY_NAMES.redo}"
      aria-disabled={!recipes.canRedo}
      onclick={() => recipes.redo()}
    >
      <Icon name="redo" />
    </button>
    <button
      class="plain"
      title={KEY_NAMES.save}
      aria-disabled={!recipes.changed && !typing}
      onclick={() => recipes.changed && recipes.save()}
    >
      {t.recipe.save}
    </button>
    <button class="primary register" onclick={() => ui.openCamera()}>{t.camera.register}</button>
  </footer>
</section>

<style>
  .panel {
    display: grid;
    grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr);
    min-height: 0;
    background: var(--paper);
    border-left: 1px solid var(--line);
  }
  header {
    padding: 11px 12px 12px 18px;
    border-bottom: 1px solid transparent;
  }
  /* 設定の一覧が下に入りこんでいる間だけ、境目を見せる */
  .over {
    border-color: var(--line);
  }
  .title {
    display: flex;
    align-items: center;
  }
  .name {
    flex: 1;
    min-width: 0;
    height: 32px;
    padding: 0 8px;
    margin-left: -8px;
    font-size: 17px;
    font-weight: 600;
    text-overflow: ellipsis;
    background: none;
    border: 0;
    border-radius: var(--round);
  }
  .name:hover,
  .name:focus {
    background: var(--back);
  }
  .more {
    anchor-name: --recipe-menu;
  }
  #recipe-menu {
    position-anchor: --recipe-menu;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 5px;
    font-size: 12px;
  }
  .tag,
  .tags button,
  .tags input {
    display: flex;
    gap: 2px;
    align-items: center;
    height: 24px;
    padding: 0 5px 0 9px;
    background: var(--fill);
    border: 0;
    border-radius: 5px;
  }
  .tags input {
    width: 96px;
  }
  .tag {
    padding-right: 0;
  }
  .tag button {
    justify-content: center;
    width: 24px;
    padding: 0;
  }
  .tag button:hover {
    background: #dcdcdc;
  }
  .tags .add {
    padding: 0 8px 0 4px;
    color: var(--quiet);
    background: none;
  }
  .tags :global(svg) {
    width: 13px;
    height: 13px;
  }
  .later {
    margin-top: 6px;
    font-size: 12px;
  }
  .scroll {
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--track) transparent;
  }
  .histogram {
    padding: 0 18px;
  }
  .film {
    display: flex;
    gap: 12px;
    align-items: center;
    width: 100%;
    padding: 12px 18px;
  }
  .film:hover,
  .film[aria-expanded="true"] {
    background: var(--back);
  }
  .film:focus-visible {
    outline-offset: -3px;
  }
  .small {
    flex: none;
    width: 66px;
    height: 44px;
  }
  .what {
    flex: 1;
    min-width: 0;
  }
  .what span {
    display: block;
  }
  .what .quiet {
    font-size: 12px;
  }
  .what .value {
    overflow: hidden;
    font-size: 14px;
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .group {
    padding: 7px 12px 7px 18px;
    border-top: 1px solid var(--line);
  }
  .group h2,
  .group p {
    padding: 4px 0;
    color: var(--quiet);
    font-size: 12px;
    font-weight: 400;
  }
  .row {
    display: flex;
    gap: 5px;
    align-items: center;
    min-height: 34px;
  }
  .label {
    flex: 1 0 auto;
    margin-right: auto;
    white-space: nowrap;
  }
  .off .label,
  .off output {
    color: #767676;
  }
  .tall {
    align-items: flex-start;
    padding: 7px 0 3px;
  }
  .tall .label .value {
    display: block;
    margin-top: 2px;
    font-weight: 500;
    white-space: pre;
    font-variant-numeric: tabular-nums;
  }
  .tall .compare {
    margin-top: -5px;
  }
  output {
    width: 38px;
    font-weight: 500;
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .number {
    width: 68px;
    font-weight: 500;
    text-align: right;
    white-space: nowrap;
  }
  .number input {
    width: 54px;
    height: 26px;
    padding: 0 5px;
    margin-right: 4px;
    text-align: right;
    appearance: textfield;
    background: var(--fill);
    border: 0;
    border-radius: 5px;
    font-variant-numeric: tabular-nums;
  }
  .number input::-webkit-inner-spin-button {
    display: none;
  }
  .row select {
    height: 28px;
    font-size: 12px;
    font-weight: 500;
  }
  .row select:disabled {
    color: #767676;
    cursor: default;
  }
  .segments {
    font-size: 12px;
  }
  .segments label {
    padding: 3px 6px;
  }
  .off .segments {
    color: #767676;
    pointer-events: none;
  }
  .compare,
  .gap {
    flex: none;
    width: 28px;
    height: 28px;
  }
  .compare {
    color: #767676;
  }
  .compare:not(:disabled):hover {
    color: var(--ink);
  }
  .compare[aria-pressed="true"] {
    color: #fff;
    background: var(--ink);
  }
  .compare:disabled {
    color: #c4c4c4;
  }
  input[type="range"] {
    /* 名前の長い設定では、名前と数字を残して短くする */
    flex: 0 1 114px;
    min-width: 72px;
    margin-left: 8px;
    border-radius: 6px;
    height: 24px;
    appearance: none;
    /* 0 の位置に短い目盛りを置く。つまみの幅のぶん、両端は内側になる */
    background:
      linear-gradient(var(--track), var(--track)) calc(7.5px + var(--zero, -99%) * 0.867) 50% / 1px 9px no-repeat,
      linear-gradient(var(--track), var(--track)) 0 50% / 100% 2px no-repeat;
    cursor: pointer;
  }
  input[type="range"]::-webkit-slider-thumb {
    width: 16px;
    height: 16px;
    appearance: none;
    background: #fff;
    border: 0;
    border-radius: 50%;
    box-shadow:
      0 0 0 0.5px rgb(0 0 0 / 40%),
      0 1px 3px rgb(0 0 0 / 35%);
  }
  input[type="range"]:disabled {
    opacity: 0.4;
    cursor: default;
  }
  footer {
    display: flex;
    gap: 6px;
    align-items: center;
    padding: 12px 18px;
    border-top: 1px solid var(--line);
  }
  footer .plain {
    margin-left: auto;
  }
</style>
