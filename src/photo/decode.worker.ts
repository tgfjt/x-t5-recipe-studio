import { filmTable, invert, loadTables, sample } from "../engine/film.ts";
import { SIMS } from "../recipe/settings.ts";
import type { Sim } from "../recipe/settings.ts";
import { neutral } from "../engine/look.ts";
import { decodeSample } from "./avif.ts";
import { shrink } from "./pixels.ts";
import type { RawPixels } from "./pixels.ts";
import { asShot, brighten, decodeRaf, isDamaged, matchBrightness } from "./raf.ts";

export type Request =
  | { id: number; kind: "sample"; bytes: ArrayBuffer }
  /** フィルムシミュレーションの逆引きの表を計算する */
  | { id: number; kind: "inverse"; sim: Sim }
  | {
      id: number;
      kind: "raf";
      bytes: Uint8Array<ArrayBuffer>;
      jpeg: ImageData;
      shot: Sim | null;
      limit: number;
      small: number;
    };

export type Developed = {
  id: number;
  ok: true;
  pixels: RawPixels;
  small?: RawPixels;
  kelvin?: number;
  damaged?: boolean;
};
export type Inverted = { id: number; ok: true; inverse: Uint16Array };
export type Reply = Developed | Inverted | { id: number; ok: false; message: string };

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

/** フィルムシミュレーションの灰色の階調を逆に引く */
function greyScale(tables: Uint16Array, sim: Sim): (value: number) => number {
  const table = filmTable(tables, SIMS.indexOf(sim));
  const out = new Float64Array(3);
  const lumas = Array.from({ length: 257 }, (_, i) => {
    sample(table, i / 256, i / 256, i / 256, out);
    return 0.2126 * (out[0] ?? 0) + 0.7152 * (out[1] ?? 0) + 0.0722 * (out[2] ?? 0);
  });
  return (value) => {
    const above = lumas.findIndex((luma) => luma >= value);
    if (above <= 0) {
      return above === 0 ? 0 : 1;
    }
    const low = lumas[above - 1] ?? 0;
    const high = lumas[above] ?? 1;
    return ((above - 1 + (value - low) / Math.max(1e-6, high - low)) / 256) ** 2.2;
  };
}

async function answer(request: Request): Promise<Developed | Inverted> {
  const { id } = request;
  if (request.kind === "inverse") {
    return { id, ok: true, inverse: invert(filmTable(await loadTables(), SIMS.indexOf(request.sim))) };
  }
  if (request.kind === "sample") {
    return { id, ok: true, pixels: await decodeSample(request.bytes) };
  }
  const { pixels, whiteBalance, toShot } = await decodeRaf(request.bytes, request.limit);
  const small = shrink(pixels, request.small);
  const greys = greyScale(await loadTables(), request.shot ?? "provia");
  const gain = matchBrightness(asShot(small, toShot), request.jpeg.data, greys);
  brighten(pixels, gain);
  brighten(small, gain);
  const damaged = isDamaged(asShot(small, toShot), request.jpeg, greys);
  return { id, ok: true, pixels, small, damaged, kelvin: whiteBalance ? sceneKelvin(whiteBalance) : undefined };
}

globalThis.addEventListener("message", ({ data }: MessageEvent<Request>) => {
  void answer(data).then(
    (reply) => {
      const buffers =
        "inverse" in reply
          ? [reply.inverse.buffer]
          : [reply.pixels, reply.small].flatMap((item) => (item ? [item.data.buffer] : []));
      globalThis.postMessage(reply, { transfer: [...new Set(buffers)] });
    },
    (error: unknown) => {
      const reply: Reply = { id: data.id, ok: false, message: error instanceof Error ? error.message : String(error) };
      globalThis.postMessage(reply);
    },
  );
});
