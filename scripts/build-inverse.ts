// PROVIA/スタンダードの表の逆引きを計算し、public/film/provia-inverse.bin に書く
//   node scripts/build-inverse.ts
import { readFile, writeFile } from "node:fs/promises";
import { filmTable, invert, sample, CELLS, GRID } from "../src/engine/film.ts";

const folder = new URL("../public/film/", import.meta.url);
const bytes = await readFile(new URL("x100vi.bin", folder));
const provia = filmTable(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2), 0);
const inverse = invert(provia);
await writeFile(new URL("provia-inverse.bin", folder), new Uint8Array(inverse.buffer));

const seen = new Float64Array(3);
const misses: Array<number> = [];
for (let cell = 0; cell < CELLS; cell++) {
  const [r = 0, g = 0, b = 0] = inverse.subarray(cell * 3, cell * 3 + 3);
  sample(provia, r / 65_535, g / 65_535, b / 65_535, seen);
  const goal = [cell % GRID, Math.floor(cell / GRID) % GRID, Math.floor(cell / GRID ** 2)];
  misses.push(Math.max(...goal.map((value, k) => Math.abs(value / (GRID - 1) - (seen[k] ?? 0)))));
}
misses.sort((a, b) => a - b);
console.log(
  "往復の誤差（最大のチャンネル） 50% / 90% / 99%:",
  ...[0.5, 0.9, 0.99].map((q) => misses[Math.floor(q * CELLS)]?.toFixed(4)),
);
