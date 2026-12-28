<script lang="ts">
  import { tick } from "svelte";
  import { CAMERA_NAME_MAX, READ_ONLY_PROPS, SLOT_COUNT, isCameraName } from "../camera/properties.ts";
  import type { SlotProp } from "../camera/properties.ts";
  import { camera, suggestCameraName } from "../store/camera.svelte.ts";
  import type { SlotView } from "../store/camera.svelte.ts";
  import type { StoredBackup } from "../store/db.ts";
  import { valueText } from "../recipe/values.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { notices, undoAction } from "../store/notice.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { SUPPORTED_MODEL } from "../camera/camera.ts";
  import { chooseFiles } from "./files.ts";
  import { openFiles } from "./library.ts";
  import Icon from "./Icon.svelte";
  import Thumb from "./Thumb.svelte";
  import { isSave } from "./keys.ts";
  import { joined, lockedText, outcomeOf, problemOf, propNames } from "./outcome.ts";
  import type { Outcome } from "./outcome.ts";
  import { ui } from "./ui.svelte.ts";

  /** カメラに登録できるダイナミックレンジ */
  const DR_CHOICES = ["100", "200", "400"] as const;

  const t = $derived(i18n.t);
  const text = $derived(t.camera);
  const { phase, info, slot, result, problem, progress } = $derived(camera);
  const c = (number: number) => `C${number}`;
  const decideFirst = (number: number) =>
    (camera.isAffected(number) ? text.decideFirstOther : text.decideFirst)(c(number));
  const strayed = $derived(
    text.strayed(
      joined(
        camera.pending.filter((item) => camera.isAffected(item.slot)).map((item) => c(item.slot)),
        t,
      ),
    ),
  );
  /** 元に戻す操作が、うまくいかなかった */
  const cannotRestore = $derived(
    (result?.kind === "interrupted" && result.problem === "refused" && result.during === "restored") ||
      (result?.kind === "mismatch" && result.during === "restored" && result.props.length > 0),
  );
  const props = (names: ReadonlyArray<SlotProp>) => propNames(names, t);

  let typed: string | null = $state(null);
  const suggested = $derived(suggestCameraName(recipes.name, recipes.settings));
  const name = $derived(typed ?? suggested);
  $effect(() => {
    void recipes.draft.source;
    typed = null;
  });
  const nameOk = $derived(isCameraName(name) && name.trim() !== "");
  /** 登録テストの成功は、次に押す「登録」のすぐ上に出す */
  const testedHere = $derived(result?.kind === "checked" && result.slot === camera.selected);
  /** 元に戻す操作が残っているときは、そちらを目立たせる */
  const strength = $derived(camera.needsRestore ? "plain" : "primary");
  const canRestore = $derived(info?.supported === true && phase === "ready");
  /** 登録名に使えない文字 */
  const badIn = (text: string) => [...new Set(text)].filter((character) => !isCameraName(character)).join(" ");
  const badCharacters = $derived(badIn(name));
  /** 登録名だけを変えるときの、新しい名前。レシピの名前ではなく、今の登録名から始める */
  let renaming: string | null = $state(null);
  $effect(() => {
    void camera.selected;
    void camera.phase;
    renaming = null;
  });
  function startRenaming(now: string): void {
    renaming = now;
    void tick().then(() => panel.querySelector<HTMLInputElement>(".renaming input")?.select());
  }
  function stopRenaming(): void {
    renaming = null;
    void tick().then(() => panel.querySelector<HTMLButtonElement>(".rename")?.focus());
  }
  /** このアプリで戻せる変化がある登録先 */
  const restorable = $derived.by(() => {
    if (!result || !("backupId" in result)) {
      return [];
    }
    const { kind, slot: own, backupId } = result;
    const others = kind === "mismatch" ? result.others.map((item) => item.slot) : [];
    // テストの後や、戻した後に、このアプリが書けない設定だけが違うときは、戻しても変わらない
    const isStuck =
      kind === "mismatch" &&
      (result.during === "checked" || result.during === "restored") &&
      result.props.every((prop) => prop !== "name" && READ_ONLY_PROPS.has(prop));
    const isOwn = kind !== "checked" && kind !== "unwritable" && !isStuck && !(kind === "restored" && result.undone);
    const mine = isOwn ? [{ slot: own, backupId }] : [];
    const theirs = camera.pending.filter((item) => others.includes(item.slot));
    // 書き込んだ登録先が合っているときは、変わってしまったほかの登録先を先に戻してもらう
    return kind === "mismatch" && result.props.length === 0 ? [...theirs, ...mine] : [...mine, ...theirs];
  });
  const outcome: Outcome | null = $derived.by(() => {
    if (problem) {
      return problemOf(problem, camera.untouched, t);
    }
    if (!result) {
      return null;
    }
    const source = "backupId" in result ? camera.backups.find(({ id }) => id === result.backupId) : undefined;
    const now = {
      isConnected: info !== null,
      hidesDr: camera.hidesDr(result.slot),
      wasAuto:
        result.kind === "mismatch" &&
        result.props.includes("dr") &&
        source !== undefined &&
        camera.unwritableIn(source, result.slot).includes("dr"),
      restorable: restorable.map((item) => item.slot),
    };
    return outcomeOf(result, now, t);
  });
  /** 元に戻すか、そのままにするかを選ぶまでは、知らせを閉じられない */
  const isClosable = $derived(!result || !("backupId" in result) || !camera.isUnfinished(result.slot));
  const restoreText = (number: number, backupId: string) => {
    const undone = camera.undoing(number, backupId);
    return (undone === "name" ? text.restoreName : undone === "restore" ? text.undoRestore : text.restore)(c(number));
  };

  // 途中で止まった知らせと照合の結果は、元に戻す操作を自分で持つ
  const told = $derived(
    result?.kind === "mismatch"
      ? [result.slot, ...result.others.map((item) => item.slot)]
      : result?.kind === "interrupted"
        ? [result.slot]
        : [],
  );
  const pending = $derived(camera.pending.filter(({ slot: number }) => !told.includes(number)));
  const sendable = $derived(recipes.settings.dr !== "auto" || recipes.settings.priority !== "off");
  const tooOld = $derived(camera.isTooOldFor(recipes.settings));
  const isXt5Raf = $derived(photos.current.kind === "raf" && photos.current.model === SUPPORTED_MODEL);

  function select(item: SlotView): void {
    ui.compare = false;
    camera.select(camera.selected === item.number ? null : item.number);
    void tick().then(() => panel.querySelector(".slots .open")?.scrollIntoView({ block: "nearest" }));
  }
  function develop(): void {
    ui.compare = false;
    camera.select(null);
    void camera.develop(photos.current, recipes.settings, ui.recipeName);
  }
  function openBackup(backup: StoredBackup | null, slot?: number): void {
    ui.compare = false;
    camera.openBackup(backup, slot);
  }
  function setRange(dr: (typeof DR_CHOICES)[number]): void {
    recipes.set({ ...recipes.settings, dr });
    notices.show(() => i18n.t.camera.drChanged(i18n.t.ranges[dr]), {
      untilEdit: true,
      action: undoAction(() => recipes.undo(), true),
    });
  }
  async function readBackups(): Promise<void> {
    const files = await chooseFiles(".json,application/json");
    if (files.length > 0) {
      const before = new Set(camera.backups.map(({ id }) => id));
      await openFiles(files, "backup");
      const added = camera.backups.find(({ id }) => !before.has(id));
      if (added) {
        openBackup(added);
      }
    }
  }
  async function removeBackup(backup: StoredBackup): Promise<void> {
    await camera.removeBackup(backup);
    await tick();
    panel.querySelector<HTMLElement>(".backups h3 button")?.focus();
  }
  const connectText = $derived(
    problem === "cancelled" || problem === "not-fujifilm"
      ? text.chooseAgain
      : problem || result
        ? text.reconnect
        : text.connect,
  );
  const stepText = $derived(
    progress.done < SLOT_COUNT ? text.backingUp : progress.done <= SLOT_COUNT ? text.sending : text.verifying,
  );
  /** 一覧の下のほうで操作していても、結果が見えるようにする */
  const show = (message: HTMLElement) => message.scrollIntoView({ block: "nearest" });
  let panel: HTMLElement;
  // 接続や書き込みの間に、押したボタンが消える。キーボードの操作を、次に使う場所へ移す
  $effect(() => {
    void camera.isChecked;
    if (camera.busy) {
      void tick().then(() => {
        // 押せなくなったボタンにも、しばらくフォーカスが残る
        if (document.activeElement?.matches("body, :disabled")) {
          panel.querySelector<HTMLElement>(".status")?.focus();
        }
      });
      return;
    }
    const isChecked = result?.kind === "checked";
    const next = !result
      ? info && !info.supported
        ? ".message"
        : ".slots button, .message .primary, .body > .primary"
      : isChecked
        ? ".put .primary:not(:disabled)"
        : ".message";
    void tick().then(() => {
      if (document.activeElement === document.body) {
        (panel.querySelector<HTMLElement>(next) ?? panel.querySelector<HTMLElement>(".put input"))?.focus();
      }
    });
  });
  let showBackups = $state(false);
  let backupList: HTMLElement;
  /** 画面の下の端で開いても、中身が見えるようにする */
  async function toggleBackups(): Promise<void> {
    showBackups = !showBackups;
    openBackup(null);
    await tick();
    backupList.scrollIntoView({ block: showBackups ? "start" : "nearest" });
  }
</script>

{#snippet reconnect()}
  <button class="primary" onclick={() => camera.connect(false)}>{connectText}</button>
{/snippet}

{#snippet lines({ title, state, next }: Outcome)}
  <h3><Icon name={outcome?.isDone ? "check" : "warning"} />{title}</h3>
  {#each state as line (line)}<p>{line}</p>{/each}
  {#if next.length > 1}
    <ol class="steps">
      {#each next as line (line)}<li>{line}</li>{/each}
    </ol>
  {:else}
    {#each next as line (line)}<p>{line}</p>{/each}
  {/if}
{/snippet}

{#snippet meter(done: number, total: number, label: string)}
  <div class="meter" role="progressbar" aria-label={label} aria-valuemin="0" aria-valuemax={total} aria-valuenow={done}>
    {#each { length: total } as _, i (i)}<i class={{ done: i < done }}></i>{/each}
  </div>
{/snippet}

<section class="panel" aria-label={text.title} bind:this={panel}>
  <header>
    <h2 tabindex="-1">{info ? (camera.simulated ? text.simulated : info.model) : text.title}</h2>
    <button class="icon" aria-label={text.close} title={text.close} onclick={() => ui.openCamera()}>
      <Icon name="close" />
    </button>
  </header>

  {#if info}
    <div class="about">
      <span>{camera.simulated ? info.model : text.firmware(info.firmware)}</span>
      <button class="plain" disabled={camera.busy} onclick={() => camera.disconnect()}>{text.disconnect}</button>
      {#if camera.simulated}<p class="hint">{text.simulatedNote}</p>{/if}
    </div>
  {/if}

  <!-- 進み具合と結果は、下の一覧をどこまで送っても見える場所に出す -->
  <div class="dock">
    {#if (phase === "ready" || phase === "writing") && info?.supported}
      <div class="recipe">
        <span class="small"><Thumb entry={photos.current} settings={recipes.settings} /></span>
        <p><span class="quiet">{text.recipe}</span>{ui.recipeName}</p>
      </div>
    {/if}
    {#if phase === "choosing" || phase === "connecting"}
      <p class="status" role="status" tabindex="-1">{phase === "choosing" ? text.waiting : text.connecting}</p>
    {:else if phase === "reading"}
      <div class="status" role="status" tabindex="-1">
        <p>{text.reading(progress.done, progress.total)}</p>
        {@render meter(progress.done, progress.total, text.slots)}
      </div>
    {:else if phase === "developing"}
      <p class="status" role="status" tabindex="-1">{text.developStages[camera.stage ?? "sending"]}</p>
    {:else if phase === "writing"}
      <div class="status now" role="status" tabindex="-1">
        {#if camera.job}<h3>{text.writing[camera.job.kind](c(camera.job.slot), camera.job.recipe)}</h3>{/if}
        {#if !camera.simulated}<p>{text.keepCable}</p>{/if}
        <p class="quiet">{stepText}</p>
        {@render meter(progress.done, progress.total, stepText)}
      </div>
    {/if}
    {#if outcome && !testedHere}
      {#key result ?? problem}
        <div class={["message", { done: outcome.isDone }]} role="alert" tabindex="-1" {@attach show}>
          {@render lines(outcome)}
          {#if canRestore}
            {#each restorable as item, i (item.slot)}
              <button
                class={i === 0 && camera.isUnfinished(item.slot) ? "primary" : "plain"}
                disabled={camera.busy}
                onclick={() => camera.restore(item.slot, item.backupId)}
              >
                {restoreText(item.slot, item.backupId)}
              </button>
              {#if cannotRestore && item.slot === result?.slot}
                <button class="plain" onclick={() => camera.takeFrom(item.backupId, item.slot)}>
                  {text.takePrevious}
                </button>
              {/if}
              {#if camera.isUnfinished(item.slot)}
                <button class="plain" disabled={camera.busy} onclick={() => camera.ignorePending(item.slot)}>
                  {text.ignore(c(item.slot))}
                </button>
                <p class="hint">{text.ignoreHint}</p>
              {/if}
            {/each}
          {/if}
          {#if result?.kind === "unwritable"}
            {const { backupId, slot: number } = $derived(result)}
            <button class="plain" onclick={() => camera.takeFrom(backupId, number)}>{text.take(c(number))}</button>
          {/if}
          {#if phase === "idle" && camera.available}{@render reconnect()}{/if}
          {#if isClosable}
            <button
              class="icon dismiss"
              aria-label={t.common.dismiss}
              title={t.common.dismiss}
              onclick={() => camera.dismiss()}
            >
              <Icon name="close" />
            </button>
          {/if}
        </div>
      {/key}
    {/if}
    {#if info && !info.supported && phase === "ready"}
      <div class="message" role="alert" tabindex="-1">
        <h3><Icon name="warning" />{text.unsupported(info.model)}</h3>
        <p>{text.unsupportedBody}</p>
        <p>{text.unsupportedNext}</p>
        <button class="primary" onclick={() => camera.disconnect()}>{text.disconnect}</button>
      </div>
    {/if}
    {#each phase === "ready" || phase === "idle" ? pending : [] as item (item.slot)}
      {const { slot: number, backupId } = $derived(item)}
      {const saved = $derived(camera.backups.find(({ id }) => id === backupId))}
      <div class="message" role="alert">
        <h3><Icon name="warning" />{ui.pendingTitle(item)}</h3>
        {#if saved}
          {#if !item.cause}<p>{text.interruptedBody(c(number))}</p>{/if}
          <p>
            {(!canRestore ? text.pendingLater : camera.isEarlier(backupId) ? text.pendingEarlier : text.pendingBody)(
              i18n.date(saved.takenAt),
              c(number),
            )}
          </p>
        {:else}
          <p>{text.pendingLost(c(number))}</p>
        {/if}
        {#if canRestore && camera.looksDifferent(backupId, number)}<p>{text.otherCamera}</p>{/if}
        {#if saved && canRestore}
          {const lost = $derived(camera.lostByRestoring(backupId, number))}
          {#if lost.length > 0}
            <p><strong>{text.losesNow(c(number), props(lost))}</strong></p>
          {:else if camera.looksDifferent(backupId, number) && camera.losesDr(saved, number)}
            <p><strong>{text.losesNow(c(number), text.props.dr)}</strong></p>
          {/if}
        {/if}
        {#if saved && canRestore}
          <button
            class={camera.looksDifferent(backupId, number) ? "plain" : "primary"}
            disabled={camera.busy}
            onclick={() => camera.restore(number, backupId)}
          >
            {text.restore(c(number))}
          </button>
        {/if}
        <button class="plain" disabled={camera.busy} onclick={() => camera.ignorePending(number)}>
          {text.ignore(c(number))}
        </button>
        <p class="hint">{text.ignoreHint}</p>
      </div>
    {/each}
  </div>

  <div class="body">
    {#if phase === "idle"}
      {#if camera.available}
        <ol class="steps">
          {#each problem === "wrong-mode" ? text.steps.slice(1) : text.steps as step (step)}<li>{step}</li>{/each}
          <li>{text.chooseStep(connectText)}</li>
        </ol>
        <p class="caution"><Icon name="warning" />{text.unverified}</p>
        {#if !outcome}{@render reconnect()}{/if}
      {:else if !problem}
        <div class="message">
          <h3><Icon name="warning" />{text.problems["no-webusb"].title}</h3>
          <p>{text.problems["no-webusb"].next}</p>
        </div>
      {/if}
      <button class="plain rehearse" onclick={() => camera.connect(true)}>{text.simulate}</button>
    {:else if info?.supported && phase !== "reading"}
      <h3 class="pick">{phase === "ready" && !slot && !result ? text.pick : text.slots}</h3>
      <p class="hint pick-hint">{text.pickHint}</p>
      <ol class="slots" aria-label={text.slots}>
        {#each camera.slots as item (item.number)}
          {const on = $derived(item.number === camera.selected)}
          <li class={{ open: on }}>
            <button class={{ on }} aria-expanded={on} disabled={camera.busy} onclick={() => select(item)}>
              <b>{c(item.number)}</b>
              <span class="small"><Thumb entry={photos.current} settings={item.settings} /></span>
              <span class="what">
                <span class="name">{item.name || text.noName}</span>
                <span>{t.sims[item.settings.sim]}</span>
              </span>
              <Icon name="right" />
            </button>
            {#if on && phase === "ready"}
              {const lost = $derived(camera.lostBy(item, recipes.settings))}
              {const held = $derived(camera.untestable(item))}
              <div class="put">
                {#if item.unknown.length > 0}<p class="hint">{text.unknownValues(props(item.unknown))}</p>{/if}
                {#if !sendable}
                  <p class="hint bad">{text.drAuto}</p>
                  <div class="ranges">
                    {#each DR_CHOICES as dr (dr)}
                      <button class="plain" aria-label={text.drTo(t.ranges[dr])} onclick={() => setRange(dr)}>
                        {t.ranges[dr]}
                      </button>
                    {/each}
                  </div>
                {/if}
                {#if camera.hasStrayed}
                  <p class="hint bad">{strayed}</p>
                {:else if !camera.isChecked && camera.isUnfinished(item.number)}
                  <p class="hint bad">{decideFirst(item.number)}</p>
                {:else if !camera.isChecked && camera.hasFailed(item.number)}
                  <p class="hint bad">{text.testFailed(c(item.number))}</p>
                {:else if !camera.isChecked}
                  <h3>{text.firstTitle}</h3>
                  {#if held.length > 0}
                    <p>{text.firstElsewhere(c(item.number), props(held))}</p>
                  {:else}
                    <p>{text.firstBody(c(item.number))}</p>
                    <button class={strength} onclick={() => camera.check(item.number)}>{text.firstDo}</button>
                  {/if}
                {:else if renaming === null}
                  {#if testedHere}
                    <p class="tested" role="status" {@attach show}><Icon name="check" />{text.firstDone}</p>
                  {/if}
                  <label>
                    <span>{text.nameLabel}</span>
                    <input
                      value={name}
                      maxlength={CAMERA_NAME_MAX}
                      spellcheck="false"
                      autocomplete="off"
                      aria-invalid={!nameOk}
                      aria-describedby="name-hint"
                      oninput={(event) => (typed = event.currentTarget.value)}
                      onkeydown={(event) => isSave(event) || event.stopPropagation()}
                    />
                  </label>
                  <p class={["hint", { bad: !nameOk }]} id="name-hint">
                    {nameOk ? text.nameHint : badCharacters ? text.nameBad(badCharacters) : text.nameEmpty}
                  </p>
                  {#if camera.isUnfinished(item.number)}<p class="hint bad">{decideFirst(item.number)}</p>{/if}
                  {#if lost.length > 0}<p class="hint bad">{lockedText(item.number, lost, t)}</p>{/if}
                  {#if tooOld}<p class="hint bad">{text.tooOld(t.sims[recipes.settings.sim])}</p>{/if}
                  {#if camera.differsInTint(item.number, recipes.settings)}
                    <p class="hint">{text.tintNotSent(valueText("tint", recipes.settings, t))}</p>
                  {/if}
                  {#if item.settings.priority !== "off" && recipes.settings.priority === "off"}
                    <p class="hint">{text.hiddenDr(c(item.number))}</p>
                  {/if}
                  {#if recipes.settings.wb.startsWith("custom")}<p class="hint">{text.customWb}</p>{/if}
                  <button
                    class={strength}
                    disabled={!nameOk || !sendable || tooOld || lost.length > 0 || camera.isUnfinished(item.number)}
                    onclick={() => camera.put(item.number, name.trim(), recipes.settings, recipes.name)}
                  >
                    {text.put(c(item.number))}
                  </button>
                  <button
                    class="plain rename"
                    disabled={held.includes("name") || held.includes("sim") || camera.isUnfinished(item.number)}
                    onclick={() => startRenaming(item.name)}
                  >
                    {text.rename(c(item.number))}
                  </button>
                {:else}
                  {const next = $derived(renaming.trim())}
                  {const isValid = $derived(isCameraName(next) && next !== "")}
                  {const bad = $derived(badIn(renaming))}
                  <form
                    class="renaming"
                    onsubmit={(event) => {
                      event.preventDefault();
                      if (isValid && next !== item.name) void camera.rename(item, next);
                    }}
                  >
                    <label>
                      <span>{text.newName(c(item.number))}</span>
                      <input
                        bind:value={renaming}
                        maxlength={CAMERA_NAME_MAX}
                        spellcheck="false"
                        autocomplete="off"
                        aria-invalid={!isValid}
                        aria-describedby="rename-hint"
                        onkeydown={(event) => {
                          if (isSave(event)) return;
                          event.stopPropagation();
                          if (event.key === "Escape" && !event.isComposing) stopRenaming();
                        }}
                      />
                    </label>
                    <p class={["hint", { bad: !isValid }]} id="rename-hint">
                      {!isValid
                        ? bad
                          ? text.nameBad(bad)
                          : text.nameEmpty
                        : next === item.name
                          ? text.sameName
                          : text.nameHint}
                    </p>
                    <button class="primary" disabled={!isValid || next === item.name}>{text.renameDo}</button>
                    <button class="plain" type="button" onclick={() => stopRenaming()}>{text.renameCancel}</button>
                  </form>
                {/if}
                <button class="plain" onclick={() => camera.take(item)}>{text.take(c(item.number))}</button>
              </div>
            {/if}
          </li>
        {/each}
      </ol>

      <div class="develop">
        <h3>{text.develop}</h3>
        {#if phase !== "developing"}
          <p>{camera.simulated ? text.developNeedsCamera : isXt5Raf ? text.developHint : text.developNeedsRaf}</p>
          {#if camera.developed && ui.pair?.left === "byCamera" && camera.developed.skipped.length > 0}
            <p class="hint">{text.developSkipped(props(camera.developed.skipped))}</p>
          {/if}
          <button class="plain" disabled={camera.simulated || !isXt5Raf || camera.busy} onclick={develop}>
            {text.develop}
          </button>
        {/if}
      </div>
    {/if}

    <div class="backups" bind:this={backupList}>
      <h3>
        <button aria-expanded={showBackups} onclick={toggleBackups}>
          <Icon name="right" />{text.backups}<span>{camera.backups.length}</span>
        </button>
      </h3>
      {#if showBackups}
        <p>
          {#if camera.backups.length === 0}
            {text.noBackups}
          {:else}
            {camera.simulated ? text.backupsHintSimulated : text.backupsHint}
          {/if}
        </p>
        <button class="plain" onclick={readBackups}>
          {text.loadBackup}
        </button>
        <ul>
          {#each camera.backups as backup (backup.id)}
            {const isOpen = $derived(camera.opened?.id === backup.id)}
            <li>
              <button class="which" aria-expanded={isOpen} onclick={() => openBackup(isOpen ? null : backup)}>
                <span>
                  <time id="taken-{backup.id}">{i18n.date(backup.takenAt)}</time>
                  {#if backup.reason}
                    {const { kind, slot: at, name: next, half } = $derived(backup.reason)}
                    <span>{text.backupReasons[kind](c(at), next || text.noName)}</span>
                    {#if half}<span>{text.half(c(at))}</span>{/if}
                  {:else}
                    <span>{text.fromFile}</span>
                  {/if}
                </span>
                <Icon name="right" />
              </button>
              {#if isOpen && camera.opened}
                <button class="plain" onclick={() => camera.downloadBackup(backup)}>{text.downloadBackup}</button>
                {const isNeeded = $derived(camera.isNeeded(backup))}
                <button class="plain" disabled={camera.busy || isNeeded} onclick={() => removeBackup(backup)}>
                  {text.removeBackup}
                </button>
                {#if isNeeded}<p>{text.backupInUse}</p>{/if}
                {const { number: at, settings } = $derived(camera.opened)}
                {const unwritable = $derived(camera.unwritableIn(backup, at))}
                <div class="back">
                  <select
                    aria-label={text.restoreSlot}
                    value={at}
                    onchange={(event) => openBackup(backup, Number(event.currentTarget.value))}
                  >
                    {#each backup.slots as { number, name: saved } (number)}
                      <option value={number}>{c(number)} {saved || text.noName}</option>
                    {/each}
                  </select>
                  <div class="saved">
                    <span class="small"><Thumb entry={photos.current} {settings} /></span>
                    <span>{t.sims[settings.sim]}</span>
                  </div>
                  <button
                    class="plain"
                    aria-describedby="taken-{backup.id}"
                    disabled={!canRestore || !camera.isChecked || unwritable.length > 0 || camera.isUnfinished(at)}
                    onclick={() => camera.restore(at, backup.id)}
                  >
                    {text.restoreFrom(c(at))}
                  </button>
                  {#if !camera.busy && unwritable.length === 0}
                    {#if !canRestore}
                      <p>{camera.simulated ? text.restoreNeedsPractice(text.simulate) : text.restoreNeedsCamera}</p>
                    {:else if camera.isUnfinished(at)}
                      <p>{decideFirst(at)}</p>
                    {:else if !camera.isChecked}
                      <p>{camera.hasStrayed ? strayed : text.restoreNeedsTest}</p>
                    {/if}
                  {/if}
                  {#if unwritable.length > 0}
                    <p>
                      {unwritable.some((prop) => prop !== "dr")
                        ? text.unwritableValues(c(at), props(unwritable))
                        : text.unwritableDr(c(at))}
                    </p>
                    <button class="plain" onclick={() => camera.takeFrom(backup.id, at)}>{text.take(c(at))}</button>
                  {/if}
                  {#if canRestore && camera.losesDr(backup, at)}<p>{text.losesDr(c(at))}</p>{/if}
                </div>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </div>
  </div>
</section>

<style>
  .panel {
    display: grid;
    grid-template: auto auto auto minmax(0, 1fr) / minmax(0, 1fr);
    min-height: 0;
    background: var(--paper);
    border-left: 1px solid var(--line);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 12px 8px 18px;
  }
  h2 {
    font-size: 17px;
  }
  .about {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 4px 12px;
    align-items: center;
    padding: 0 18px 12px;
    font-size: 12px;
  }
  .about .hint {
    grid-column: 1 / -1;
  }
  .dock {
    grid-row: 3;
    max-height: 60vh;
    padding: 0 18px;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  .dock:empty {
    display: none;
  }
  /* 問題の知らせは長い。戻すボタンが枠に隠れないように、欄全体を 1 つのスクロールにする */
  .panel:has(.dock > .message:not(.done)) {
    display: block;
    overflow-y: auto;
    scrollbar-width: thin;
  }
  .panel:has(.dock > .message:not(.done)) > .dock,
  .panel:has(.dock > .message:not(.done)) > .body {
    max-height: none;
    overflow: visible;
  }
  .panel:has(.dock > .message:not(.done)) > header {
    position: sticky;
    top: 0;
    z-index: 2;
    background: var(--paper);
  }
  .body {
    grid-row: 4;
    padding: 4px 18px 20px;
    border-top: 1px solid var(--line);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    scrollbar-color: var(--track) transparent;
  }
  .hint {
    color: var(--quiet);
    font-size: 12px;
  }
  .bad {
    color: var(--ink);
    font-weight: 600;
  }
  .message {
    position: relative;
    display: grid;
    gap: 6px;
    justify-items: start;
    padding: 14px 16px 14px 40px;
    margin: 2px 0 14px;
    border: 2px solid var(--ink);
    border-radius: var(--round);
  }
  /* うまくいった知らせは、問題の知らせより控えめにする */
  .message.done {
    background: var(--back);
    border-color: transparent;
  }
  .message:not(.done) {
    scroll-margin-top: 54px;
  }
  /* 狭い枠では、文節で折り返すと行が短くなりすぎる */
  :is(p, li) {
    text-wrap: wrap;
    word-break: normal;
  }
  .message h3 {
    position: relative;
  }
  .message h3 :global(svg) {
    position: absolute;
    top: 2px;
    left: -25px;
  }
  .message h3 {
    padding-right: 22px;
  }
  .dismiss {
    position: absolute;
    top: 6px;
    right: 6px;
  }
  .message .plain {
    margin-top: 4px;
    white-space: normal;
  }
  .steps {
    margin: 4px 0 18px;
    counter-reset: step;
  }
  .steps li {
    position: relative;
    padding: 8px 0 8px 26px;
    counter-increment: step;
  }
  .message .steps {
    margin: 0;
  }
  .message .steps li {
    padding: 2px 0 2px 18px;
  }
  .steps li::before {
    content: counter(step);
    position: absolute;
    left: 2px;
    font-weight: 600;
  }
  .body > .primary,
  .rehearse {
    width: 100%;
  }
  .rehearse {
    margin-top: 8px;
  }
  .status {
    display: grid;
    gap: 4px;
    margin: 4px 0 10px;
  }
  p.status {
    font-weight: 500;
  }
  .caution {
    position: relative;
    padding-left: 26px;
    margin-bottom: 16px;
  }
  .caution :global(svg) {
    position: absolute;
    top: 2px;
    left: 0;
  }
  .meter {
    display: flex;
    gap: 2px;
    margin: 6px 0 4px;
  }
  .meter i {
    flex: 1;
    height: 4px;
    background: var(--line);
  }
  .meter .done {
    background: var(--ink);
  }
  .small {
    flex: none;
    width: 60px;
    height: 40px;
  }
  .recipe {
    display: flex;
    gap: 12px;
    align-items: center;
    padding: 2px 0 10px;
    font-weight: 600;
  }
  .recipe .quiet {
    display: block;
    font-size: 12px;
    font-weight: 400;
  }
  .slots > li {
    border-top: 1px solid var(--line);
  }
  .slots > li {
    scroll-margin: 12px 0;
  }
  .slots > li:last-child {
    border-bottom: 1px solid var(--line);
  }
  .slots > li > button {
    display: flex;
    gap: 12px;
    align-items: center;
    width: calc(100% + 36px);
    padding: 7px 18px;
    margin: 0 -18px;
  }
  .slots > li > button:not(:disabled):hover,
  .slots .on {
    background: var(--back);
  }
  .slots > li > button:focus-visible {
    outline-offset: -3px;
  }
  .pick {
    margin-top: 10px;
  }
  .pick-hint {
    margin: 2px 0 8px;
  }
  .slots :global(svg) {
    color: var(--quiet);
    transition: rotate 0.2s var(--ease);
  }
  .slots .on :global(svg) {
    rotate: 90deg;
  }
  .slots b {
    width: 20px;
    font-weight: 600;
  }
  .what {
    flex: 1;
  }
  .what,
  .what span {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .what span {
    color: var(--quiet);
    font-size: 12px;
  }
  .what .name {
    color: var(--ink);
    font-size: 13px;
    font-weight: 500;
  }
  .ranges {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
  }
  .renaming {
    display: grid;
    gap: 8px;
  }
  .tested {
    display: flex;
    gap: 6px;
    align-items: center;
    font-weight: 600;
  }
  .put {
    display: grid;
    gap: 8px;
    padding: 12px 0 18px;
  }
  label span {
    display: block;
    margin-bottom: 4px;
    font-size: 12px;
  }
  label input {
    width: 100%;
    height: 34px;
    padding: 0 10px;
    background: var(--paper);
    border: 1px solid #8a8a8a;
    border-radius: var(--round);
  }
  .develop,
  .backups {
    display: grid;
    gap: 8px;
    justify-items: start;
    margin-top: 20px;
  }
  .develop p,
  .backups p {
    color: var(--quiet);
    font-size: 12px;
  }
  .backups h3,
  .backups h3 button,
  .backups ul {
    width: 100%;
  }
  .backups h3 button {
    display: flex;
    gap: 6px;
    align-items: center;
    font-weight: 600;
  }
  .backups h3 span {
    margin-left: auto;
    color: var(--quiet);
    font-weight: 400;
  }
  .backups h3 button :global(svg) {
    transition: rotate 0.2s var(--ease);
  }
  .backups h3 [aria-expanded="true"] :global(svg) {
    rotate: 90deg;
  }
  .backups li {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 10px 0;
    border-top: 1px solid var(--line);
  }
  .which {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    color: var(--quiet);
    font-size: 12px;
    text-align: left;
  }
  .which :global(svg) {
    flex: none;
    color: var(--ink);
    transition: rotate 0.2s var(--ease);
  }
  .which[aria-expanded="true"] :global(svg) {
    rotate: 90deg;
  }
  .backups li p,
  .back {
    width: 100%;
  }
  .back {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
  }
  /* 25文字までの登録名を、途中で切らずに見せる */
  .back select {
    width: 100%;
    height: 34px;
  }
  .saved {
    display: flex;
    gap: 12px;
    align-items: center;
    width: 100%;
    font-size: 12px;
  }
  .which span span {
    display: block;
  }
  time {
    color: var(--ink);
  }
</style>
