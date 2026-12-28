import type { Text } from "../text/ja.ts";

export type SampleId = keyof Text["samples"];

interface Sample {
  id: SampleId;
  /** 撮影時の光の色温度（K）の見立て。自動以外のホワイトバランスのプレビューに使う */
  kelvin: number;
  /** 写真が届く前に場所をとるための横縦比 */
  ratio: number;
}

/** Google の HDR+ データセット（CC BY-SA 4.0）の RAW から作った。作り方は scripts/、出典は public/samples/CREDITS.md */
export const SAMPLES: ReadonlyArray<Sample> = [
  { id: "houses", kelvin: 5500, ratio: 4 / 3 },
  { id: "backlit", kelvin: 5300, ratio: 4 / 3 },
  { id: "coneflower", kelvin: 5600, ratio: 4 / 3 },
  { id: "oak", kelvin: 6500, ratio: 560 / 415 },
  { id: "peak", kelvin: 5600, ratio: 4 / 3 },
  { id: "face", kelvin: 5800, ratio: 4 / 3 },
  { id: "blossom", kelvin: 5300, ratio: 560 / 415 },
  { id: "goose", kelvin: 5400, ratio: 560 / 415 },
  { id: "snow", kelvin: 5700, ratio: 4 / 3 },
  { id: "neon", kelvin: 3100, ratio: 560 / 415 },
  { id: "square", kelvin: 6200, ratio: 4 / 3 },
  { id: "forest", kelvin: 5400, ratio: 4 / 3 },
  { id: "pizza", kelvin: 3000, ratio: 4 / 3 },
  { id: "dog", kelvin: 5100, ratio: 560 / 415 },
  { id: "shore", kelvin: 6300, ratio: 4 / 3 },
  { id: "dusk", kelvin: 6000, ratio: 4 / 3 },
  { id: "bluehour", kelvin: 4100, ratio: 4 / 3 },
  { id: "snowfall", kelvin: 6000, ratio: 4 / 3 },
  { id: "study", kelvin: 2800, ratio: 560 / 415 },
  { id: "gallery", kelvin: 5400, ratio: 4 / 3 },
];
