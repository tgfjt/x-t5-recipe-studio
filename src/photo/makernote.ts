import type { Sim } from "../recipe/settings.ts";

/** カメラの記録（MakerNote）にあるフィルムシミュレーションの番号。値は ExifTool の公開資料による */
const FILM_MODE: Readonly<Record<number, Sim>> = {
  0x0_00: "provia",
  0x1_20: "astia",
  0x2_00: "velvia",
  0x4_00: "velvia",
  0x5_00: "pro-neg-std",
  0x5_01: "pro-neg-hi",
  0x6_00: "classic-chrome",
  0x7_00: "eterna",
  0x8_00: "classic-neg",
  0x9_00: "eterna-bleach-bypass",
  0xa_00: "nostalgic-neg",
  0xb_00: "reala-ace",
};
/** モノクロは、彩度の欄に記録される */
const SATURATION: Readonly<Record<number, Sim>> = {
  0x3_00: "monochrome",
  0x3_01: "monochrome-r",
  0x3_02: "monochrome-ye",
  0x3_03: "monochrome-g",
  0x3_10: "sepia",
  0x5_00: "acros",
  0x5_01: "acros-r",
  0x5_02: "acros-ye",
  0x5_03: "acros-g",
};
const HEAD = [...new TextEncoder().encode("FUJIFILM"), 0x0c, 0, 0, 0];
const SEARCH = 65_536;

/** カメラの JPEG が、どのフィルムシミュレーションで仕上げられたか。読めなければ null */
export function filmOf(jpeg: Uint8Array): Sim | null {
  const limit = Math.min(SEARCH, jpeg.length - HEAD.length);
  let start = -1;
  for (let at = 0; at < limit && start < 0; at++) {
    if (HEAD.every((byte, i) => jpeg[at + i] === byte)) {
      start = at;
    }
  }
  if (start < 0) {
    return null;
  }
  const view = new DataView(jpeg.buffer, jpeg.byteOffset + start, jpeg.length - start);
  const count = view.getUint16(12, true);
  let film: Sim | null = null;
  for (let i = 0; i < count && 14 + (i + 1) * 12 <= view.byteLength; i++) {
    const at = 14 + i * 12;
    const tag = view.getUint16(at, true);
    const value = view.getUint16(at + 8, true);
    if (tag === 0x10_03 && SATURATION[value]) {
      return SATURATION[value];
    }
    if (tag === 0x14_01) {
      film = FILM_MODE[value] ?? null;
    }
  }
  return film;
}
