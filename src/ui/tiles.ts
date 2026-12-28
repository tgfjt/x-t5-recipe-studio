import type { Rect } from "../engine/developer.ts";

const GAP = 14;
const EDGE = 5;
/** 枠の下に置く名前の高さ */
export const CAPTION = 26;
/** 名前を 2 行まで出すときの高さ */
export const CAPTION_TWO = 42;

/** 同じ大きさの枠を、部屋に全部入るいちばん大きな寸法で並べる。columns を渡すと、列の数を変えない */
export function arrange(
  count: number,
  ratio: number,
  room: { width: number; height: number },
  columns: number | null,
  caption = CAPTION,
): Array<Rect> {
  // 選んでいる枠の線が、部屋の端で切れないようにする
  const inner = { width: room.width - EDGE * 2, height: room.height - EDGE * 2 };
  const sized = (across: number) => {
    const down = Math.ceil(count / across);
    const width = Math.min(
      (inner.width - GAP * (across - 1)) / across,
      ((inner.height - GAP * (down - 1)) / down - caption) * ratio,
    );
    return { across, down, width: Math.max(0, width) };
  };
  const candidates = columns === null ? Array.from({ length: count }, (_, i) => sized(i + 1)) : [sized(columns)];
  const { across, down, width } = candidates.reduce((best, item) => (item.width > best.width ? item : best));
  const height = width / ratio;
  const left = (room.width - width * across - GAP * (across - 1)) / 2;
  const top = (room.height - (height + caption) * down - GAP * (down - 1)) / 2;
  return Array.from({ length: count }, (_, i) => ({
    x: left + (i % across) * (width + GAP),
    y: top + Math.floor(i / across) * (height + CAPTION + GAP),
    width,
    height,
  }));
}
