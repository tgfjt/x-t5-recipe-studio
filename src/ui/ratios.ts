import { SvelteMap } from "svelte/reactivity";
import { SAMPLES } from "../photo/samples.ts";
import { photos } from "../store/photos.svelte.ts";
import type { PhotoEntry } from "../store/photos.svelte.ts";

const known = new SvelteMap<string, number>();
const asked = new Set<string>();

const samples = new Map<string, number>(SAMPLES.map(({ id, ratio }) => [id, ratio]));

/** 写真の横縦比。自分の写真は、届くまで 3:2 として場所をとる */
export function ratioOf(entry: PhotoEntry): number {
  if (!asked.has(entry.id)) {
    asked.add(entry.id);
    photos.small(entry).then(
      ({ width, height }) => known.set(entry.id, width / height),
      () => asked.delete(entry.id),
    );
  }
  return known.get(entry.id) ?? samples.get(entry.id) ?? 1.5;
}
