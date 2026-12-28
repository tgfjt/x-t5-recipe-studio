import type { Text } from "../text/ja.ts";

export type SampleId = keyof Text["samples"];

interface Sample {
  id: SampleId;
  /** 撮影時の光の色温度（K）の見立て。自動以外のホワイトバランスのプレビューに使う */
  kelvin: number;
}

/** Google の HDR+ データセット（CC BY-SA 4.0）の RAW から作った。作り方は scripts/、出典は public/samples/CREDITS.md */
export const SAMPLES: ReadonlyArray<Sample> = [
  { id: "backlit", kelvin: 5300 },
  { id: "coneflower", kelvin: 5600 },
  { id: "houses", kelvin: 5500 },
  { id: "oak", kelvin: 6500 },
  { id: "peak", kelvin: 5600 },
  { id: "face", kelvin: 5800 },
  { id: "blossom", kelvin: 5300 },
  { id: "goose", kelvin: 5400 },
  { id: "snow", kelvin: 5700 },
  { id: "neon", kelvin: 3100 },
  { id: "square", kelvin: 6200 },
  { id: "forest", kelvin: 5400 },
  { id: "pizza", kelvin: 3000 },
  { id: "dog", kelvin: 5100 },
  { id: "shore", kelvin: 6300 },
  { id: "dusk", kelvin: 6000 },
  { id: "bluehour", kelvin: 4100 },
  { id: "snowfall", kelvin: 6000 },
  { id: "study", kelvin: 2800 },
  { id: "gallery", kelvin: 5400 },
];
