import { isMono } from "../recipe/settings.ts";
import type { Sim } from "../recipe/settings.ts";
import { filmOf } from "./makernote.ts";
import type { FinishedPixels, Pixels, RawPixels } from "./pixels.ts";
import { PhotoError, readRafHeader } from "./raf.ts";
import type { Developed, Inverted, Reply, Request } from "./decode.worker.ts";

export { PhotoError, type PhotoProblem } from "./raf.ts";

/** 画面に描く写真の長辺の上限。X-T5 の 40MP は、これより大きい分を縮めて扱う */
export const LONG_EDGE = 4096;
export const SMALL_EDGE = 560;
const MAX_BYTES = 200 * 1024 * 1024;
const DAYLIGHT = 5300;

export interface LoadedPhoto {
  pixels: Pixels;
  small: Pixels;
  /** 比べる相手になる、カメラが現像した JPEG や読みこんだ画像。サンプルにはない */
  original: ImageBitmap | null;
  kelvin: number;
  /** 中のカメラのJPEGと食いちがう場所がある */
  damaged?: boolean;
  model: string | null;
  /** カメラの JPEG が仕上げられたフィルムシミュレーション。記録がなければ null */
  shot: Sim | null;
}

let worker: Worker | undefined;
let next = 0;
const waiting = new Map<number, (reply: Reply) => void>();

async function ask<T extends Developed | Inverted = Developed>(
  request: Request,
  transfer: Array<Transferable> = [],
): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL("./decode.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", ({ data }: MessageEvent<Reply>) => {
      waiting.get(data.id)?.(data);
      waiting.delete(data.id);
    });
    worker.addEventListener("error", (event) => {
      for (const [id, resolve] of waiting) {
        resolve({ id, ok: false, message: event.message });
      }
      waiting.clear();
      worker?.terminate();
      worker = undefined;
    });
  }
  const { promise, resolve } = Promise.withResolvers<Reply>();
  waiting.set(request.id, resolve);
  worker.postMessage(request, transfer);
  const reply = await promise;
  if (!reply.ok) {
    throw new PhotoError("broken", { cause: reply.message });
  }
  return reply as T;
}

const inverses = new Map<Sim, Promise<Uint16Array>>();

/** 逆引きの表。計算に 1 秒ほどかかるので、使うときに Worker で作り、同じ表は使い回す */
async function inverseOf(sim: Sim): Promise<Uint16Array> {
  let making = inverses.get(sim);
  if (!making) {
    making = ask<Inverted>({ id: next++, kind: "inverse", sim }).then(({ inverse }) => inverse);
    inverses.set(sim, making);
    making.catch(() => inverses.delete(sim));
  }
  return making;
}

export async function loadSample(url: string, signal?: AbortSignal): Promise<RawPixels> {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`sample: HTTP ${response.status}`);
  }
  const bytes = await response.arrayBuffer();
  const reply = await ask({ id: next++, kind: "sample", bytes }, [bytes]);
  return reply.pixels;
}

export const isSupportedName = (name: string): boolean => /\.(raf|jpe?g|png|webp|avif)$/i.test(name);

function isRaf(bytes: Uint8Array): boolean {
  return new TextDecoder("latin1").decode(bytes.subarray(0, 8)) === "FUJIFILM";
}

/** 選ばれた RAF か JPEG を読む。写真はブラウザの中だけで扱う。shot は、撮影時の記録が残っていない縮小版を読むときに渡す */
export async function loadFile(file: Blob, shot: Sim | null = null): Promise<LoadedPhoto> {
  if (file.size > MAX_BYTES) {
    throw new PhotoError("too-large");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return isRaf(bytes) ? loadRaf(bytes) : loadPicture(new Blob([bytes], { type: file.type }), filmOf(bytes) ?? shot);
}

async function loadRaf(bytes: Uint8Array<ArrayBuffer>): Promise<LoadedPhoto> {
  const { jpeg, model } = readRafHeader(bytes);
  const { image: original } = await decodePicture(new Blob([jpeg], { type: "image/jpeg" }));
  // バイト列は Worker に渡すと手元から消えるので、先に読む
  const shot = filmOf(jpeg);
  const request: Request = {
    id: next++,
    kind: "raf",
    bytes,
    jpeg: readPixels(original, 240),
    shot,
    limit: LONG_EDGE,
    small: SMALL_EDGE,
  };
  const reply = await ask(request, [bytes.buffer]);
  return {
    pixels: reply.pixels,
    small: reply.small ?? reply.pixels,
    original,
    kelvin: reply.kelvin ?? DAYLIGHT,
    damaged: reply.damaged,
    model,
    shot,
  };
}

/** 中身の先頭が、開けるはずの画像の形式になっている */
async function isPicture(file: Blob): Promise<boolean> {
  const head = new TextDecoder("latin1").decode(await file.slice(0, 12).arrayBuffer());
  return (
    head.startsWith("\u00FF\u00D8") ||
    head.slice(1, 4) === "PNG" ||
    head.slice(8) === "WEBP" ||
    /^ftypavi[fs]$/.test(head.slice(4))
  );
}

async function decodePicture(file: Blob, limit = LONG_EDGE): Promise<FinishedPixels> {
  let full: ImageBitmap;
  try {
    full = await createImageBitmap(file, { colorSpaceConversion: "default" });
  } catch (error) {
    throw new PhotoError((await isPicture(file)) ? "broken" : "not-supported", { cause: error });
  }
  const ratio = limit / Math.max(full.width, full.height);
  const sourceWidth = full.width;
  if (ratio >= 1) {
    return { kind: "finished", width: full.width, height: full.height, sourceWidth, image: full };
  }
  const resized = await createImageBitmap(full, {
    resizeWidth: Math.round(full.width * ratio),
    resizeHeight: Math.round(full.height * ratio),
    resizeQuality: "high",
  });
  full.close();
  return { kind: "finished", width: resized.width, height: resized.height, sourceWidth, image: resized };
}

function readPixels(image: ImageBitmap, edge: number): ImageData {
  const ratio = edge / Math.max(image.width, image.height);
  const width = Math.round(image.width * ratio);
  const height = Math.round(image.height * ratio);
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (!context) {
    throw new Error("2d canvas unavailable");
  }
  context.drawImage(image, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

async function loadPicture(file: Blob, shot: Sim | null): Promise<LoadedPhoto> {
  // モノクロの表は色を取り戻せないので、明るさだけを PROVIA として戻す
  const film =
    shot === null || shot === "provia" || isMono(shot) ? undefined : { sim: shot, inverse: await inverseOf(shot) };
  const pixels = { ...(await decodePicture(file)), film };
  const small = { ...(await decodePicture(file, SMALL_EDGE)), film };
  return { pixels, small, original: null, kelvin: DAYLIGHT, model: null, shot };
}
