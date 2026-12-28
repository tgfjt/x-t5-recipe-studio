/** 並んだものの中で選びかえたとき、見える位置まで送る。中にフォーカスがあれば、選んだものへ移す */
export function follow(list: HTMLElement): void {
  const current = list.querySelector<HTMLElement>("[aria-current=true]");
  if (!current) {
    return;
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // 並びの中だけを動かす。scrollIntoView は、狭い画面でページごと動かしてしまう
  const [box, item] = [list.getBoundingClientRect(), current.getBoundingClientRect()];
  const gap = 24;
  const need = (from: number, to: number, start: number, end: number) =>
    from < start + gap ? from - start - gap : to > end - gap ? to - end + gap : 0;
  list.scrollBy({
    left: need(item.left, item.right, box.left, box.right),
    top: need(item.top, item.bottom, box.top, box.bottom),
    behavior: still ? "auto" : "smooth",
  });
  if (list.contains(document.activeElement)) {
    current.focus({ preventScroll: true });
  }
}
