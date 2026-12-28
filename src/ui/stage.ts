import type { Band, Developer, Finished, Photo, Rect } from "../engine/developer.ts";
import type { Look } from "../engine/look.ts";
import { Spring } from "./spring.ts";

export type Cell = Look | Finished;

export interface Layout {
  /** 写真が見えている四角（CSS ピクセル） */
  frame: Rect;
  /** 比べているときの境界線の位置 */
  line: number;
  /** 元の写真の 1 画素が、画面の何画素になっているか */
  scale: number;
}

export interface Tiles {
  cells: Array<Cell>;
  boxes: Array<Rect>;
  /** 写真の一部だけを大きく見せるときの、写真の中の位置。null なら全体 */
  at: [number, number] | null;
}

/** 画面の地の色（global.css の --back と同じ） */
export const BACK: number = 0xf4 / 255;
const MAX_ZOOM = 16;
/** 粒状やシャープネスを見せるときに、写真の 1 画素を画面の何画素にするか */
const CLOSE_UP = 2;

/** 写真の中の位置を、room の幅の窓が写真からはみ出さない範囲に収める */
function within(value: number, size: number, room: number): number {
  const half = Math.min(0.5, room / 2 / Math.max(1, size));
  return Math.min(1 - half, Math.max(half, value));
}

function between(a: Rect, b: Rect, t: number): Rect {
  const mix = (from: number, to: number) => from + (to - from) * t;
  return { x: mix(a.x, b.x), y: mix(a.y, b.y), width: mix(a.width, b.width), height: mix(a.height, b.height) };
}

type Mode =
  | { kind: "whole" }
  | { kind: "pair"; left: Cell; right: Cell | null; closing: boolean }
  /** lead は、開くときと閉じるときに 1 枚の写真とつながって見える枠 */
  | { kind: "tiles"; tiles: Tiles; lead: number; closing: boolean };

/** 写真を描く。1 枚、2 つに分けた比較、並べた比較の 3 通りがある */
export class Stage {
  onlayout: (layout: Layout) => void = () => undefined;
  readonly #developer: Developer;
  readonly #still: () => boolean;
  #photo: Photo | null = null;
  /** 元の写真の 1 画素が、手元の写真の何画素か */
  #detail = 1;
  #whole: Cell | null = null;
  #mode: Mode = { kind: "whole" };
  readonly #split = new Spring(0);
  /** 並べた枠の 1 つが、写真の全体まで広がっている度合い */
  readonly #grow = new Spring(0, 18);
  readonly #zoom = new Spring(0, 14);
  readonly #x = new Spring(0.5, 14);
  readonly #y = new Spring(0.5, 14);
  readonly #springs = [this.#split, this.#grow, this.#zoom, this.#x, this.#y];
  #width = 1;
  #height = 1;
  #ratio = 1;
  #frame = 0;
  #last = 0;

  constructor(developer: Developer, still: () => boolean) {
    this.#developer = developer;
    this.#still = still;
  }

  resize(width: number, height: number, ratio: number): void {
    this.#width = Math.max(1, width);
    this.#height = Math.max(1, height);
    this.#ratio = ratio;
    this.#developer.resize(Math.round(this.#width * ratio), Math.round(this.#height * ratio));
    this.draw();
  }

  setPhoto(photo: Photo | null, keepView: boolean, detail = 1): void {
    this.#photo = photo;
    this.#detail = detail;
    if (!keepView) {
      this.#x.jump(0.5);
      this.#y.jump(0.5);
      this.#zoom.jump(0);
    }
    this.wake();
  }

  setWhole(cell: Cell): void {
    this.#whole = cell;
    this.wake();
  }

  /** 1 つの設定の値を並べる。今の値の枠が、1 枚の写真から縮んで収まる */
  tiles(tiles: Tiles, lead: number): void {
    if (this.#mode.kind !== "tiles" || this.#mode.closing) {
      this.#grow.jump(1);
      this.#grow.target = 0;
    }
    this.#mode = { kind: "tiles", tiles, lead, closing: false };
    this.#settle();
  }

  /** 選んだ枠が、1 枚の写真に戻る */
  endTiles(lead: number): void {
    if (this.#mode.kind === "tiles") {
      this.#mode = { ...this.#mode, lead, closing: true };
      this.#grow.target = 1;
      this.#settle();
    }
  }

  /** right を渡さなければ、右には今の写真を出す */
  pair(left: Cell, right: Cell | null, at = 0.5): void {
    if (this.#mode.kind !== "pair") {
      this.#split.jump(0);
    }
    this.#mode = { kind: "pair", left, right, closing: false };
    this.#split.target = at;
    this.#settle();
  }

  endPair(): void {
    if (this.#mode.kind === "pair") {
      this.#mode = { ...this.#mode, closing: true };
      this.#split.target = 0;
      this.#settle();
    }
  }

  /** 境界線をポインターに合わせる。指に遅れないよう、ばねを通さない */
  drag(at: number): void {
    this.#split.jump(Math.min(1, Math.max(0, at)));
    this.wake();
  }

  get divider(): number {
    return this.#split.target;
  }

  #settle(): void {
    if (this.#still()) {
      for (const spring of this.#springs) {
        spring.jump(spring.target);
      }
    }
    this.wake();
  }

  // ── 拡大と移動

  /** 全体が入る倍率（写真の 1 画素が CSS の何ピクセルか） */
  #fit(): number {
    const photo = this.#photo;
    return photo ? Math.min(this.#width / photo.width, this.#height / photo.height) : 1;
  }

  /** 元の写真の 1 画素を画面の 1 画素で表す倍率（全体表示を 0 とした対数） */
  #actual(): number {
    return Math.max(0, Math.log(1 / this.#detail / this.#ratio / this.#fit()));
  }

  get isFit(): boolean {
    return this.#zoom.target < 0.001;
  }

  fit(): void {
    this.#zoom.target = 0;
    this.#x.target = 0.5;
    this.#y.target = 0.5;
    this.#settle();
  }

  actual(): void {
    this.#zoom.target = this.#actual();
    this.#clamp();
    this.#settle();
  }

  /** ボタンやキーでの拡大と縮小。100% をまたぐときは、そこで止める */
  step(factor: number): void {
    const actual = this.#actual();
    const before = this.#zoom.target;
    const after = before + Math.log(factor);
    if (actual > 0 && (before - actual) * (after - actual) < -1e-6) {
      this.actual();
    } else {
      this.zoomBy(factor);
    }
  }

  /** 位置 (x, y) の下にある絵柄を動かさずに拡大する */
  zoomBy(factor: number, x = this.#width / 2, y = this.#height / 2, direct = false): void {
    const photo = this.#photo;
    if (!photo) {
      return;
    }
    const before = Math.exp(this.#zoom.target) * this.#fit();
    const top = Math.log(MAX_ZOOM / this.#ratio / this.#fit());
    this.#zoom.target = Math.min(Math.max(top, 0), Math.max(0, this.#zoom.target + Math.log(factor)));
    const after = Math.exp(this.#zoom.target) * this.#fit();
    this.#x.target += ((x - this.#width / 2) / photo.width) * (1 / before - 1 / after);
    this.#y.target += ((y - this.#height / 2) / photo.height) * (1 / before - 1 / after);
    this.#clamp();
    if (direct) {
      for (const spring of [this.#zoom, this.#x, this.#y]) {
        spring.jump(spring.target);
      }
    }
    this.#settle();
  }

  panBy(dx: number, dy: number): void {
    const photo = this.#photo;
    if (!photo) {
      return;
    }
    const scale = Math.exp(this.#zoom.target) * this.#fit();
    this.#x.target -= dx / (photo.width * scale);
    this.#y.target -= dy / (photo.height * scale);
    this.#clamp();
    this.#x.jump(this.#x.target);
    this.#y.jump(this.#y.target);
    this.wake();
  }

  #clamp(): void {
    const photo = this.#photo;
    if (!photo) {
      return;
    }
    const scale = Math.exp(this.#zoom.target) * this.#fit();
    this.#x.target = within(this.#x.target, photo.width * scale, this.#width);
    this.#y.target = within(this.#y.target, photo.height * scale, this.#height);
  }

  // ── 描画

  layout(): Layout {
    const scale = Math.exp(this.#zoom.value) * this.#fit();
    const at = this.#place(scale);
    const x = Math.max(0, at.x);
    const y = Math.max(0, at.y);
    const frame = {
      x,
      y,
      width: Math.min(this.#width, at.x + at.width) - x,
      height: Math.min(this.#height, at.y + at.height) - y,
    };
    return { frame, line: x + frame.width * this.#split.value, scale: scale * this.#ratio * this.#detail };
  }

  #place(scale: number): Rect {
    const width = (this.#photo?.width ?? 0) * scale;
    const height = (this.#photo?.height ?? 0) * scale;
    return {
      x: this.#width / 2 - within(this.#x.value, width, this.#width) * width,
      y: this.#height / 2 - within(this.#y.value, height, this.#height) * height,
      width,
      height,
    };
  }

  wake(): void {
    if (this.#frame !== 0) {
      return;
    }
    this.#last = performance.now();
    this.#frame = requestAnimationFrame((time) => this.#tick(time));
  }

  #tick(time: number): void {
    this.#frame = 0;
    const seconds = Math.min(0.05, Math.max(0.001, (time - this.#last) / 1000));
    let moving = false;
    for (const spring of this.#springs) {
      if (spring.step(seconds)) {
        moving = true;
      }
    }
    if (!moving && this.#mode.kind !== "whole" && this.#mode.closing) {
      this.#mode = { kind: "whole" };
    }
    this.draw();
    if (moving) {
      this.#last = time;
      this.#frame = requestAnimationFrame((next) => this.#tick(next));
    }
  }

  draw(): void {
    const developer = this.#developer;
    const layout = this.layout();
    this.onlayout(layout);
    if (developer.lost) {
      return;
    }
    developer.clear([BACK, BACK, BACK]);
    const photo = this.#photo;
    const whole = this.#whole;
    if (photo && whole !== null) {
      developer.draw(photo, this.#bands(photo, whole, layout));
    }
  }

  #bands(photo: Photo, whole: Cell, { frame, line }: Layout): Array<Band> {
    const mode = this.#mode;
    const whither = this.#place(Math.exp(this.#zoom.value) * this.#fit());
    if (mode.kind === "tiles" && !(mode.closing && !mode.tiles.cells[mode.lead])) {
      const { cells, boxes, at } = mode.tiles;
      const grow = this.#grow.value;
      const bands = boxes.flatMap((box, i): Array<Band> => {
        const look = cells[i];
        if (!look) {
          return [];
        }
        const inside = this.#inside(photo, box, at);
        const isLead = i === mode.lead;
        if (mode.closing && !isLead) {
          return [];
        }
        const clip = isLead ? between(box, frame, grow) : box;
        const place = isLead ? between(inside, whither, grow) : inside;
        return [{ clip: this.#scaled(clip), photo: this.#scaled(place), look }];
      });
      // 広がる枠を、ほかの枠の手前に描く
      const [lead] = mode.closing ? [] : bands.splice(Math.max(0, mode.lead), 1);
      return lead ? [...bands, lead] : bands;
    }
    const place = this.#scaled(whither);
    if (mode.kind !== "pair") {
      return [{ clip: this.#scaled(frame), photo: place, look: whole }];
    }
    const width = line - frame.x;
    return [
      { clip: this.#scaled({ ...frame, width }), photo: place, look: mode.left },
      {
        clip: this.#scaled({ ...frame, x: line, width: frame.width - width }),
        photo: place,
        look: (!mode.closing && mode.right) || whole,
      },
    ];
  }

  /** 並べた枠の 1 つに写真を置く */
  #inside(photo: Photo, box: Rect, at: [number, number] | null): Rect {
    if (!at) {
      return box;
    }
    const width = (photo.width * CLOSE_UP) / this.#ratio;
    const height = (photo.height * CLOSE_UP) / this.#ratio;
    return {
      x: box.x + box.width / 2 - within(at[0], width, box.width) * width,
      y: box.y + box.height / 2 - within(at[1], height, box.height) * height,
      width,
      height,
    };
  }

  #scaled({ x, y, width, height }: Rect): Rect {
    const k = this.#ratio;
    return { x: x * k, y: y * k, width: width * k, height: height * k };
  }

  dispose(): void {
    cancelAnimationFrame(this.#frame);
  }
}
