import { Developer } from "../engine/developer.ts";
import type { Band, Histogram, Photo } from "../engine/developer.ts";
import type { Film } from "../engine/film.ts";
import type { Look } from "../engine/look.ts";
import type { Cell } from "./stage.ts";
import { photos } from "../store/photos.svelte.ts";
import type { PhotoEntry } from "../store/photos.svelte.ts";

export interface ThumbSpec {
  entry: PhotoEntry;
  cells: Array<Cell>;
  columns: number;
  /** cover: 枠を写真で埋める、contain: 写真の全体を入れる */
  fit: "cover" | "contain";
}

const SIDE = 640;
/** 1 コマに描く時間の目安（ミリ秒） */
const BUDGET = 7;

/** 小さなプレビューを、1 つの WebGL で順に描いて配る */
class Thumbs {
  #developer: Developer | null = null;
  readonly #photos = new Map<string, Promise<Photo>>();
  readonly #queue = new Map<HTMLCanvasElement, ThumbSpec>();
  #frame = 0;

  start(film: Film): void {
    const canvas = document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    this.#developer = new Developer(canvas, film);
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.#photos.clear();
      this.#developer = new Developer(canvas, film);
      for (const redraw of this.#redraw) {
        redraw();
      }
    });
    this.#wake();
  }
  readonly #redraw = new Set<() => void>();

  onrestore(redraw: () => void): () => void {
    this.#redraw.add(redraw);
    return () => this.#redraw.delete(redraw);
  }

  request(canvas: HTMLCanvasElement, spec: ThumbSpec): void {
    this.#queue.set(canvas, spec);
    this.#wake();
  }

  cancel(canvas: HTMLCanvasElement): void {
    this.#queue.delete(canvas);
  }

  /** 写真を表示していない画面でも、いまのレシピの分布を数えられる */
  async histogram(entry: PhotoEntry, look: Look): Promise<Histogram | null> {
    const developer = this.#developer;
    if (!developer || developer.lost) {
      return null;
    }
    const photo = await this.#photo(developer, entry);
    return developer.histogram(photo, look);
  }

  #wake(): void {
    if (this.#developer && this.#frame === 0 && this.#queue.size > 0) {
      this.#frame = requestAnimationFrame(() => void this.#work());
    }
  }

  async #photo(developer: Developer, entry: PhotoEntry): Promise<Photo> {
    let photo = this.#photos.get(entry.id);
    if (!photo) {
      photo = photos.small(entry).then((pixels) => developer.add(pixels));
      this.#photos.set(entry.id, photo);
      photo.catch(() => this.#photos.delete(entry.id));
    }
    return photo;
  }

  async #work(): Promise<void> {
    const start = performance.now();
    const developer = this.#developer;
    for (const [canvas, spec] of this.#queue) {
      if (!developer || performance.now() - start > BUDGET) {
        break;
      }
      this.#queue.delete(canvas);
      const photo = await this.#photo(developer, spec.entry).catch(() => null);
      // 待つ間に新しい注文が来ていれば、そちらに任せる
      if (photo && !this.#queue.has(canvas)) {
        this.#draw(developer, canvas, photo, spec);
      }
      canvas.dataset.state = photo ? "ready" : "failed";
    }
    this.#frame = 0;
    this.#wake();
  }

  #draw(developer: Developer, canvas: HTMLCanvasElement, photo: Photo, { cells, columns, fit }: ThumbSpec): void {
    const { width, height } = canvas;
    if (width === 0 || height === 0 || developer.lost) {
      return;
    }
    const ratios = [width / photo.width, height / photo.height] as const;
    const scale = fit === "cover" ? Math.max(...ratios) : Math.min(...ratios);
    const w = photo.width * scale;
    const h = photo.height * scale;
    const at = { x: (width - w) / 2, y: (height - h) / 2, width: w, height: h };
    const frame = {
      x: Math.max(0, at.x),
      y: Math.max(0, at.y),
      width: Math.min(w, width),
      height: Math.min(h, height),
    };
    const rows = Math.ceil(cells.length / columns);
    const bands = cells.map((look, i): Band => {
      const x = frame.x + (frame.width * (i % columns)) / columns;
      const y = frame.y + (frame.height * Math.floor(i / columns)) / rows;
      return { clip: { x, y, width: frame.width / columns, height: frame.height / rows }, photo: at, look };
    });
    developer.clear([0x76 / 255, 0x76 / 255, 0x76 / 255]);
    developer.draw(photo, bands);
    canvas.getContext("2d")?.drawImage(developer.canvas, 0, 0, width, height, 0, 0, width, height);
  }
}

export const thumbs = new Thumbs();
export const THUMB_LIMIT = SIDE;
