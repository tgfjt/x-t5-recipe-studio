import {
  OPTIONAL_PROPS,
  PROP,
  RAW_CONVERSION_MODE,
  READ_ONLY_PROPS,
  SETTING_PROPS,
  SLOT_COUNT,
  compareSlot,
  isAwake,
  isCameraName,
  planWrites,
  unrestorable,
} from "./properties.ts";
import type { Difference, SettingProp, Slot, SlotProp, SlotValues } from "./properties.ts";
import { DEVICE_BUSY, OK, OP, decodeString, encodeString, parseDeviceInfo, readWord16, word16 } from "./ptp.ts";
import { CameraError } from "./usb.ts";
import type { Transport } from "./usb.ts";

/** 読み書きの対象にする機種。ほかの機種では名前を表示するだけで、何も書きこまない */
export const SUPPORTED_MODEL = "X-T5";

export interface CameraInfo {
  model: string;
  firmware: string;
  supported: boolean;
}

export interface Backup {
  model: string;
  firmware: string;
  takenAt: number;
  slots: Array<Slot>;
}

export type Progress = (done: number, total: number) => void;

export type WriteOutcome =
  | { ok: true; slots: Array<Slot> }
  /** 書きこみは終わったが、読みもどした値が違う */
  | { ok: false; slots: Array<Slot>; differences: Array<Difference> };

/** 書きこみの途中で止まった。登録の中身は書きかけかもしれない */
export class InterruptedWrite extends Error {
  readonly slot: number;
  readonly reason: CameraError;
  constructor(slot: number, reason: CameraError) {
    super(`C${slot}: ${reason.message}`, { cause: reason });
    this.slot = slot;
    this.reason = reason;
  }
}

/** 書きかえると元に戻せない値があるので、書かずにやめた */
export class CannotRestore extends Error {
  readonly props: ReadonlyArray<SlotProp>;
  constructor(props: ReadonlyArray<SlotProp>) {
    super(props.join(", "));
    this.props = props;
  }
}

interface Pace {
  /** 登録を選んでから中身が読めるまで */
  select: number;
  /** 続けて書くときの間 */
  write: number;
}

const wait = async (ms: number) => {
  if (ms > 0) {
    await new Promise<void>((resolve) => void setTimeout(resolve, ms));
  }
};

/** target を書くと元に戻せなくなる、今の登録の内容。なければ空 */
export function lostBy(target: SlotValues, current: Slot, restoring = false): Array<SlotProp> {
  const lost = unrestorable(current.values);
  const nameLost = !isCameraName(current.name);
  // Dレンジ優先を切りかえると、読めないまま DR の AUTO が失われるおそれがある
  const { priority } = target;
  const rangeLost = lost.includes("dr") && priority !== undefined && priority !== current.values.priority;
  const isHit = planWrites(target, current.values, restoring).some(([prop]) => lost.includes(prop));
  if (nameLost || rangeLost || lost.includes("sim") || isHit) {
    return nameLost ? ["name", ...lost] : lost;
  }
  return [];
}

export class Camera {
  readonly info: CameraInfo;
  readonly #transport: Transport;
  readonly #pace: Pace;

  private constructor(transport: Transport, info: CameraInfo, pace: Pace) {
    this.#transport = transport;
    this.info = info;
    this.#pace = pace;
  }

  static async identify(transport: Transport, pace: Pace = { select: 100, write: 20 }): Promise<Camera> {
    const { code, data } = await transport.request(OP.deviceInfo);
    if (code !== OK) {
      throw new CameraError("refused", "GetDeviceInfo");
    }
    const { manufacturer, model, firmware } = parseDeviceInfo(data);
    if (!/fujifilm/i.test(manufacturer)) {
      throw new CameraError("not-fujifilm");
    }
    const supported = model === SUPPORTED_MODEL;
    const camera = new Camera(transport, { model, firmware, supported }, pace);
    if (supported) {
      await camera.requireMode();
      transport.allowWrites();
    }
    return camera;
  }

  async #get(prop: number): Promise<Uint8Array> {
    const { code, data } = await this.#transport.request(OP.getProperty, [prop]);
    if (code !== OK) {
      throw new CameraError("refused", `0x${prop.toString(16)} 0x${code.toString(16)}`);
    }
    return data;
  }

  async #set(prop: number, data: Uint8Array): Promise<void> {
    let { code } = await this.#transport.request(OP.setProperty, [prop], data);
    // 処理中と返されたら、まだ何も書かれていないので、少し待って送りなおす
    for (let tries = 0; code === DEVICE_BUSY && tries < 5; tries++) {
      await wait(this.#pace.select);
      ({ code } = await this.#transport.request(OP.setProperty, [prop], data));
    }
    if (code !== OK) {
      throw new CameraError("refused", `0x${prop.toString(16)} 0x${code.toString(16)}`);
    }
  }

  /** カメラが断ったときに、どの設定だったかが分かるようにする */
  async #put(prop: SlotProp, data: Uint8Array): Promise<void> {
    try {
      await this.#set(PROP[prop], data);
    } catch (error) {
      if (error instanceof CameraError && error.problem === "refused") {
        throw new CameraError("refused", error.detail, { prop, cause: error });
      }
      throw error;
    }
  }

  async requireMode(): Promise<void> {
    const { code, data } = await this.#transport.request(OP.getProperty, [PROP.mode]);
    if (code !== OK || data.length !== 2 || readWord16(data) !== RAW_CONVERSION_MODE) {
      throw new CameraError("wrong-mode");
    }
  }

  async #select(slot: number): Promise<void> {
    await this.#set(PROP.slot, word16(slot));
    await wait(this.#pace.select);
    if (readWord16(await this.#get(PROP.slot)) !== slot) {
      throw new CameraError("protocol", `C${slot} not selected`);
    }
  }

  /** 作業のあと、カメラが選んでいた登録に戻す */
  async #keepingSelection<T>(work: () => Promise<T>): Promise<T> {
    if (!this.info.supported) {
      throw new CameraError("forbidden", this.info.model);
    }
    await this.requireMode();
    const before = readWord16(await this.#get(PROP.slot));
    try {
      return await work();
    } finally {
      // 選びなおせなくても登録の中身は変わらない。接続が切れていれば、次の操作で分かる
      if (before >= 1 && before <= SLOT_COUNT) {
        await this.#select(before).catch(() => undefined);
      }
    }
  }

  async #readSlot(number: number): Promise<Slot> {
    await this.#select(number);
    const name = decodeString(await this.#get(PROP.name));
    const values: SlotValues = {};
    for (const prop of SETTING_PROPS) {
      const { code, data } = await this.#transport.request(OP.getProperty, [PROP[prop]]);
      if (code === OK && data.length === 2) {
        values[prop] = readWord16(data);
      } else if (!OPTIONAL_PROPS.has(prop)) {
        throw new CameraError("refused", `${prop} 0x${code.toString(16)}`);
      }
    }
    return { number, name, values };
  }

  async #readAll(progress?: Progress): Promise<Array<Slot>> {
    const slots: Array<Slot> = [];
    for (let number = 1; number <= SLOT_COUNT; number++) {
      slots.push(await this.#readSlot(number));
      progress?.(number, SLOT_COUNT);
    }
    return slots;
  }

  async read(progress?: Progress): Promise<Array<Slot>> {
    return this.#keepingSelection(async () => this.#readAll(progress));
  }

  /**
   * 1 つの登録を書きかえる。前もって 7 つすべてを読み、save に渡して保存がすんでから書きはじめる。
   * 書いたあとは 7 つすべてを読みなおし、書いた値と、ほかの登録が変わっていないことを確かめる。
   * 番号だけを渡すと、そのときカメラに入っている内容を、そのまま書きもどす
   */
  async write(
    wanted: Slot | number,
    options: {
      restoring: boolean;
      /** 書きかけの登録を戻すとき。元に戻せない値が入っていても止めない */
      recovering?: boolean;
      save: (backup: Backup) => Promise<void>;
      progress?: Progress;
    },
  ): Promise<WriteOutcome> {
    const { restoring, recovering = false, save, progress } = options;
    const number = typeof wanted === "number" ? wanted : wanted.number;
    if (typeof wanted !== "number" && !isCameraName(wanted.name)) {
      throw new CameraError("forbidden", "name");
    }
    return this.#keepingSelection(async () => {
      const total = SLOT_COUNT * 2 + 1;
      const before = await this.#readAll((done) => progress?.(done, total));
      const current = before[number - 1];
      if (!current) {
        throw new CameraError("forbidden", `C${number}`);
      }
      const target = typeof wanted === "number" ? current : wanted;
      const steps = planWrites(target.values, current.values, restoring);
      const lost = recovering ? [] : lostBy(target.values, current, restoring);
      if (lost.length > 0) {
        throw new CannotRestore(lost);
      }
      await save({ model: this.info.model, firmware: this.info.firmware, takenAt: Date.now(), slots: before });

      await this.#select(target.number);
      let started = false;
      try {
        const now = await this.#readSlot(target.number);
        if (compareSlot(current, now).length > 0) {
          throw new CameraError("protocol", "changed during backup");
        }
        started = true;
        for (const [prop, word] of steps) {
          await this.#put(prop, word16(word));
          await wait(this.#pace.write);
        }
        // 名前は最後に変える。新しい名前が付いていれば、設定はすべて書きおわっている
        await this.#put("name", encodeString(target.name));
        progress?.(SLOT_COUNT + 1, total);
        const after = await this.#readAll((done) => progress?.(SLOT_COUNT + 1 + done, total));
        const differences = after.flatMap((slot, i) => {
          if (slot.number !== target.number) {
            return compareSlot(before[i] ?? slot, slot);
          }
          return compareSlot(
            { ...target, values: expectedValues(target.values, current.values, steps, restoring) },
            slot,
          );
        });
        return differences.length === 0 ? { ok: true, slots: after } : { ok: false, slots: after, differences };
      } catch (error) {
        if (!started) {
          throw error;
        }
        // 書きはじめたあとの失敗は、原因が何であっても「途中で止まった」として扱う
        const reason = error instanceof CameraError ? error : new CameraError("protocol", "", { cause: error });
        throw new InterruptedWrite(target.number, reason);
      }
    });
  }

  /** この接続の中で、カメラに RAW を現像させる（raw.ts） */
  get transport(): Transport {
    return this.#transport;
  }

  async close(): Promise<void> {
    await this.#transport.close();
  }
}

/** 書いたあとに読めるはずの値 */
function expectedValues(
  target: SlotValues,
  current: SlotValues,
  steps: ReadonlyArray<[SettingProp, number]>,
  restoring: boolean,
): SlotValues {
  // 復元では、書けなかった値も含めて、もとの内容と比べる
  if (restoring) {
    return { ...current, ...target };
  }
  const written = Object.fromEntries(steps.map(([prop]) => [prop, target[prop]])) as SlotValues;
  const expected = { ...current, ...written };
  for (const prop of READ_ONLY_PROPS) {
    // モノクロへ変えて初めて働く値は、前に読んだ数をあてにできない
    if (!isAwake(prop, current)) {
      delete expected[prop];
    }
  }
  return expected;
}
