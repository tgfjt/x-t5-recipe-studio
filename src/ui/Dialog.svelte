<script lang="ts">
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import { ui } from "./ui.svelte.ts";

  const t = $derived(i18n.t);
  const mac = navigator.userAgent.includes("Mac");
  const mod = mac ? "⌘" : "Ctrl+";
  const keys: Array<[keyof typeof t.keys.items, Array<string>]> = [
    ["views", ["1", "2", "3"]],
    ["photo", ["↑", "↓"]],
    ["recipe", ["←", "→"]],
    ["strip", ["T"]],
    ["recipes", ["R"]],
    ["bands", ["← →", "Enter", "Esc"]],
    ["compare", ["C"]],
    ["hold", ["Space"]],
    ["zoom", ["+", "−", "0", "9"]],
    ["only", ["F"]],
    ["save", [`${mod}S`]],
    ["undo", [`${mod}Z`, mac ? "⇧⌘Z" : "Ctrl+Y"]],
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
      <h2 id="dialog-title">{ui.dialog === "about" ? t.about.title : t.keys.title}</h2>
      <button aria-label={t.common.close} onclick={() => dialog.close()}><Icon name="close" /></button>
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
      <p>{t.about.privacy}</p>
      <p>{t.about.trademark}</p>
    {:else}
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
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: min(620px, 92vw);
    max-height: 88vh;
    padding: 0;
    color: #000;
    background: #fff;
    border: 0;
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 45%);
  }
  .sheet {
    padding: 26px 32px 30px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 14px;
  }
  h2 {
    font-size: 20px;
  }
  header button {
    display: grid;
    place-content: center;
    width: 32px;
    height: 32px;
    margin-right: -8px;
  }
  header button:hover {
    color: #fff;
    background: #000;
  }
  :focus-visible {
    outline-color: #000;
    box-shadow: none;
  }
  dl {
    border-bottom: 1px solid #000;
  }
  dl div {
    display: grid;
    gap: 4px 20px;
    padding: 9px 0;
    border-top: 1px solid #000;
  }
  .about div {
    grid-template-columns: 168px 1fr;
  }
  dt {
    font-weight: 700;
  }
  .keys div {
    grid-template-columns: 1fr auto;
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
    min-width: 24px;
    padding: 1px 6px;
    font: inherit;
    font-size: 12px;
    text-align: center;
    border: 1px solid #000;
  }
  p {
    margin-top: 12px;
    font-size: 12px;
  }
</style>
