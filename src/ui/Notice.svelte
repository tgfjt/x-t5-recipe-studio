<script lang="ts">
  import { notices } from "../store/notice.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";
  import { ui } from "./ui.svelte.ts";

  const notice = $derived(notices.current);
</script>

<div class={["place", { beside: ui.view === "edit" && !ui.onlyPhoto }]} role="status" aria-live="polite">
  {#if notice}
    {#key notice.id}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class={["notice", { problem: notice.kind === "problem" }]}
        onpointerenter={() => notices.hold(true)}
        onpointerleave={() => notices.hold(false)}
        onfocusin={() => notices.hold(true)}
        onfocusout={() => notices.hold(false)}
      >
        <p>{notice.text()}</p>
        {#if notice.action}
          <button class="act" onclick={() => notices.act()}>{notice.action.label()}</button>
        {/if}
        <button class="icon close" aria-label={i18n.t.common.dismiss} onclick={() => notices.close()}>
          <Icon name="close" />
        </button>
      </div>
    {/key}
  {/if}
</div>

<style>
  .place {
    position: fixed;
    /* レシピの列をふさがない高さ */
    bottom: 156px;
    left: 50%;
    z-index: 10;
    translate: -50% 0;
  }
  /* 右の欄に重ねず、写真の上に出す */
  @media (width >= 960px) {
    .beside {
      --panel: 340px;
      left: calc((100% - var(--panel)) / 2);
    }
  }
  .notice {
    display: flex;
    gap: 14px;
    align-items: center;
    width: max-content;
    max-width: min(640px, 100vw - var(--panel, 0px) - 40px);
    padding: 8px 8px 8px 18px;
    color: #fff;
    background: var(--ink);
    border-radius: 10px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 25%);
    animation: rise 0.22s var(--ease);
  }
  .problem {
    color: var(--ink);
    background: var(--paper);
    border: 2px solid var(--ink);
  }
  .act {
    padding: 4px 13px;
    color: var(--ink);
    font-weight: 500;
    white-space: nowrap;
    background: #fff;
    border-radius: 6px;
  }
  .notice p {
    white-space: pre-line;
  }
  .problem .act {
    color: #fff;
    background: var(--ink);
  }
  .problem .act:hover {
    background: #444;
  }
  .act:hover {
    background: #dcdcdc;
  }
  .notice:not(.problem) .close:hover {
    background: #444;
  }
  .notice :focus-visible {
    outline-color: currentcolor;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
