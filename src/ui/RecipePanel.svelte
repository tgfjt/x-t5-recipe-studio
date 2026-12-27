<script lang="ts">
  import { isInactive, splitSim } from "../recipe/settings.ts";
  import type { Settings } from "../recipe/settings.ts";
  import { isGrid, makeStrip, valueText } from "../recipe/strip.ts";
  import type { GridKey, StripKey } from "../recipe/strip.ts";
  import { NAME_MAX, TAGS_MAX, TAG_MAX } from "../recipe/recipe.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Histogram from "./Histogram.svelte";
  import Icon from "./Icon.svelte";
  import { KEY_NAMES } from "./keys.ts";
  import { copyLink, currentRecipe, exportRecipes } from "./library.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const settings = $derived(recipes.settings);
  const { source } = $derived(recipes);

  const keys: ReadonlyArray<StripKey> = $derived([
    "sim",
    ...(splitSim(settings.sim) ? (["filter", "tint"] as const) : []),
    "wb",
    ...(settings.wb === "kelvin" ? (["kelvin"] as const) : []),
    "shift",
    "priority",
    "dr",
    "highlight",
    "shadow",
    "color",
    "chrome",
    "chromeBlue",
    "clarity",
    "sharpness",
    "noise",
    "grain",
    "skin",
  ]);

  const locked = (key: StripKey) => key !== "filter" && !isGrid(key) && isInactive(settings, key);
  const reason = (key: StripKey) =>
    key === "dr" || key === "highlight" || key === "shadow" ? t.recipe.locked : t.recipe.colorOnly;

  /** 端まで来たら、その向きの増減を止める */
  function room(key: StripKey, direction: 1 | -1, now: Settings): boolean {
    const strip = makeStrip(key, now, t);
    return strip.steps[strip.current + direction] !== undefined;
  }

  const canNudge = (key: StripKey): key is Exclude<StripKey, GridKey> => !isGrid(key) && !locked(key);

  let rows: HTMLElement;
  function key(event: KeyboardEvent, item: StripKey): void {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    const buttons = [...rows.querySelectorAll<HTMLElement>(".open")];
    const at = buttons.indexOf(event.currentTarget as HTMLElement);
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      buttons[at + (event.key === "ArrowUp" ? -1 : 1)]?.focus();
    } else if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && !isGrid(item) && !locked(item)) {
      ui.nudge(item, event.key === "ArrowLeft" ? -1 : 1);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  /** 欄の中でも ⌘S / Ctrl+S で保存できるように、入力を終えてから画面全体のキー操作へ渡す */
  function finishAndSave(event: KeyboardEvent & { currentTarget: HTMLInputElement }): boolean {
    if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") {
      return false;
    }
    event.currentTarget.blur();
    return true;
  }

  function finishName(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    recipes.rename(input.value);
    input.value = recipes.name;
  }

  let adding = $state(false);
  let tagInput: HTMLInputElement | undefined = $state();
  $effect(() => tagInput?.focus());
  function finishTag(value: string): void {
    adding = false;
    const tags = value
      .split(/[,、\s]+/)
      .map((tag) => tag.replace(/^#/, ""))
      .filter(Boolean);
    if (tags.length > 0) {
      recipes.change({ tags: [...new Set([...recipes.tags, ...tags])].slice(0, TAGS_MAX) });
    }
  }

  let menu: HTMLElement;
  const act = (run: () => void | Promise<void>) => () => {
    menu.hidePopover();
    void run();
  };
</script>

<section class="panel" aria-label={t.recipe.values}>
  <Histogram />

  <header>
    <input
      class="name"
      aria-label={t.recipe.name}
      value={recipes.name}
      maxlength={NAME_MAX}
      spellcheck="false"
      onchange={finishName}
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
      aria-label={t.recipe.favorite}
      title={t.recipe.favorite}
      disabled={!source}
      onclick={() => source && recipes.favorite(source)}
    >
      <Icon name={source?.favorite ? "starred" : "star"} />
    </button>
    <button
      class="icon"
      popovertarget="recipe-menu"
      style:anchor-name="--recipe-menu"
      aria-label={t.recipe.menu}
      title={t.recipe.menu}
    >
      <Icon name="more" />
    </button>
    <div id="recipe-menu" class="menu" popover bind:this={menu}>
      <button onclick={act(() => recipes.duplicate())}>{t.recipe.duplicate}</button>
      <button onclick={act(copyLink)}>{t.recipe.share}</button>
      <button onclick={act(() => exportRecipes([currentRecipe()]))}>{t.recipe.export}</button>
      <button disabled={!source || !recipes.changed} onclick={act(() => recipes.revert())}>{t.recipe.revert}</button>
      <button disabled={!source || source.builtIn} onclick={act(() => (source ? recipes.remove(source) : undefined))}>
        {t.recipe.delete}
      </button>
    </div>
  </header>

  <ul class="tags" aria-label={t.recipe.tags}>
    {#if recipes.changed}<li class="changed">{source ? t.recipe.changed : t.recipe.unsaved}</li>{/if}
    {#each recipes.tags as tag (tag)}
      <li>
        <button
          aria-label={t.recipe.removeTag(tag)}
          title={t.recipe.removeTag(tag)}
          onclick={() => recipes.change({ tags: recipes.tags.filter((item) => item !== tag) })}
        >
          {tag}<Icon name="close" />
        </button>
      </li>
    {/each}
    <li>
      {#if adding}
        <input
          bind:this={tagInput}
          aria-label={t.recipe.addTag}
          maxlength={TAG_MAX}
          onblur={(event) => finishTag(event.currentTarget.value)}
          onkeydown={(event) => {
            if (finishAndSave(event)) return;
            event.stopPropagation();
            if (event.isComposing) return;
            if (event.key === "Escape") event.currentTarget.value = "";
            if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
          }}
        />
      {:else if recipes.tags.length < TAGS_MAX}
        <button class="add" onclick={() => (adding = true)}><Icon name="plus" />{t.recipe.addTag}</button>
      {/if}
    </li>
  </ul>

  <div class="rows" bind:this={rows}>
    {#each keys as item (item)}
      {const off = $derived(locked(item))}
      {const name = $derived(t.settings[item])}
      <div class={["row", { active: ui.stripKey === item, off }]} title={off ? reason(item) : undefined}>
        <button
          class="open"
          data-key={item}
          aria-expanded={ui.stripKey === item}
          aria-disabled={off}
          aria-label="{name}: {off ? reason(item) : valueText(item, settings, t)}"
          onclick={() => !off && ui.openStrip(item)}
          onkeydown={(event) => key(event, item)}
        >
          <span class="label">{name}</span>
          <span class="value" style:anchor-name="--value-{item}">{off ? "—" : valueText(item, settings, t)}</span>
        </button>
        {#if canNudge(item)}
          <span class="steps">
            <button
              class="step less"
              style:position-anchor="--value-{item}"
              tabindex="-1"
              aria-label={t.strip.less(name)}
              disabled={!room(item, -1, settings)}
              onclick={() => ui.nudge(item, -1)}
            >
              ‹
            </button>
            <button
              class="step more"
              tabindex="-1"
              aria-label={t.strip.more(name)}
              disabled={!room(item, 1, settings)}
              onclick={() => ui.nudge(item, 1)}
            >
              ›
            </button>
          </span>
        {/if}
      </div>
    {/each}
  </div>

  <footer>
    <button
      class="icon"
      aria-label={t.recipe.undo}
      title="{t.recipe.undo}  {KEY_NAMES.undo}"
      disabled={!recipes.canUndo}
      onclick={() => recipes.undo()}
    >
      <Icon name="undo" />
    </button>
    <button
      class="icon"
      aria-label={t.recipe.redo}
      title="{t.recipe.redo}  {KEY_NAMES.redo}"
      disabled={!recipes.canRedo}
      onclick={() => recipes.redo()}
    >
      <Icon name="redo" />
    </button>
    <button class="solid" disabled={!recipes.changed} onclick={() => recipes.save()}>{t.recipe.save}</button>
  </footer>
</section>

<style>
  .panel {
    grid-area: panel;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 14px;
  }
  .name {
    flex: 1;
    min-width: 0;
    padding: 0;
    font-size: 23px;
    font-weight: 700;
    line-height: 1.3;
    text-overflow: ellipsis;
    background: none;
    border: 0;
    border-bottom: 1px solid transparent;
  }
  .name:hover {
    border-color: var(--rule);
  }
  .name:focus {
    border-color: #000;
    outline: none;
    box-shadow: none;
  }
  .icon {
    display: grid;
    place-content: center;
    width: 32px;
    height: 32px;
  }
  .icon:not(:disabled):hover,
  .icon[aria-pressed="true"] {
    color: #fff;
  }
  .menu {
    position: fixed;
    position-anchor: --recipe-menu;
    inset: auto;
    margin: 0;
    top: anchor(bottom);
    right: anchor(right);
    min-width: 200px;
    padding: 6px 0;
    color: #fff;
    background: #000;
    border: 0;
  }
  .menu button {
    display: block;
    width: 100%;
    padding: 7px 16px;
  }
  .menu button:not(:disabled):hover {
    color: #000;
    background: #fff;
  }
  .menu button:focus-visible {
    outline-offset: -3px;
    box-shadow: none;
  }
  .tags {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 12px;
    align-items: center;
    min-height: 24px;
    margin: 4px 0 10px;
    font-size: 12px;
  }
  .tags button {
    display: inline-flex;
    gap: 3px;
    align-items: center;
  }
  .tags button :global(svg) {
    width: 10px;
    height: 10px;
  }
  .tags button:not(.add) :global(svg) {
    opacity: 0;
  }
  .tags button:hover {
    color: #fff;
  }
  .tags button:hover :global(svg),
  .tags button:focus-visible :global(svg) {
    opacity: 1;
  }
  .changed {
    font-weight: 700;
  }
  .tags input {
    width: 90px;
    padding: 0 2px;
    background: none;
    border: 0;
    border-bottom: 1px solid #000;
  }
  .rows {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-height: 60px;
    padding: 3px 22px 3px 14px;
    margin: 0 -22px 0 -14px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: #000 transparent;
  }
  .row {
    position: relative;
    display: flex;
    flex: 1 0 25px;
    align-items: center;
    max-height: 42px;
    border-top: 1px solid var(--rule);
  }
  .row:last-child {
    border-bottom: 1px solid var(--rule);
  }
  .open {
    display: flex;
    flex: 1;
    gap: 10px;
    align-items: center;
    justify-content: space-between;
    min-width: 0;
    height: 100%;
  }
  /* 一覧の端で切れないように、枠を行の大きさに収める */
  .open:focus-visible {
    outline-offset: 0;
    box-shadow: 0 0 0 3px #000;
  }
  .label {
    white-space: nowrap;
  }
  .value {
    overflow: hidden;
    color: #fff;
    font-size: 14px;
    font-variant-numeric: tabular-nums;
    text-overflow: ellipsis;
    white-space: pre;
  }
  .off {
    opacity: 0.5;
  }
  .off .open {
    cursor: default;
  }
  /* 開いている行から写真へ、白い印を出す */
  .active::before {
    content: "";
    position: absolute;
    top: 0;
    bottom: 0;
    left: -14px;
    width: 4px;
    background: #fff;
  }
  .active .label {
    color: #fff;
  }
  .row:not(.off):hover {
    border-top-color: #000;
    box-shadow: 0 1px 0 #000;
  }
  /* 値の両わきに出す。値の位置は動かさない */
  .steps {
    opacity: 0;
  }
  .row:hover .steps {
    opacity: 1;
  }
  .steps .step {
    position: absolute;
    top: 50%;
    width: 20px;
    margin-top: -12px;
    background: var(--gray);
  }
  /* 端で効かないときは、下にある行のボタンに譲る */
  .steps .step:disabled {
    pointer-events: none;
  }
  .less {
    right: calc(anchor(left) + 1px);
  }
  .more {
    right: -21px;
  }
  footer {
    display: flex;
    gap: 4px;
    align-items: center;
    margin-top: 12px;
  }
  footer .solid {
    flex: 1;
    margin-left: 8px;
  }
</style>
