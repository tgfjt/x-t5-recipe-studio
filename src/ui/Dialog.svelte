<script lang="ts">
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import { KEY_NAMES } from "./keys.ts";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const keys: Array<[keyof typeof t.keys.items, Array<string>]> = [
    ["views", ["1", "2", "3"]],
    ["photo", ["↑", "↓"]],
    ["recipe", ["←", "→"]],
    ["sims", ["T"]],
    ["compare", ["C"]],
    ["hold", ["Space"]],
    ["zoom", ["+", "−", "0", "9"]],
    ["only", ["F"]],
    ["save", [KEY_NAMES.save]],
    ["undo", [KEY_NAMES.undo, KEY_NAMES.redo]],
    ["search", ["/"]],
    ["help", ["?"]],
  ];

  let dialog: HTMLDialogElement;
  $effect(() => {
    if (ui.dialog) {
      dialog.showModal();
    } else {
      dialog.close();
    }
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
<dialog
  bind:this={dialog}
  aria-labelledby="dialog-title"
  onclose={() => (ui.dialog = null)}
  onclick={(event) => event.target === dialog && dialog.close()}
>
  <div class="sheet">
    <header>
      <h2 id="dialog-title">{ui.dialog === "about" ? t.about.title : t.app.help}</h2>
      <button class="icon" aria-label={t.common.close} onclick={() => dialog.close()}><Icon name="close" /></button>
    </header>
    {#if ui.dialog === "about"}
      <dl class="about">
        {#each t.about.items as item (item.name)}
          <div>
            <dt>{item.name}</dt>
            <dd>{item.body}</dd>
          </div>
        {/each}
      </dl>
    {:else}
      <h3>{t.keys.title}</h3>
      <dl class="keys">
        {#each keys as [name, combo] (name)}
          <div>
            <dt>{t.keys.items[name]}</dt>
            <dd>
              {#each combo as item (item)}<kbd>{item}</kbd>{/each}
            </dd>
          </div>
        {/each}
      </dl>
      <h3>{t.app.about}</h3>
      <p>{t.about.privacy}</p>
      <p>{t.about.credit}</p>
      <p>{t.about.trademark}</p>
      <p><a href="{import.meta.env.BASE_URL}licenses.txt" target="_blank">{t.about.licenses}</a></p>
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: min(680px, 92vw);
    max-height: 88vh;
    padding: 0;
    color: var(--ink);
    background: var(--paper);
    border: 0;
    border-radius: 14px;
    box-shadow: 0 20px 70px rgb(0 0 0 / 30%);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 30%);
  }
  .sheet {
    padding: 24px 30px 28px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }
  h2 {
    font-size: 18px;
  }
  header button {
    margin-right: -8px;
  }
  dl div {
    display: grid;
    gap: 4px 20px;
    padding: 10px 0;
    border-top: 1px solid var(--line);
  }
  .about div {
    grid-template-columns: 200px 1fr;
  }
  dt {
    font-weight: 600;
  }
  .keys div {
    grid-template-columns: 1fr auto;
    align-items: center;
    padding: 6px 0;
  }
  .keys dt {
    font-weight: 400;
  }
  .keys dd {
    display: flex;
    gap: 5px;
  }
  kbd {
    min-width: 26px;
    padding: 2px 7px;
    font: inherit;
    font-size: 12px;
    text-align: center;
    background: var(--fill);
    border-radius: 5px;
  }
  h3 {
    padding: 10px 0 6px;
  }
  dl + h3 {
    padding: 18px 0 0;
  }
  a {
    color: inherit;
    text-underline-offset: 3px;
  }
  p {
    margin-top: 6px;
    color: var(--quiet);
    font-size: 12px;
  }
</style>
