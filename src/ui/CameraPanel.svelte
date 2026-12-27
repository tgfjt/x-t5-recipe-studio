<script lang="ts">
  import { tick } from "svelte";
  import { CAMERA_NAME_MAX, READ_ONLY_PROPS, SLOT_COUNT, isCameraName } from "../camera/properties.ts";
  import { camera, suggestCameraName } from "../store/camera.svelte.ts";
  import type { SlotView } from "../store/camera.svelte.ts";
  import type { StoredBackup } from "../store/db.ts";
  import { isInactive } from "../recipe/settings.ts";
  import type { Settings } from "../recipe/settings.ts";
  import { valueText } from "../recipe/strip.ts";
  import { photos } from "../store/photos.svelte.ts";
  import { recipes } from "../store/recipes.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import { SUPPORTED_MODEL } from "../camera/camera.ts";
  import { chooseFiles } from "./files.ts";
  import Icon from "./Icon.svelte";
  import Thumb from "./Thumb.svelte";
  import { isSave } from "./keys.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const text = $derived(t.camera);
  const { phase, info, slot, result, problem, progress } = $derived(camera);
  const c = (number: number) => `C${number}`;
  const separator = $derived(i18n.lang === "ja" ? "、" : ", ");
  const props = (names: ReadonlyArray<keyof typeof text.props>) =>
    names.map((name) => text.props[name]).join(separator);

  let typed: string | null = $state(null);
  const suggested = $derived(
    suggestCameraName(recipes.name, recipes.draft.source, recipes.draft.name !== null, recipes.settings),
  );
  const name = $derived(typed ?? suggested);
  $effect(() => {
    void recipes.draft.source;
    typed = null;
  });
  const nameOk = $derived(isCameraName(name) && name.trim() !== "");
  const canRestore = $derived(info?.supported === true && phase === "ready");
  const isTinted = ({ monoWarm, monoMagenta }: Settings) => monoWarm !== 0 || monoMagenta !== 0;
  /** レシピのモノクロームカラーが、登録に入っている値と違う */
  const tintDiffers = (item: SlotView) =>
    !isInactive(recipes.settings, "monoWarm") &&
    (isInactive(item.settings, "monoWarm")
      ? isTinted(recipes.settings)
      : recipes.settings.monoWarm !== item.settings.monoWarm ||
        recipes.settings.monoMagenta !== item.settings.monoMagenta);
  // 途中で止まった知らせと照合の結果は、元に戻す操作を自分で持つ
  const pending = $derived(
    camera.pending.filter(
      ({ slot: number }) => result?.slot !== number || (result.kind !== "interrupted" && result.kind !== "mismatch"),
    ),
  );
  const sendable = $derived(recipes.settings.dr !== "auto" || recipes.settings.priority !== "off");
  const isXt5Raf = $derived(photos.current.kind === "raf" && photos.current.model === SUPPORTED_MODEL);

  function select(item: SlotView): void {
    camera.developed = null;
    camera.selected = camera.selected === item.number ? null : item.number;
  }
  function develop(): void {
    camera.selected = null;
    camera.developed = null;
    void camera.develop(photos.current, recipes.settings);
  }
  async function removeBackup(backup: StoredBackup): Promise<void> {
    await camera.removeBackup(backup);
    await tick();
    panel.querySelector<HTMLElement>(".backups h3 button")?.focus();
  }
  const writingText = $derived(
    progress.done < SLOT_COUNT
      ? text.backingUp
      : progress.done <= SLOT_COUNT
        ? text.writing(c(camera.target ?? 0))
        : text.verifying,
  );
  /** 一覧の下のほうで操作していても、結果が見えるようにする */
  const show = (message: HTMLElement) => message.scrollIntoView({ block: "nearest" });
  let panel: HTMLElement;
  // 接続や書きこみの間に、押したボタンが消える。キーボードの操作を、次に使う場所へ移す
  $effect(() => {
    void camera.isChecked;
    if (camera.busy) {
      return;
    }
    const next = !result ? ".slots button, .body > .solid" : result.kind === "checked" ? ".put .solid" : ".message";
    void tick().then(() => {
      if (ui.byKeyboard && document.activeElement === document.body) {
        panel.querySelector<HTMLElement>(next)?.focus();
      }
    });
  });
  let showBackups = $state(false);
</script>

{#snippet meter(done: number, total: number)}
  <div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax={total} aria-valuenow={done}>
    {#each { length: total } as _, i (i)}<i class={{ done: i < done }}></i>{/each}
  </div>
{/snippet}

<section class="panel" aria-label={text.title} bind:this={panel}>
  <header>
    <h2>{info ? info.model : text.title}</h2>
    <button aria-label={text.close} title={text.close} onclick={() => ui.toggleCamera()}><Icon name="close" /></button>
  </header>

  {#if info}
    <p class="sub">
      <span>{camera.simulated ? text.simulated : text.firmware(info.firmware)}</span>
      <button class="line" disabled={camera.busy} onclick={() => camera.disconnect()}>{text.disconnect}</button>
    </p>
    {#if camera.simulated}<p class="hint">{text.simulatedNote}</p>{/if}
  {/if}

  <div class="body">
    {#if problem}
      <div class="message" role="alert" tabindex="-1" {@attach show}>
        <h3>{text.problems[problem].title}</h3>
        <p>{text.problems[problem].body}</p>
      </div>
    {/if}

    {#if result}
      {#key result}
        {const at = $derived(c(result.slot))}
        <div class="message" role="alert" tabindex="-1" {@attach show}>
          {#if result.kind === "written"}
            <h3>{text.written(at)}</h3>
            <p>{text.writtenBody}</p>
          {:else if result.kind === "renamed"}
            <h3>{text.renamed(at)}</h3>
            <p>{text.writtenBody}</p>
          {:else if result.kind === "restored"}
            <h3>{text.restored(at)}</h3>
            <p>{text.writtenBody}</p>
          {:else if result.kind === "checked"}
            <h3>{text.firstDone}</h3>
          {:else if result.kind === "mismatch"}
            {const cannot = $derived(result.props.filter((prop) => prop !== "name" && READ_ONLY_PROPS.has(prop)))}
            <h3>{result.props.length > 0 ? text.mismatch(at) : text.mismatchOthers}</h3>
            {#if result.props.length > 0}<p>{text.mismatchBody(props(result.props))}</p>{/if}
            {#if cannot.length > 0}<p>{text.mismatchOnCamera(props(cannot))}</p>{/if}
            {#if result.others.length > 0}<p>{text.mismatchElsewhere(result.others.map(c).join(separator))}</p>{/if}
          {:else if result.kind === "interrupted"}
            <h3>{text.interrupted(at)}</h3>
            <p>{text.problems[result.problem].title}{i18n.lang === "ja" ? "。" : ". "}{text.interruptedBody(at)}</p>
            <p>{info ? text.restoreNow : text.restoreLater}</p>
          {:else if result.kind === "locked"}
            <h3>{text.problems.forbidden.title}</h3>
            <p>
              {result.props.length === 1 && result.props[0] === "dr"
                ? text.drLocked(at)
                : text.locked(at, props(result.props))}
            </p>
          {:else if result.kind === "unwritable"}
            <h3>{text.notRestored(at)}</h3>
            <p>{text.unwritableName(result.name)}</p>
          {/if}
          {#if canRestore && "backupId" in result && result.kind !== "restored" && result.kind !== "checked"}
            {const { slot: number, backupId } = $derived(result)}
            <button class="line" disabled={camera.busy} onclick={() => camera.restore(number, backupId)}>
              {text.restore(at)}
            </button>
          {/if}
        </div>
      {/key}
    {/if}
    {#each phase === "writing" ? [] : pending as { slot: number, backupId } (number)}
      {const saved = $derived(camera.backups.find(({ id }) => id === backupId))}
      <div class="message" role="alert">
        <h3>{text.pending(c(number))}</h3>
        {#if saved}
          <p>{(canRestore ? text.pendingBody : text.pendingLater)(i18n.date(saved.takenAt))}</p>
        {/if}
        {#if saved && canRestore}
          <button class="line" disabled={camera.busy} onclick={() => camera.restore(number, backupId)}>
            {text.restore(c(number))}
          </button>
        {/if}
        {#if canRestore && camera.looksDifferent(backupId, number)}<p>{text.otherCamera}</p>{/if}
        <button class="line" disabled={camera.busy} onclick={() => camera.ignorePending(number)}>{text.ignore}</button>
      </div>
    {/each}

    {#if phase === "idle"}
      {#if camera.available}
        <ol class="steps">
          {#each text.steps as step, i (i)}<li>{step}</li>{/each}
        </ol>
        <button class="solid" onclick={() => camera.connect(false)}>
          {problem || result ? text.reconnect : text.connect}
        </button>
      {:else if !problem}
        <div class="message">
          <h3>{text.problems["no-webusb"].title}</h3>
          <p>{text.problems["no-webusb"].body}</p>
        </div>
      {/if}
      <button class="line rehearse" onclick={() => camera.connect(true)}>{text.simulate}</button>
    {:else if phase === "choosing" || phase === "connecting"}
      <p class="status" role="status">{phase === "choosing" ? text.waiting : text.connecting}</p>
    {:else if phase === "reading"}
      <p class="status" role="status">{text.reading(progress.done, progress.total)}</p>
      {@render meter(progress.done, progress.total)}
    {:else if info && !info.supported}
      <div class="message">
        <h3>{text.unsupported(info.model)}</h3>
        <p>{text.unsupportedBody}</p>
      </div>
    {:else}
      {#if phase === "writing"}
        <p class="status" role="status">{writingText}</p>
        {@render meter(progress.done, progress.total)}
      {/if}
      <ol class="slots" aria-label={text.slots}>
        {#each camera.slots as item (item.number)}
          {const on = $derived(item.number === camera.selected)}
          <li>
            <button class={{ on }} aria-expanded={on} disabled={camera.busy} onclick={() => select(item)}>
              <b>{c(item.number)}</b>
              <span class="print"><Thumb entry={photos.current} settings={[item.settings]} /></span>
              <span class="what">
                <span class="name">{item.name || text.noName}</span>
                <span>{t.sims[item.settings.sim]}</span>
              </span>
            </button>
            {#if on && phase === "ready"}
              <div class="put">
                {#if item.unknown.length > 0}<p class="hint">{text.unknownValues(props(item.unknown))}</p>{/if}
                {#if !camera.isChecked}
                  <h3>{text.firstTitle}</h3>
                  <p>{text.firstBody(c(item.number))}</p>
                  <button class="solid" onclick={() => camera.check(item)}>{text.firstDo}</button>
                {:else}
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
                  <p class={["hint", { bad: !nameOk }]} id="name-hint">{text.nameHint}</p>
                  {#if !sendable}<p class="hint bad">{text.drAuto}</p>{/if}
                  {#if tintDiffers(item)}
                    <p class="hint">{text.tintNotSent(valueText("tint", recipes.settings, t))}</p>
                  {/if}
                  {#if item.settings.priority !== "off"}<p class="hint">{text.hiddenDr(c(item.number))}</p>{/if}
                  {#if recipes.settings.wb.startsWith("custom")}<p class="hint">{text.customWb}</p>{/if}
                  <button
                    class="solid"
                    disabled={!nameOk || !sendable}
                    onclick={() => camera.put(item.number, name.trim(), recipes.settings)}
                  >
                    {text.put(c(item.number))}
                  </button>
                  <button
                    class="line"
                    disabled={!nameOk || name.trim() === item.name}
                    onclick={() => camera.rename(item, name.trim())}
                  >
                    {text.rename}
                  </button>
                {/if}
                <button class="line" onclick={() => camera.take(item)}>{text.take}</button>
              </div>
            {/if}
          </li>
        {/each}
      </ol>

      <div class="develop">
        <h3>{text.develop}</h3>
        {#if phase === "developing"}
          <p role="status">{text.developStages[camera.stage ?? "sending"]}</p>
        {:else}
          <p>{isXt5Raf ? text.developHint : text.developNeedsRaf}</p>
          {#if camera.developed?.photo === photos.current.id && camera.developed.skipped.length > 0}
            <p class="hint">{text.developSkipped(props(camera.developed.skipped))}</p>
          {/if}
          <button class="line" disabled={!isXt5Raf || camera.busy} onclick={develop}>{text.develop}</button>
        {/if}
      </div>
    {/if}

    <div class="backups">
      <h3>
        <button aria-expanded={showBackups} onclick={() => (showBackups = !showBackups)}>
          {text.backups}<span>{camera.backups.length}</span>
        </button>
      </h3>
      {#if showBackups}
        <p>{camera.backups.length > 0 ? text.backupsHint : text.noBackups}</p>
        <button
          class="line"
          onclick={async () => {
            for (const file of await chooseFiles(".json,application/json")) await camera.loadBackup(file);
          }}
        >
          {text.loadBackup}
        </button>
        <ul>
          {#each camera.backups as backup (backup.id)}
            <li>
              <p>
                <time>{i18n.date(backup.takenAt)}</time>
                {#if backup.reason}
                  {const { kind, slot: at, name: next, half } = $derived(backup.reason)}
                  <span>{text.backupReasons[kind](c(at), next || text.noName)}</span>
                  {#if half}<span>{text.half(c(at))}</span>{/if}
                {:else}
                  <span>{text.fromFile}</span>
                {/if}
              </p>
              <button class="line" onclick={() => camera.downloadBackup(backup)}>{text.downloadBackup}</button>
              {#if !camera.isNeeded(backup)}
                <button class="line" disabled={camera.busy} onclick={() => removeBackup(backup)}>
                  {text.removeBackup}
                </button>
              {/if}
              {#if slot && phase === "ready" && camera.isChecked}
                <button class="line" onclick={() => camera.restore(slot.number, backup.id)}>
                  {text.restoreFrom(c(slot.number))}
                </button>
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
    grid-area: panel;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    font-size: 23px;
    line-height: 1.3;
  }
  header button {
    display: grid;
    place-content: center;
    width: 32px;
    height: 32px;
  }
  header button:hover {
    color: #fff;
  }
  .sub {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
  }
  .body {
    flex: 1;
    min-height: 0;
    padding: 6px 4px 12px;
    margin: 0 -4px;
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: none;
  }
  h3 {
    font-size: 14px;
  }
  .hint {
    font-size: 12px;
  }
  .bad {
    color: #fff;
  }
  .message {
    display: grid;
    gap: 6px;
    justify-items: start;
    padding: 14px 16px;
    margin-bottom: 16px;
    background: #fff;
  }
  .message .line {
    margin-top: 4px;
  }
  .steps {
    margin: 8px 0 18px;
    counter-reset: step;
  }
  .steps li {
    position: relative;
    padding: 10px 0 10px 28px;
    border-top: 1px solid var(--rule);
    counter-increment: step;
  }
  .steps li::before {
    content: counter(step);
    position: absolute;
    left: 0;
    color: #fff;
    font-size: 17px;
    line-height: 1.1;
  }
  .body > .solid {
    width: 100%;
  }
  .rehearse {
    margin-top: 12px;
  }
  .status {
    margin: 4px 0 8px;
    color: #fff;
    font-size: 14px;
  }
  .meter {
    display: flex;
    gap: 2px;
    margin-bottom: 16px;
  }
  .meter i {
    flex: 1;
    height: 8px;
    border: 1px solid #000;
  }
  .meter .done {
    background: #000;
  }
  .slots > li {
    border-top: 1px solid var(--rule);
  }
  .slots > li > button {
    display: grid;
    grid-template-columns: 28px 64px 1fr;
    gap: 10px;
    align-items: center;
    width: 100%;
    padding: 6px 0;
  }
  .slots > li > button:disabled {
    opacity: 1;
  }
  .slots b {
    font-size: 16px;
  }
  .print {
    height: 42px;
  }
  .what,
  .what span {
    display: block;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .what {
    font-size: 12px;
  }
  .what .name {
    font-size: 14px;
  }
  .slots .on b,
  .slots .on .name,
  .slots button:not(:disabled):hover .name {
    color: #fff;
  }
  .slots .on .print {
    outline: 2px solid #fff;
    outline-offset: 1px;
  }
  .put {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
    padding: 6px 0 16px;
  }
  .put > :not(.line) {
    grid-column: 1 / -1;
  }
  .put > .line:last-child:nth-child(even) {
    grid-column: auto;
  }
  label span {
    display: block;
    font-size: 12px;
  }
  label input {
    width: 100%;
    height: 32px;
    padding: 0 8px;
    font-size: 15px;
    background: #fff;
    border: 0;
  }
  .develop,
  .backups {
    display: grid;
    gap: 8px;
    justify-items: start;
    padding-top: 14px;
    margin-top: 14px;
    border-top: 1px solid var(--rule);
  }
  .develop p,
  .backups p {
    font-size: 12px;
  }
  .backups h3,
  .backups h3 button,
  .backups ul {
    width: 100%;
  }
  .backups h3 button {
    display: flex;
    justify-content: space-between;
  }
  .backups h3 button:hover {
    color: #fff;
  }
  .backups li {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 0;
    border-top: 1px solid var(--rule);
  }
  .backups li p span {
    display: block;
  }
  .backups li p {
    width: 100%;
  }
</style>
