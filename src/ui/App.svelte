<script lang="ts">
  import { onMount } from "svelte";
  import { loadFilm } from "../engine/film.ts";
  import type { Film } from "../engine/film.ts";
  import { fromHash } from "../recipe/link.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import type { Lang } from "../text/i18n.svelte.ts";
  import CameraPanel from "./CameraPanel.svelte";
  import Contact from "./Contact.svelte";
  import Dialog from "./Dialog.svelte";
  import Icon from "./Icon.svelte";
  import Library from "./Library.svelte";
  import { importRecipes } from "./library.ts";
  import Mark from "./Mark.svelte";
  import Notice from "./Notice.svelte";
  import PhotoRail from "./PhotoRail.svelte";
  import RecipePanel from "./RecipePanel.svelte";
  import Shelf from "./Shelf.svelte";
  import Stage from "./Stage.svelte";
  import { thumbs } from "./thumbs.ts";
  import { ui } from "./ui.svelte.ts";
  import type { View } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const views: ReadonlyArray<View> = ["photo", "recipes", "photos"];
  const langs: ReadonlyArray<[Lang, string]> = [
    ["ja", "日本語"],
    ["en", "English"],
  ];

  let film: Film | null = $state.raw(null);
  let fatal: "webgl" | "film" | null = $state(null);
  let stage: Stage | undefined = $state();
  let library: Library | undefined = $state();

  async function begin(): Promise<void> {
    fatal = null;
    try {
      const loaded = await loadFilm();
      try {
        thumbs.start(loaded);
      } catch {
        fatal = "webgl";
        return;
      }
      film = loaded;
    } catch {
      fatal = "film";
    }
  }

  function receive(): void {
    const shared = fromHash(location.hash);
    if (!shared) {
      return;
    }
    history.replaceState(null, "", location.pathname + location.search);
    recipes.receive(shared.name, shared.settings, shared.tags);
    ui.cancelStrip();
  }

  onMount(() => {
    void Promise.allSettled([recipes.start(), photos.start(), camera.start()]).then(() => {
      ui.start();
      receive();
    });
    void begin();
  });

  $effect(() => {
    document.documentElement.lang = i18n.lang;
    document.title = t.app.title;
  });

  // カメラに書いている間は、ページを閉じる前に確かめる
  $effect(() => {
    if (camera.phase !== "writing") {
      return;
    }
    const stay = (event: BeforeUnloadEvent) => event.preventDefault();
    addEventListener("beforeunload", stay);
    return () => removeEventListener("beforeunload", stay);
  });

  function shortcut(event: KeyboardEvent): (() => void) | undefined {
    if (event.metaKey || event.ctrlKey) {
      switch (event.key.toLowerCase()) {
        case "s":
          return () => recipes.changed && recipes.save();
        case "z":
          return () => (event.shiftKey ? recipes.redo() : recipes.undo());
        case "y":
          return () => recipes.redo();
      }
      return undefined;
    }
    if (event.altKey) {
      return undefined;
    }
    switch (event.key) {
      case "1":
      case "2":
      case "3":
        return () => ui.show(views[Number(event.key) - 1] ?? "photo");
      case "ArrowUp":
        return () => photos.step(-1);
      case "ArrowDown":
        return () => photos.step(1);
      case "ArrowLeft":
        return () => ui.stepRecipe(-1);
      case "ArrowRight":
        return () => ui.stepRecipe(1);
      case "t":
        return () => ui.openStrip("sim");
      case "r":
        return () => ui.openStrip("recipes");
      case "c":
        return () => ui.view === "photo" && !ui.strip && (ui.compare = !ui.compare);
      case "+":
      case "=":
      case ";":
        return () => stage?.zoom.in();
      case "-":
        return () => stage?.zoom.out();
      case "0":
        return () => stage?.zoom.fit();
      case "9":
        return () => stage?.zoom.actual();
      case "f":
        return () => ui.view === "photo" && (ui.onlyPhoto = !ui.onlyPhoto);
      case "/":
        return () => {
          ui.show("recipes");
          setTimeout(() => library?.focusSearch());
        };
      case "?":
        return () => (ui.dialog = "keys");
      case "Escape":
        return () => {
          if (ui.strip) {
            ui.cancelStrip();
          } else if (ui.onlyPhoto) {
            ui.onlyPhoto = false;
          } else {
            ui.compare = false;
          }
        };
    }
    return undefined;
  }

  function keydown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || ui.dialog) {
      return;
    }
    // 開いているメニューの中の操作を、写真の切りかえと取りちがえない
    if (document.querySelector(":popover-open")) {
      return;
    }
    const { target } = event;
    const typing = target instanceof HTMLInputElement;
    const saving = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s";
    if (typing && !saving) {
      return;
    }
    // キーボードで選んだボタンの上では、スペースはそのボタンを押す
    const pressing = target instanceof HTMLButtonElement && ui.byKeyboard;
    if (event.key === " " && ui.view === "photo" && !ui.strip && !pressing) {
      event.preventDefault();
      ui.peek = true;
      return;
    }
    const run = shortcut(event);
    if (!run) {
      return;
    }
    event.preventDefault();
    run();
  }

  let dropping = $state(false);
  const isFiles = (event: DragEvent) => event.dataTransfer?.types.includes("Files") ?? false;
  function drop(event: DragEvent): void {
    dropping = false;
    if (!isFiles(event)) {
      return;
    }
    event.preventDefault();
    const files = [...(event.dataTransfer?.files ?? [])];
    const json = files.filter((file) => /\.json$/i.test(file.name));
    if (json.length > 0) {
      void importRecipes(json);
    }
    const pictures = files.filter((file) => !json.includes(file));
    if (pictures.length > 0) {
      ui.show("photo");
      void photos.open(pictures);
    }
  }
</script>

<svelte:document
  onvisibilitychange={() => document.visibilityState === "visible" && void recipes.refresh().catch(() => undefined)}
/>
<svelte:window
  onkeydowncapture={(event) => (ui.byKeyboard ||= event.key !== " ")}
  onpointerdowncapture={() => (ui.byKeyboard = false)}
  onkeydown={keydown}
  onkeyup={(event) => event.key === " " && (ui.peek = false)}
  onblur={() => (ui.peek = false)}
  onhashchange={receive}
  ondragover={(event) => {
    if (!isFiles(event)) return;
    event.preventDefault();
    dropping = true;
  }}
  ondragleave={(event) => event.relatedTarget === null && (dropping = false)}
  ondrop={drop}
/>

{#if fatal}
  <main class="fatal">
    <Mark />
    <h1>{t.fatal[fatal]}</h1>
    <p>{fatal === "webgl" ? t.fatal.webglBody : t.fatal.filmBody}</p>
    <button class="solid" onclick={() => (fatal === "webgl" ? location.reload() : begin())}>{t.fatal.reload}</button>
  </main>
{:else}
  <main class={[ui.view, { only: ui.onlyPhoto }]}>
    <header class="top">
      <h1><Mark />{t.app.name}</h1>
      <nav aria-label={t.views.label}>
        {#each views as view (view)}
          <button aria-current={ui.view === view} onclick={() => ui.show(view)}>{t.views[view]}</button>
        {/each}
      </nav>
      <div class="end">
        <div class="lang" role="group" aria-label="Language">
          {#each langs as [lang, label] (lang)}
            <button {lang} aria-pressed={i18n.lang === lang} onclick={() => i18n.set(lang)}>{label}</button>
          {/each}
        </div>
        <button class="help" aria-label={t.keys.title} title={t.keys.title} onclick={() => (ui.dialog = "keys")}>
          ?
        </button>
        <button class="line camera" aria-pressed={ui.panel === "camera"} onclick={() => ui.toggleCamera()}>
          {camera.info ? t.camera.opened(camera.simulated ? t.camera.simulated : camera.info.model) : t.camera.open}
        </button>
      </div>
    </header>
    {#if film}
      {#if ui.view !== "photos"}<PhotoRail />{/if}
      {#if ui.view === "photo"}
        <Stage bind:this={stage} {film} onfatal={() => (fatal = "webgl")} />
      {:else if ui.view === "photos"}
        <Contact />
      {:else}
        <Library bind:this={library} />
      {/if}
      {#if ui.view !== "recipes"}<Shelf />{/if}
      {#if ui.panel === "camera"}<CameraPanel />{:else}<RecipePanel />{/if}
    {:else}
      <p class="starting" role="status">{t.common.starting}</p>
    {/if}
  </main>
{/if}
{#if ui.onlyPhoto}
  <button
    class="leave"
    aria-label={t.photo.leaveOnlyPhoto}
    title={t.photo.leaveOnlyPhoto}
    onclick={() => (ui.onlyPhoto = false)}
  >
    <Icon name="close" />
  </button>
{/if}
{#if dropping}
  <div class="drop"><p>{t.photo.drop}</p></div>
{/if}
{#if photos.adding}
  <div class="adding" role="status">
    {photos.adding === "raf" ? t.photo.loadingRaf : t.photo.loading}
  </div>
{/if}
<Notice />
<Dialog />

<style>
  main:not(.fatal) {
    display: grid;
    grid-template:
      "top top top" 40px
      "rail stage panel" minmax(0, 1fr)
      "rail scale panel" 76px
      "rail shelf panel" 100px / 92px minmax(0, 1fr) 292px;
    column-gap: 24px;
    min-width: 960px;
    height: 100dvh;
    padding: 10px 24px 14px 20px;
  }
  main.photos {
    grid-template:
      "top top top" 40px
      "stage stage panel" minmax(0, 1fr)
      "scale scale panel" 76px
      "shelf shelf panel" 100px / 92px minmax(0, 1fr) 292px;
  }
  .top {
    grid-area: top;
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: start;
  }
  h1 {
    display: flex;
    gap: 10px;
    align-items: center;
    font-size: 16px;
    line-height: 28px;
    letter-spacing: 0.04em;
  }
  h1 :global(svg) {
    width: 24px;
    height: 18px;
  }
  nav {
    display: flex;
    gap: 28px;
  }
  nav button {
    height: 28px;
    font-size: 14px;
  }
  nav button:hover {
    color: #fff;
  }
  nav button[aria-current="true"] {
    color: #fff;
    font-weight: 700;
    box-shadow: 0 2px 0 #fff;
  }
  .end {
    display: flex;
    gap: 18px;
    align-items: center;
    justify-content: flex-end;
  }
  .lang {
    display: flex;
    gap: 12px;
    font-size: 12px;
  }
  .lang button[aria-pressed="true"],
  .lang button:hover,
  .help:hover {
    color: #fff;
  }
  .help {
    width: 24px;
    height: 28px;
    font-size: 15px;
    text-align: center;
  }
  .camera[aria-pressed="true"] {
    color: #000;
    background: #fff;
  }
  .starting {
    grid-area: stage;
    place-self: center;
  }
  main.only {
    grid-template: "stage" 1fr / 1fr;
    padding: 0;
  }
  main.only > :global(:not(.stage)) {
    display: none;
  }
  .leave {
    position: fixed;
    top: 12px;
    right: 12px;
    display: grid;
    place-content: center;
    width: 36px;
    height: 36px;
    color: #fff;
    background: #000;
  }
  .fatal {
    display: grid;
    gap: 14px;
    place-content: center;
    justify-items: start;
    max-width: 560px;
    height: 100dvh;
    margin: auto;
    font-size: 15px;
  }
  .fatal h1 {
    font-size: 26px;
    line-height: 1.4;
  }
  .drop {
    position: fixed;
    inset: 0;
    z-index: 20;
    display: grid;
    place-content: center;
    color: #fff;
    font-size: 26px;
    font-weight: 700;
    pointer-events: none;
    background: rgb(0 0 0 / 60%);
    outline: 4px solid #fff;
    outline-offset: -16px;
  }
  .adding {
    position: fixed;
    top: 50%;
    left: 50%;
    z-index: 10;
    padding: 12px 22px;
    color: #fff;
    background: #000;
    translate: -50% -50%;
  }
</style>
