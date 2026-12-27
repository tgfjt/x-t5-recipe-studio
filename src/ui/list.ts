/** 並んだものの中で選びかえたとき、見える位置まで送る。中にフォーカスがあれば、選んだものへ移す */
export function follow(list: HTMLElement): void {
  const current = list.querySelector<HTMLElement>("[aria-current=true]");
  if (!current) {
    return;
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  current.scrollIntoView({ inline: "nearest", block: "nearest", behavior: still ? "auto" : "smooth" });
  if (list.contains(document.activeElement)) {
    current.focus({ preventScroll: true });
  }
}
