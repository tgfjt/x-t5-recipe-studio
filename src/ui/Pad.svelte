<script lang="ts">
  import { RANGES } from "../recipe/settings.ts";
  import type { NumericKey } from "../recipe/settings.ts";
  import { signedText } from "../recipe/values.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";

  interface Props {
    /** 横と縦にとる値と、軸の名前 */
    x: NumericKey;
    y: NumericKey;
    names: [string, string];
  }
  let { x, y, names }: Props = $props();
  const { settings } = $derived(recipes);
  const max = $derived(RANGES[x].max);
  const place = (value: number) => 50 + (value / max) * 50;

  /** 操作中の軸。矢印は向きで軸が決まるので、点は押した向きに動く */
  let active: NumericKey | null = $state(null);
  let inputs: Partial<Record<NumericKey, HTMLInputElement>> = $state({});
  function steer(event: KeyboardEvent): void {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[event.key];
    if (!step || event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    event.preventDefault();
    const key = event.key === "ArrowLeft" || event.key === "ArrowRight" ? x : y;
    const { min, max: most } = RANGES[key];
    recipes.set({ ...settings, [key]: Math.min(most, Math.max(min, settings[key] + step)) }, key);
    inputs[key]?.focus();
  }

  let area: HTMLElement;
  function pick(event: PointerEvent): void {
    const box = area.getBoundingClientRect();
    const read = (at: number) => Math.round(Math.min(1, Math.max(-1, at * 2 - 1)) * max) + 0;
    recipes.set(
      {
        ...settings,
        [x]: read((event.clientX - box.left) / box.width),
        [y]: read(1 - (event.clientY - box.top) / box.height),
      },
      x,
    );
  }
</script>

<div class="pad">
  <div
    class="area"
    role="presentation"
    bind:this={area}
    onpointerdown={(event) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      pick(event);
    }}
    onpointermove={(event) => event.currentTarget.hasPointerCapture(event.pointerId) && pick(event)}
  >
    <i style:left="{place(settings[x])}%" style:top="{100 - place(settings[y])}%"></i>
  </div>
  <span class={["x", { active: active === x }]} aria-hidden="true">{names[0]}</span>
  <span class={["y", { active: active === y }]} aria-hidden="true">{names[1]}</span>
  {#each [x, y] as key (key)}
    <input
      class="visually-hidden"
      bind:this={inputs[key]}
      onfocus={() => (active = key)}
      onblur={() => (active = null)}
      onkeydown={steer}
      type="range"
      min={RANGES[key].min}
      max={RANGES[key].max}
      value={settings[key]}
      aria-label={i18n.t.settings[key]}
      aria-valuetext={signedText(settings[key])}
      oninput={(event) => recipes.set({ ...settings, [key]: event.currentTarget.valueAsNumber }, key)}
    />
  {/each}
</div>

<style>
  .pad {
    position: relative;
    padding: 17px 20px 0 0;
  }
  .area {
    position: relative;
    width: 108px;
    height: 108px;
    background:
      linear-gradient(var(--track), var(--track)) 50% 0 / 1px 100% no-repeat,
      linear-gradient(var(--track), var(--track)) 0 50% / 100% 1px no-repeat,
      var(--back);
    border: 1px solid var(--line);
    border-radius: var(--round);
    cursor: crosshair;
    touch-action: none;
  }
  i {
    position: absolute;
    width: 14px;
    height: 14px;
    margin: -7px;
    background: var(--ink);
    border: 2px solid #fff;
    border-radius: 50%;
    box-shadow: 0 0 0 0.5px rgb(0 0 0 / 50%);
    pointer-events: none;
  }
  .pad:has(input:focus-visible) .area {
    outline: 2px solid var(--ink);
    outline-offset: -2px;
  }
  span {
    position: absolute;
    color: var(--quiet);
    font-size: 11px;
    line-height: 16px;
  }
  /* キーボードで操作している軸 */
  .pad:has(input:focus-visible) .active {
    color: var(--ink);
    font-weight: 700;
  }
  /* 横の軸の名前は右の端、縦の軸の名前は上の端。どちらも＋の側 */
  .x {
    top: 63px;
    right: 0;
    width: 17px;
    text-align: center;
  }
  .y {
    top: 0;
    left: 0;
    width: 108px;
    text-align: center;
  }
  input {
    bottom: 0;
  }
  @media (forced-colors: active) {
    .area {
      --track: CanvasText;
      --ink: CanvasText;
      --back: Canvas;
      --line: CanvasText;
      forced-color-adjust: none;
    }
  }
</style>
