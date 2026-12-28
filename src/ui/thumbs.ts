import { SvelteSet } from "svelte/reactivity";
import { Developer } from "../engine/developer.ts";
import type { Histogram, Photo } from "../engine/developer.ts";
import type { Film } from "../engine/film.ts";
import type { Look } from "../engine/look.ts";
import { BACK } from "./stage.ts";
import type { Cell } from "./stage.ts";
import { photos } from "../store/photos.svelte.ts";
import type { PhotoEntry } from "../store/photos.svelte.ts";

export interface ThumbSpec {
  entry: PhotoEntry;
  look: Cell;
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

  /** 表示できなかった写真 */
  readonly failed = new SvelteSet<string>();

  /** onfatal は、写真を描く機能を失って、作り直せないとき */
  start(film: Film, onfatal: () => void): void {
    const canvas = document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    this.#developer = new Developer(canvas, film);
    canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.#photos.clear();
      try {
        this.#developer = new Developer(canvas, film);
      } catch {
        onfatal();
        return;
      }
      this.#redrawAll();
    });
    this.#wake();
  }
  readonly #redraw = new Set<() => void>();

  #redrawAll(): void {
    for (const redraw of this.#redraw) {
      redraw();
    }
  }

  /** entry がなければ、表示できなかった写真をすべて読み直す */
  retry(entry?: PhotoEntry): void {
    if (entry) {
      this.failed.delete(entry.id);
    } else {
      this.failed.clear();
    }
    this.#redrawAll();
  }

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
      if (photo) {
        this.failed.delete(spec.entry.id);
      } else {
        this.failed.add(spec.entry.id);
      }
      canvas.dataset.state = photo ? "ready" : "failed";
    }
    this.#frame = 0;
    this.#wake();
  }

  #draw(developer: Developer, canvas: HTMLCanvasElement, photo: Photo, { look }: ThumbSpec): void {
    const { width, height } = canvas;
    if (width === 0 || height === 0 || developer.lost) {
      return;
    }
    // 枠を写真で埋め、はみ出す部分を切る
    const fill = Math.max(width / photo.width, height / photo.height);
    // 縮めてから仕上げると、大きな写真より明るくなる。元の大きさで仕上げてから縮める
    const scale = Math.max(1, fill);
    const [w, h] = [photo.width * scale, photo.height * scale];
    const frame = {
      x: 0,
      y: 0,
      width: Math.round((width * scale) / fill),
      height: Math.round((height * scale) / fill),
    };
    const at = { x: (frame.width - w) / 2, y: (frame.height - h) / 2, width: w, height: h };
    developer.clear([BACK, BACK, BACK]);
    developer.draw(photo, [{ clip: frame, photo: at, look }]);
    const context = canvas.getContext("2d");
    if (context) {
      context.imageSmoothingQuality = "high";
      context.drawImage(developer.canvas, 0, 0, frame.width, frame.height, 0, 0, width, height);
    }
  }
}

export const thumbs = new Thumbs();
export const THUMB_LIMIT = SIDE;
