<script lang="ts">
  import { onMount } from "svelte";
  import { loadFilm } from "../engine/film.ts";
  import type { Film } from "../engine/film.ts";
  import { fromHash, isRecipeLink } from "../recipe/link.ts";
  import { isEditKey } from "../store/edits.ts";
  import { camera } from "../store/camera.svelte.ts";
  import { notices } from "../store/notice.svelte.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import type { Lang } from "../text/i18n.svelte.ts";
  import Dialog from "./Dialog.svelte";
  import { keepFocus } from "./focus.ts";
  import EditView from "./EditView.svelte";
  import { openFiles } from "./library.ts";
  import Notice from "./Notice.svelte";
  import PhotosView from "./PhotosView.svelte";
  import RecipesView from "./RecipesView.svelte";
  import Status from "./Status.svelte";
  import { thumbs } from "./thumbs.ts";
  import { isSave } from "./keys.ts";
  import { ui } from "./ui.svelte.ts";
  import type { View } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const views: ReadonlyArray<View> = ["recipes", "edit", "photos"];
  const langs: ReadonlyArray<[Lang, string]> = [
    ["ja", "日本語"],
    ["en", "English"],
  ];

  /** 欄が自分で使うキー。ほかのキーは、画面全体の操作に使う */
  const OWN_KEYS: Record<string, RegExp> = {
    range: /^(Arrow|Home$|End$|Page)/,
    radio: /^(Arrow| $)/,
    "select-one": /^(Arrow|Home$|End$|Page| $|Enter$|Escape$|.$)/,
  };

  let film: Film | null = $state.raw(null);
  let fatal: "webgl" | "film" | null = $state(null);
  let edit: EditView | undefined = $state();
  let library: RecipesView | undefined = $state();

  async function begin(): Promise<void> {
    fatal = null;
    try {
      const loaded = await loadFilm();
      try {
        thumbs.start(loaded, () => (fatal = "webgl"));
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
    if (!isRecipeLink(location.hash)) {
      return;
    }
    const shared = fromHash(location.hash);
    history.replaceState({ view: ui.view }, "", location.pathname + location.search);
    if (!shared) {
      notices.fail(() => i18n.t.failures.badLink);
      return;
    }
    recipes.receive(shared.name, shared.settings, shared.tags);
    ui.show("edit");
  }

  onMount(keepFocus);
  onMount(() => {
    void Promise.allSettled([recipes.start(), photos.start(), camera.start()]).then(([, album, records]) => {
      // 保存の領域がまったく使えないときは、画面の上に出しつづけている
      if (!recipes.blocked && records.status === "rejected") {
        notices.fail(() => i18n.t.failures.recordsUnreadable);
      } else if (!recipes.blocked && album.status === "rejected") {
        notices.fail(() => i18n.t.failures.photosUnreadable);
      }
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

  /** 一覧の画面では、↑ ↓ は一覧を送る */
  function scrollList(direction: 1 | -1): void {
    const list = document.querySelector("main > section > .scroll");
    const isPage = list === null || getComputedStyle(list).overflowY === "visible";
    (isPage ? document.documentElement : list).scrollBy({ top: direction * 120 });
  }

  function shortcut(event: KeyboardEvent): (() => void) | undefined {
    if (event.metaKey || event.ctrlKey) {
      switch (event.key.toLowerCase()) {
        case "s":
          return () => recipes.changed && recipes.save();
        case "z":
          return () => (event.shiftKey ? recipes.redo() : notices.restore() || recipes.undo());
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
        return () => ui.show(views[Number(event.key) - 1] ?? "recipes");
      case "ArrowUp":
        return () => (ui.view === "edit" ? photos.step(-1) : scrollList(-1));
      case "ArrowDown":
        return () => (ui.view === "edit" ? photos.step(1) : scrollList(1));
      case "ArrowLeft":
        return () => ui.stepRecipe(-1);
      case "ArrowRight":
        return () => ui.stepRecipe(1);
      case "t":
        return () => ui.choose("sim");
      case "c":
        return () => ui.view === "edit" && !ui.choices && ui.toggleCompare();
      case "+":
      case "=":
      case ";":
        return () => edit?.zoom()?.in();
      case "-":
        return () => edit?.zoom()?.out();
      case "0":
        return () => edit?.zoom()?.fit();
      case "9":
        return () => edit?.zoom()?.actual();
      case "f":
        return () => ui.view === "edit" && !ui.choices && ui.setOnlyPhoto(!ui.onlyPhoto);
      case "/":
        return () => {
          ui.show("recipes");
          setTimeout(() => library?.focusSearch());
        };
      case "?":
        return () => (ui.dialog = "keys");
      case "Escape":
        return () => {
          if (ui.choices) {
            ui.endChoosing();
          } else if (ui.onlyPhoto) {
            ui.setOnlyPhoto(false);
          } else if (ui.view === "edit" && ui.panel === "camera") {
            ui.openCamera();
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
    // 文字を入れる欄では何もしない。スライダーなどでは、その欄が使うキーだけを渡す
    const isField = target instanceof HTMLInputElement || target instanceof HTMLSelectElement;
    if (isField && !isSave(event)) {
      const own = OWN_KEYS[target.type];
      const isCommand = event.metaKey || event.ctrlKey;
      // マウスで選んだあとのスペースは、どの欄の上でも元の写真を表示する
      const isPeek = own && event.key === " " && !ui.byKeyboard && ui.view === "edit" && !ui.choices;
      if (!own || (!isCommand && !isPeek && own.test(event.key))) {
        return;
      }
    }
    // キーボードで選んだボタンの上では、スペースはそのボタンを押す。編集中のレシピは、もう一度選んでも変わらないので除く
    const pressing =
      target instanceof HTMLButtonElement && ui.byKeyboard && !target.matches('.edit nav [aria-current="true"]');
    if (event.key === " " && ui.view === "edit" && !ui.choices && !pressing) {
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

  /** マウスで操作している間は、移したフォーカスの枠を出さない */
  function operated(byKeyboard: boolean): void {
    ui.byKeyboard = byKeyboard;
    document.documentElement.toggleAttribute("data-pointer", !byKeyboard);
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
    if (files.some((file) => !/\.json$/i.test(file.name))) {
      ui.show("edit");
    }
    void openFiles(files);
  }
</script>

<svelte:document
  onvisibilitychange={() =>
    document.visibilityState === "visible" &&
    void Promise.allSettled([recipes.refresh(), photos.refresh(), camera.refresh()])
  }
/>
<svelte:window
  onkeydowncapture={(event) => operated(ui.byKeyboard || event.key !== " ")}
  onpointerdowncapture={() => operated(false)}
  onkeydown={keydown}
  onkeyup={(event) => event.key === " " && (ui.peek = false)}
  onblur={() => (ui.peek = false)}
  onpopstate={({ state }) => isRecipeLink(location.hash) || ui.back(state)}
  onhashchange={receive}
  onstorage={({ key }) => isEditKey(key) && recipes.reloadEdits(key)}
  onpagehide={() => document.activeElement instanceof HTMLInputElement && document.activeElement.blur()}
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
    <h1>{t.fatal[fatal]}</h1>
    <p>{t.fatal.kept}</p>
    <p>{fatal === "webgl" ? t.fatal.webglBody : t.fatal.filmBody}</p>
    <button class="primary" onclick={() => (fatal === "webgl" ? location.reload() : begin())}>{t.fatal.reload}</button>
  </main>
{:else}
  <main>
    <header inert={ui.onlyPhoto}>
      <h1>{t.app.name}</h1>
      <nav class="segments" aria-label={t.views.label}>
        {#each views as view (view)}
          <button aria-current={ui.view === view} onclick={() => ui.show(view)}>{t.views[view]}</button>
        {/each}
      </nav>
      <div class="end">
        <button
          class="plain camera"
          aria-pressed={ui.view === "edit" && ui.panel === "camera"}
          onclick={() => ui.openCamera()}
        >
          {#if camera.phase === "connecting" || camera.phase === "reading"}
            {t.camera.connecting}
          {:else if camera.info}
            <span class="wide">{t.camera.opened(camera.simulated ? t.camera.simulated : camera.info.model)}</span>
            <span class="narrow">{t.camera.openedShort}</span>
          {:else}
            {t.camera.open}
          {/if}
        </button>
        <select
          aria-label={t.app.language}
          value={i18n.lang}
          onchange={(event) => i18n.set(event.currentTarget.value as Lang)}
        >
          {#each langs as [lang, label] (lang)}<option value={lang} {lang}>{label}</option>{/each}
        </select>
        <button class="icon" aria-label={t.app.help} title={t.app.help} onclick={() => (ui.dialog = "keys")}>
          <span class="help">?</span>
        </button>
      </div>
    </header>
    <Status />
    {#if !film}
      <p class="starting" role="status">{t.common.starting}</p>
    {:else if ui.view === "recipes"}
      <RecipesView bind:this={library} />
    {:else if ui.view === "edit"}
      <EditView bind:this={edit} {film} onfatal={() => (fatal = "webgl")} />
    {:else}
      <PhotosView />
    {/if}
  </main>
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
    grid-template: 56px auto minmax(0, 1fr) / minmax(0, 1fr);
    min-width: 960px;
    min-height: 480px;
    height: 100dvh;
  }
  main:not(.fatal) > :global(section),
  .starting {
    grid-row: 3;
  }
  header {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    padding: 0 20px 0 24px;
  }
  h1 {
    font-size: 15px;
  }
  nav button {
    min-width: 76px;
    padding-block: 5px;
  }
  .end {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: flex-end;
  }
  .camera {
    font-weight: 500;
  }
  select {
    height: 34px;
  }
  .narrow {
    display: none;
  }
  /* 狭い画面や、ページを拡大したとき。横にはみ出さないように折り返し、縦に送って見る */
  @media (width < 960px) {
    main:not(.fatal) {
      grid-template-rows: auto auto auto;
      align-content: start;
      min-width: 0;
      height: auto;
      min-height: 100dvh;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      justify-content: space-between;
      padding-block: 10px;
    }
  }
  @media (width < 1120px) {
    .wide {
      display: none;
    }
    .narrow {
      display: inline;
    }
  }
  .help {
    font-size: 15px;
    font-weight: 500;
  }
  .starting {
    place-self: center;
    color: var(--quiet);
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
    font-size: 24px;
    line-height: 1.4;
  }
  .drop {
    position: fixed;
    inset: 0;
    z-index: 20;
    display: grid;
    place-content: center;
    font-size: 24px;
    font-weight: 600;
    pointer-events: none;
    background: rgb(244 244 244 / 90%);
    outline: 3px solid var(--ink);
    outline-offset: -16px;
  }
  .adding {
    position: fixed;
    top: 50%;
    left: 50%;
    z-index: 10;
    padding: 12px 22px;
    color: #fff;
    background: var(--ink);
    border-radius: 10px;
    translate: -50% -50%;
  }
</style>
