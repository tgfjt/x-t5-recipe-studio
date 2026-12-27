import { loadInverse, sample } from "../engine/film.ts";
import { neutral } from "../engine/look.ts";
import { decodeSample } from "./avif.ts";
import { shrink } from "./pixels.ts";
import type { RawPixels } from "./pixels.ts";
import { brighten, decodeRaf, matchBrightness } from "./raf.ts";

export type Request =
  | { id: number; kind: "sample"; bytes: ArrayBuffer }
  | { id: number; kind: "raf"; bytes: Uint8Array<ArrayBuffer>; jpeg: ImageData; limit: number; small: number };

export type Reply =
  | { id: number; ok: true; pixels: RawPixels; small?: RawPixels; kelvin?: number }
  | { id: number; ok: false; message: string };

/** カメラが記録したホワイトバランスの倍率から、撮影時の光の色温度を逆算する */
export function sceneKelvin([r, b]: [number, number]): number {
  let best = 5300;
  let error = Infinity;
  for (let kelvin = 2500; kelvin <= 10_000; kelvin += 50) {
    const white = neutral(kelvin);
    const e = Math.log(r * white[0]) ** 2 + Math.log(b * white[2]) ** 2;
    if (e < error) {
      error = e;
      best = kelvin;
    }
  }
  return best;
}

async function answer(request: Request): Promise<Extract<Reply, { ok: true }>> {
  const { id } = request;
  if (request.kind === "sample") {
    return { id, ok: true, pixels: await decodeSample(request.bytes) };
  }
  const { pixels, whiteBalance } = await decodeRaf(request.bytes, request.limit);
  const small = shrink(pixels, request.small);
  const inverse = await loadInverse();
  const greys = (value: number) => {
    const out = new Float64Array(3);
    sample(inverse, value, value, value, out);
    return (0.25 * (out[0] ?? 0) + 0.6 * (out[1] ?? 0) + 0.15 * (out[2] ?? 0)) ** 2.2;
  };
  const gain = matchBrightness(small, request.jpeg.data, greys);
  brighten(pixels, gain);
  brighten(small, gain);
  return { id, ok: true, pixels, small, kelvin: whiteBalance ? sceneKelvin(whiteBalance) : undefined };
}

globalThis.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  void answer(data).then(
    (reply) => {
      const buffers = new Set([reply.pixels, reply.small].flatMap((item) => (item ? [item.data.buffer] : [])));
      globalThis.postMessage(reply, { transfer: [...buffers] });
    },
    (error: unknown) => {
      const reply: Reply = { id: data.id, ok: false, message: error instanceof Error ? error.message : String(error) };
      globalThis.postMessage(reply);
    },
  );
});
