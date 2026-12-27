import { toHalf } from "./pixels.ts";
import type { RawPixels } from "./pixels.ts";

/** サンプルは (リニア / 4)^(1/2.4) を 10bit の YCbCr（BT.601、フルレンジ、4:4:4）で持つ */
const HEADROOM = 4;
const STEPS = 4096;

let curve: Uint16Array | undefined;
function decodeCurve(): Uint16Array {
  curve ??= Uint16Array.from({ length: STEPS + 1 }, (_, i) => toHalf(HEADROOM * (i / STEPS) ** 2.4));
  return curve;
}

export async function decodeSample(bytes: ArrayBuffer): Promise<RawPixels> {
  if (typeof ImageDecoder === "undefined") {
    return decodeEightBit(bytes);
  }
  const decoder = new ImageDecoder({ data: bytes, type: "image/avif" });
  try {
    const { image } = await decoder.decode();
    try {
      if ((image.format as string) === "I444P10") {
        return await fromPlanes(image);
      }
    } finally {
      image.close();
    }
  } finally {
    decoder.close();
  }
  return decodeEightBit(bytes);
}

async function fromPlanes(frame: VideoFrame): Promise<RawPixels> {
  const buffer = new Uint8Array(frame.allocationSize());
  const planes = await frame.copyTo(buffer);
  const words = new Uint16Array(buffer.buffer);
  const { width, height } = frame.visibleRect ?? { width: frame.codedWidth, height: frame.codedHeight };
  const table = decodeCurve();
  const data = new Uint16Array(width * height * 4);
  const one = toHalf(1);
  const scale = STEPS / 1023;
  const at = (value: number) => table[Math.min(STEPS, Math.max(0, Math.round(value * scale)))] ?? 0;
  const [luma, cb, cr] = planes as [PlaneLayout, PlaneLayout, PlaneLayout];
  for (let y = 0; y < height; y++) {
    const rowY = (luma.offset + y * luma.stride) / 2;
    const rowU = (cb.offset + y * cb.stride) / 2;
    const rowV = (cr.offset + y * cr.stride) / 2;
    let to = y * width * 4;
    for (let x = 0; x < width; x++) {
      const l = words[rowY + x] ?? 0;
      const u = (words[rowU + x] ?? 0) - 512;
      const v = (words[rowV + x] ?? 0) - 512;
      data[to++] = at(l + 1.402 * v);
      data[to++] = at(l - 0.344136 * u - 0.714136 * v);
      data[to++] = at(l + 1.772 * u);
      data[to++] = one;
    }
  }
  return { kind: "camera", width, height, data };
}

/** WebCodecs が 10bit を渡さないときは 8bit で読む。階調は粗くなる */
async function decodeEightBit(bytes: ArrayBuffer): Promise<RawPixels> {
  const image = await createImageBitmap(new Blob([bytes], { type: "image/avif" }), { colorSpaceConversion: "none" });
  const { width, height } = image;
  const context = new OffscreenCanvas(width, height).getContext("2d");
  if (!context) {
    throw new Error("2d canvas unavailable");
  }
  context.drawImage(image, 0, 0);
  image.close();
  const { data: rgba } = context.getImageData(0, 0, width, height);
  const table = Uint16Array.from({ length: 256 }, (_, i) => toHalf(HEADROOM * (i / 255) ** 2.4));
  const one = toHalf(1);
  const data = Uint16Array.from(rgba, (value, i) => (i % 4 === 3 ? one : (table[value] ?? 0)));
  return { kind: "camera", width, height, data };
}
