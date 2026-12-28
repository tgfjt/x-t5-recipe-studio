const USABLE =
  ":is(button, select, input, a[href], [tabindex='0']):not(:disabled, [aria-disabled='true'], [tabindex='-1'])";
/** 知らせは操作が終わると消えるので、戻す先には数えない */
const PASSING = ".place";

const usableIn = (box: HTMLElement): HTMLElement | undefined =>
  [".status[tabindex]", '[aria-current="true"]', ".message[tabindex]", ".slots button", USABLE]
    .flatMap((selector) => [...box.querySelectorAll<HTMLElement>(selector)])
    .find((item) => !item.matches(":disabled") && item.checkVisibility() && !item.closest(PASSING));

/**
 * 押したボタンが画面から消えたとき、キーボードの操作がページの先頭に戻らないように、
 * もとの場所にいちばん近い、残っているものへフォーカスを移す
 */
export function keepFocus(): () => void {
  let focused: HTMLElement | null = null;
  /** フォーカスのあった要素と、それを囲む要素。内側から順に並べる */
  let path: ReadonlyArray<HTMLElement> = [];

  const enter = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement)) {
      return;
    }
    focused = target;
    if (!target.closest(PASSING)) {
      path = [target];
      for (let up = target.parentElement; up && up !== document.body; up = up.parentElement) {
        path = [...path, up];
      }
    }
  };
  /** 何もない所を押して外したフォーカスは、戻さない */
  const leave = ({ target, relatedTarget }: FocusEvent) => {
    if (relatedTarget === null) {
      queueMicrotask(() => {
        if (focused === target && focused?.isConnected) {
          focused = null;
        }
      });
    }
  };
  const recover = () => {
    if (!focused || focused.isConnected || document.activeElement !== document.body) {
      return;
    }
    focused = null;
    const [own, ...around] = path;
    if (own?.isConnected && own.matches(USABLE) && own.checkVisibility()) {
      own.focus({ preventScroll: true });
      return;
    }
    const boxes = [
      ...around.filter((box) => box.isConnected && !box.querySelector("main > section")),
      document.querySelector<HTMLElement>("main > section"),
    ];
    for (const box of boxes) {
      const next = box && usableIn(box);
      if (next) {
        next.focus({ preventScroll: true });
        return;
      }
    }
  };
  // それぞれの画面が、移す先を自分で決めていることがある。それを待ってから確かめる
  const observer = new MutationObserver(() => focused && !focused.isConnected && setTimeout(recover, 30));
  observer.observe(document.body, { childList: true, subtree: true });
  addEventListener("focusin", enter);
  addEventListener("focusout", leave);
  return () => {
    observer.disconnect();
    removeEventListener("focusin", enter);
    removeEventListener("focusout", leave);
  };
}
