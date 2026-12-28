import { SvelteMap } from "svelte/reactivity";
import { photos } from "../store/photos.svelte.ts";
import type { PhotoEntry } from "../store/photos.svelte.ts";

const known = new SvelteMap<string, number>();
const asked = new Set<string>();

/** 写真の横縦比。届くまでは 3:2 として場所をとる */
export function ratioOf(entry: PhotoEntry): number {
  if (!asked.has(entry.id)) {
    asked.add(entry.id);
    photos.small(entry).then(
      ({ width, height }) => known.set(entry.id, width / height),
      () => asked.delete(entry.id),
    );
  }
  return known.get(entry.id) ?? 1.5;
}
