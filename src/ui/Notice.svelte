<script lang="ts">
  import { notices } from "../store/notice.svelte.ts";
  import { i18n } from "../text/i18n.svelte.ts";
  import Icon from "./Icon.svelte";

  const notice = $derived(notices.current);
</script>

<div class="place" role="status" aria-live="polite">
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
        <p>{notice.text}</p>
        {#if notice.action}
          {const { label, run } = $derived(notice.action)}
          <button
            class="act"
            onclick={() => {
              // 閉じると notice が消えるので、先に取り出す
              const go = run;
              notices.close();
              go();
            }}
          >
            {label}
          </button>
        {/if}
        <button class="close" aria-label={i18n.t.common.dismiss} onclick={() => notices.close()}>
          <Icon name="close" />
        </button>
      </div>
    {/key}
  {/if}
</div>

<style>
  .place {
    position: fixed;
    /* レシピの列と目盛りの操作をふさがない高さ */
    bottom: 204px;
    left: 50%;
    z-index: 10;
    translate: -50% 0;
  }
  .notice {
    display: flex;
    gap: 18px;
    align-items: center;
    max-width: min(640px, 90vw);
    padding: 10px 8px 10px 18px;
    color: #fff;
    background: #000;
    animation: rise 0.22s var(--press);
  }
  .problem {
    color: #000;
    background: #fff;
    box-shadow: 0 0 0 1px #000;
  }
  .act {
    padding: 3px 12px;
    white-space: nowrap;
    border: 1px solid currentcolor;
  }
  .act:hover {
    color: #000;
    background: #fff;
  }
  .close {
    display: grid;
    place-content: center;
    width: 28px;
    height: 28px;
  }
  @keyframes rise {
    from {
      opacity: 0;
      transform: translateY(8px);
    }
  }
</style>
