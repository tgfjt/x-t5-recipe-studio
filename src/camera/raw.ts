import { splitSim } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import type { Camera } from "./camera.ts";
import { PROP, encodeSettings } from "./properties.ts";
import type { SettingProp, SlotValues } from "./properties.ts";
import { DEVICE_BUSY, OK, OP, encodeString, word16 } from "./ptp.ts";
import { CameraError } from "./usb.ts";

const PROFILE_BYTES = 625;
const FIELDS_AT = 509;
/** 現像条件の並びのうち、レシピで変えるものの位置 */
const FIELD = {
  range: 6,
  priority: 7,
  sim: 8,
  grain: 9,
  chrome: 10,
  /** ホワイトバランスの出どころ。1 は撮影時のまま、2 は次の欄の値 */
  wbSource: 11,
  wb: 12,
  shiftR: 13,
  shiftB: 14,
  kelvin: 15,
  highlight: 16,
  shadow: 17,
  color: 18,
  sharpness: 19,
  noise: 20,
  monoWarm: 23,
  skin: 24,
  chromeBlue: 25,
  monoMagenta: 26,
  clarity: 27,
} as const;
/** レシピの値をそのまま写す欄 */
const COPIED = [
  "sim",
  "grain",
  "chrome",
  "wb",
  "shiftR",
  "shiftB",
  "kelvin",
  "highlight",
  "shadow",
  "color",
  "sharpness",
  "noise",
  "skin",
  "chromeBlue",
  "clarity",
] as const;
const WB_FROM_FIELD = 2;
const PRIORITY_AUTO = 0x80_00;

export interface PatchedProfile {
  profile: Uint8Array<ArrayBuffer>;
  /** レシピと違う値のまま現像する設定 */
  skipped: Array<SettingProp>;
}

const wait = async (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms));

/** 撮影時の現像条件に、レシピの値を上書きする。ほかの欄には触れない */
export function patchProfile(base: Uint8Array, settings: Settings): PatchedProfile {
  const view = new DataView(base.buffer, base.byteOffset, base.byteLength);
  const sim = base.length === PROFILE_BYTES ? view.getInt32(FIELDS_AT + FIELD.sim * 4, true) : 0;
  if (base.length !== PROFILE_BYTES || view.getUint16(0, true) !== 29 || sim < 1 || sim > 20) {
    throw new CameraError("protocol", "RAW profile");
  }
  const profile = new Uint8Array(base);
  const out = new DataView(profile.buffer);
  const values: SlotValues = encodeSettings(settings);
  const signedFields = new Set(["shiftR", "shiftB", "highlight", "shadow", "color", "sharpness", "clarity"]);
  const at = (key: keyof typeof FIELD) => FIELDS_AT + FIELD[key] * 4;
  const skipped: Array<SettingProp> = [];
  const put = (key: keyof typeof FIELD, word: number | undefined) => {
    if (word === undefined) {
      return;
    }
    out.setInt32(at(key), signedFields.has(key) ? (word << 16) >> 16 : word, true);
  };
  for (const key of COPIED) {
    put(key, values[key]);
  }
  put("wbSource", WB_FROM_FIELD);
  // AUTO を現像の条件として受けつけるかは分かっていないので、撮影時の値を残す
  if (values.priority === PRIORITY_AUTO) {
    skipped.push("priority");
  } else {
    put("priority", values.priority);
  }
  // 撮影時より広いダイナミックレンジでは現像できない
  const shot = view.getInt32(at("range"), true);
  if (settings.priority === "off") {
    if (values.dr !== undefined && values.dr <= shot) {
      put("range", values.dr);
    } else {
      skipped.push("dr");
    }
  }
  if (splitSim(settings.sim)) {
    for (const key of ["monoWarm", "monoMagenta"] as const) {
      if (view.getInt32(at(key), true) !== settings[key] * 10) {
        skipped.push(key);
      }
    }
  }
  return { profile, skipped };
}

/** PTP の ObjectInfo。RAW をカメラの一時領域へ置くための札 */
function objectInfo(size: number): Uint8Array<ArrayBuffer> {
  const name = encodeString("FUP_FILE.dat");
  const bytes = new Uint8Array(52 + name.length + 3);
  const view = new DataView(bytes.buffer);
  view.setUint16(4, 0xf8_02, true);
  view.setUint32(8, size, true);
  bytes.set(name, 52);
  return bytes;
}

export type RawStage = "sending" | "developing" | "receiving";

/** つないだカメラに RAF を送り、レシピで現像した JPEG を受けとる。カスタム登録には触れない */
export async function developInCamera(
  camera: Camera,
  raf: Uint8Array,
  settings: Settings,
  onStage: (stage: RawStage) => void,
  limit = 60_000,
): Promise<{ jpeg: Uint8Array<ArrayBuffer>; skipped: Array<SettingProp> }> {
  if (!camera.info.supported) {
    throw new CameraError("forbidden", camera.info.model);
  }
  await camera.requireMode();
  const { transport } = camera;
  const ask = async (op: number, params: Array<number>, data?: Uint8Array) => {
    const { code, data: reply } = await transport.request(op, params, data);
    if (code !== OK) {
      throw new CameraError("refused", `0x${op.toString(16)} 0x${code.toString(16)}`);
    }
    return reply;
  };
  const handles = async () => {
    for (let attempt = 0; ; attempt++) {
      const { code, data } = await transport.request(OP.objectHandles, [0xff_ff_ff_ff, 0, 0]);
      if (code === DEVICE_BUSY && attempt < 40) {
        await wait(250);
        continue;
      }
      if (code !== OK) {
        throw new CameraError("refused", `GetObjectHandles 0x${code.toString(16)}`);
      }
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const count = data.length >= 4 ? view.getUint32(0, true) : 0;
      if (data.length < 4 + count * 4) {
        throw new CameraError("protocol", "object handles");
      }
      return new Set(Array.from({ length: count }, (_, i) => view.getUint32(4 + i * 4, true)));
    }
  };

  onStage("sending");
  await ask(OP.sendRawInfo, [0, 0, 0], objectInfo(raf.length));
  await ask(OP.sendRaw, [], raf);
  const { profile, skipped } = patchProfile(await ask(OP.getProperty, [PROP.rawProfile]), settings);
  const before = await handles();
  await ask(OP.setProperty, [PROP.rawProfile], profile);
  onStage("developing");
  await ask(OP.setProperty, [PROP.rawStart], word16(0));
  const deadline = Date.now() + limit;
  for (;;) {
    const fresh = [...(await handles())].filter((handle) => !before.has(handle));
    const [handle] = fresh;
    if (handle !== undefined) {
      onStage("receiving");
      const jpeg = await ask(OP.object, [handle]);
      if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
        throw new CameraError("protocol", "not a JPEG");
      }
      return { jpeg: new Uint8Array(jpeg), skipped };
    }
    if (Date.now() > deadline) {
      throw new CameraError("timeout");
    }
    await wait(300);
  }
}
