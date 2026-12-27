import type { Band, Developer, Photo, Rect } from "../engine/developer.ts";
import type { Look } from "../engine/look.ts";
import { Spring } from "./spring.ts";

export type Cell = Look | "original";

export interface Layout {
  /** 写真が見えている四角（CSS ピクセル） */
  frame: Rect;
  /** 帯の境目。左端から右端まで */
  columns: Array<number>;
  rows: Array<number>;
  /** 写真の 1 画素が、画面の何画素になっているか */
  scale: number;
}

export interface Grid {
  /** これが変わると、開きなおす */
  id: string;
  columns: number;
  rows: number;
  cells: Array<Cell>;
  current: number;
}

const GRAY = 0x76 / 255;
const UNEXPOSED = [0.36, 0.36, 0.36] as const;
const MAX_ZOOM = 16;

/** 写真の中の位置を、room の幅の窓が写真からはみ出さない範囲に収める */
function within(value: number, size: number, room: number): number {
  const half = Math.min(0.5, room / 2 / Math.max(1, size));
  return Math.min(1 - half, Math.max(half, value));
}

type Mode =
  | { kind: "whole" }
  | { kind: "strip"; grid: Grid; closing: boolean }
  | { kind: "pair"; left: Cell; closing: boolean };

/** 写真を帯に分けて描き、帯の幅、拡大、移動をばねで動かす */
export class Stage {
  onlayout: (layout: Layout) => void = () => undefined;
  readonly #developer: Developer;
  readonly #still: () => boolean;
  #photo: Photo | null = null;
  #whole: Cell | null = null;
  #mode: Mode = { kind: "whole" };
  #columns: Array<Spring> = [];
  #rows: Array<Spring> = [];
  readonly #split = new Spring(0);
  readonly #zoom = new Spring(0, 14);
  readonly #x = new Spring(0.5, 14);
  readonly #y = new Spring(0.5, 14);
  readonly #repeat = new Spring(0, 13);
  #width = 1;
  #height = 1;
  /** 下に目盛りがあるとき */
  low = true;
  #ratio = 1;
  #frame = 0;
  #last = 0;
  /** 最初の 1 枚だけ、帯を左から順に焼きつける */
  #exposure: { start: number; step: number } | null = null;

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

  setPhoto(photo: Photo | null, keepView: boolean): void {
    this.#photo = photo;
    if (!keepView) {
      this.#x.jump(0.5);
      this.#y.jump(0.5);
      this.#zoom.jump(0);
    }
    this.wake();
  }

  /** 1 枚に当てるもの。帯を開いていない間はこれだけを描く */
  setWhole(cell: Cell): void {
    this.#whole = cell;
    this.wake();
  }

  expose(step: number): void {
    if (!this.#still()) {
      this.#exposure = { start: performance.now(), step };
    }
    this.wake();
  }

  open(grid: Grid): void {
    const mode = this.#mode;
    if (
      mode.kind === "strip" &&
      !mode.closing &&
      mode.grid.id === grid.id &&
      mode.grid.cells.length === grid.cells.length
    ) {
      this.#mode = { kind: "strip", grid, closing: false };
      this.wake();
      return;
    }
    const column = Math.max(0, grid.current) % grid.columns;
    const row = Math.floor(Math.max(0, grid.current) / grid.columns);
    const started = mode.kind === "strip" && mode.grid.id === grid.id && mode.grid.cells.length === grid.cells.length;
    if (!started) {
      this.#columns = Array.from({ length: grid.columns }, (_, i) => new Spring(i === column ? 1 : 0));
      this.#rows = Array.from({ length: grid.rows }, (_, i) => new Spring(i === row ? 1 : 0));
    }
    this.#mode = { kind: "strip", grid, closing: false };
    this.hover(-1);
    this.#settle();
  }

  /** 選んだ帯を写真全体に広げて閉じる */
  close(chosen: number): void {
    const mode = this.#mode;
    if (mode.kind === "pair") {
      this.#mode = { ...mode, closing: true };
      this.#split.target = 0;
    } else if (mode.kind === "strip") {
      const at = Math.max(0, chosen);
      this.#mode = { ...mode, closing: true };
      this.#columns.forEach((spring, i) => (spring.target = i === at % mode.grid.columns ? 1 : 0));
      this.#rows.forEach((spring, i) => (spring.target = i === Math.floor(at / mode.grid.columns) ? 1 : 0));
    }
    this.#settle();
  }

  pair(left: Cell, at = 0.5): void {
    if (this.#mode.kind !== "pair") {
      this.#split.jump(0);
    }
    this.#mode = { kind: "pair", left, closing: false };
    this.#split.target = at;
    this.#settle();
  }

  /** 境目をポインターに合わせる。指に遅れないよう、ばねを通さない */
  drag(at: number): void {
    this.#split.jump(Math.min(1, Math.max(0, at)));
    this.wake();
  }

  get divider(): number {
    return this.#split.target;
  }

  /** 指している帯を広げる */
  hover(index: number): void {
    const mode = this.#mode;
    if (mode.kind !== "strip" || mode.closing) {
      return;
    }
    const { columns, rows } = mode.grid;
    const wide = (count: number) => (count >= 8 ? 1.8 : count >= 4 ? 1.7 : 1.25);
    this.#columns.forEach((spring, i) => (spring.target = index >= 0 && i === index % columns ? wide(columns) : 1));
    this.#rows.forEach(
      (spring, i) => (spring.target = index >= 0 && rows > 1 && i === Math.floor(index / columns) ? wide(rows) : 1),
    );
    this.#settle();
  }

  /** CSS ピクセルの位置にある帯 */
  indexAt(x: number, y: number): number {
    const mode = this.#mode;
    if (mode.kind !== "strip" || mode.closing) {
      return -1;
    }
    const { frame, columns, rows } = this.layout();
    if (x < frame.x || y < frame.y || x >= frame.x + frame.width || y >= frame.y + frame.height) {
      return -1;
    }
    const column = columns.findIndex((edge, i) => x >= edge && x < (columns[i + 1] ?? 0));
    const row = rows.findIndex((edge, i) => y >= edge && y < (rows[i + 1] ?? 0));
    return column < 0 || row < 0 ? -1 : row * mode.grid.columns + column;
  }

  /** どの帯にも同じ場所を見せる。at は写真の中の位置、zoom は 1 画素を画面の何画素にするか */
  repeat(at: [number, number] | null, zoom?: number): void {
    this.#repeat.target = at ? 1 : 0;
    if (at) {
      [this.#x.target, this.#y.target] = at;
    }
    if (zoom !== undefined) {
      this.#zoom.target = Math.max(0, this.#actual() + Math.log(zoom));
    }
    this.#clamp();
    this.#settle();
  }

  #settle(): void {
    if (this.#still()) {
      for (const spring of this.#springs()) {
        spring.jump(spring.target);
      }
    }
    this.wake();
  }

  #springs(): Array<Spring> {
    return [...this.#columns, ...this.#rows, this.#split, this.#zoom, this.#x, this.#y, this.#repeat];
  }

  // ── 拡大と移動

  /** 全体が入る倍率（写真の 1 画素が CSS の何ピクセルか） */
  #fit(): number {
    const photo = this.#photo;
    return photo ? Math.min(this.#width / photo.width, this.#height / photo.height) : 1;
  }

  /** 写真の 1 画素を画面の 1 画素で表す倍率（全体表示を 0 とした対数） */
  #actual(): number {
    return Math.max(0, Math.log(1 / this.#ratio / this.#fit()));
  }

  get center(): [number, number] {
    return [this.#x.target, this.#y.target];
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
    const away = (scale: number) => (y - this.#height / 2 - this.#rest(photo.height * scale)) / (photo.height * scale);
    this.#y.target += away(before) - away(after);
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
    // 同じ場所をくりかえすときは、帯 1 本の幅に入ればよい
    const { columns = 1, rows = 1 } =
      this.#repeat.target > 0 && this.#mode.kind === "strip" && !this.#mode.closing ? this.#mode.grid : {};
    const [width, height] = [photo.width * scale, photo.height * scale];
    this.#x.target = within(this.#x.target, width, Math.min(width, this.#width) / columns);
    this.#y.target = within(this.#y.target, height, Math.min(height, this.#height) / rows);
  }

  // ── 描画

  layout(): Layout {
    const photo = this.#photo;
    const scale = Math.exp(this.#zoom.value) * this.#fit();
    const at = this.#place(photo, scale, 0);
    const left = Math.max(0, at.x);
    const top = Math.max(0, at.y);
    const frame = {
      x: left,
      y: top,
      width: Math.min(this.#width, at.x + at.width) - left,
      height: Math.min(this.#height, at.y + at.height) - top,
    };
    const edges = (weights: Array<number>, from: number, size: number) => {
      const sum = weights.reduce((a, b) => a + b, 0) || 1;
      let run = 0;
      return [from, ...weights.map((weight) => from + (size * (run += weight)) / sum)];
    };
    const mode = this.#mode;
    const columns =
      mode.kind === "strip"
        ? this.#columns.map(({ value }) => Math.max(0, value))
        : mode.kind === "pair"
          ? [this.#split.value, 1 - this.#split.value]
          : [1];
    const rows = mode.kind === "strip" ? this.#rows.map(({ value }) => Math.max(0, value)) : [1];
    return {
      frame,
      columns: edges(columns, frame.x, frame.width),
      rows: edges(rows, frame.y, frame.height),
      scale: scale * this.#ratio,
    };
  }

  /** 低い写真は下にそろえ、帯の名前との間をあけない。height は写真の高さ */
  #rest(height: number): number {
    return this.low ? Math.max(0, (this.#height - height) / 2) : 0;
  }

  /** free が 1 のときは、写真の端が画面の内側へ来てもよい */
  #place(photo: Photo | null, scale: number, free: number): Rect {
    const width = (photo?.width ?? 0) * scale;
    const height = (photo?.height ?? 0) * scale;
    const at = (value: number, size: number, room: number) => {
      const inside = within(value, size, room);
      return inside + (value - inside) * free;
    };
    return {
      x: this.#width / 2 - at(this.#x.value, width, this.#width) * width,
      y: this.#height / 2 + this.#rest(height) - at(this.#y.value, height, this.#height) * height,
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
    for (const spring of this.#springs()) {
      if (spring.step(seconds)) {
        moving = true;
      }
    }
    const mode = this.#mode;
    if (!moving && mode.kind !== "whole" && mode.closing) {
      this.#mode = { kind: "whole" };
    }
    this.draw();
    if (moving || this.#exposure) {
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
    developer.clear([GRAY, GRAY, GRAY]);
    const photo = this.#photo;
    const whole = this.#whole;
    if (!photo || whole === null) {
      return;
    }
    const { frame, columns, rows } = layout;
    const repeat = this.#repeat.value;
    const at = this.#place(photo, layout.scale / this.#ratio, repeat);
    const mode = this.#mode;
    const cells: Array<Cell> =
      mode.kind === "strip" ? mode.grid.cells : mode.kind === "pair" ? [mode.left, whole] : [whole];
    const bands: Array<Band> = [];
    const shown = this.#exposed(cells.length);
    const wide = columns.length - 1;
    for (const [i, look] of cells.slice(0, shown).entries()) {
      const column = i % wide;
      const row = Math.floor(i / wide);
      const [left = 0, right = 0] = columns.slice(column, column + 2);
      const [top = 0, bottom = 0] = rows.slice(row, row + 2);
      if (right - left < 0.01 || bottom - top < 0.01) {
        continue;
      }
      const dx = repeat * ((left + right) / 2 - (frame.x + frame.width / 2));
      const dy = repeat * ((top + bottom) / 2 - (frame.y + frame.height / 2));
      bands.push({
        clip: this.#scaled({ x: left, y: top, width: right - left, height: bottom - top }),
        photo: this.#scaled({ ...at, x: at.x + dx, y: at.y + dy }),
        look,
      });
    }
    if (shown < cells.length) {
      developer.fill(this.#scaled(frame), UNEXPOSED);
    }
    developer.draw(photo, bands);
  }

  #exposed(count: number): number {
    if (!this.#exposure) {
      return count;
    }
    const shown = Math.floor((performance.now() - this.#exposure.start) / this.#exposure.step);
    if (shown >= count) {
      this.#exposure = null;
    }
    return Math.min(shown, count);
  }

  #scaled({ x, y, width, height }: Rect): Rect {
    const k = this.#ratio;
    return { x: x * k, y: y * k, width: width * k, height: height * k };
  }

  dispose(): void {
    cancelAnimationFrame(this.#frame);
  }
}
