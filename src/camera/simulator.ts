import { PROP, SETTING_PROPS } from "./properties.ts";
import type { SettingProp, Slot, SlotValues } from "./properties.ts";
import {
  CONTAINER,
  HEADER,
  DEVICE_BUSY,
  OK,
  OP,
  SESSION_ALREADY_OPEN,
  container,
  decodeString,
  encodeString,
  readWord16,
  word16,
  words32,
} from "./ptp.ts";
import { FUJIFILM } from "./usb.ts";
import type { UsbDevice } from "./usb.ts";

const PACKET = 512;
const GENERAL_ERROR = 0x20_02;
const NOT_SUPPORTED = 0x20_0a;
const ACCESS_DENIED = 0x20_0f;
const INVALID_VALUE = 0x20_1c;

export interface SimulatorOptions {
  model?: string;
  firmware?: string;
  mode?: number;
  slots?: Array<Slot>;
  /** 転送ごとの遅れ（ミリ秒） */
  delay?: number;
  /** 前の接続が開いたまま残っている */
  staleSession?: boolean;
  /** この回数だけ書いたら抜ける */
  unplugAfterWrites?: number;
  /** このプロパティへの書きこみを断る */
  refuse?: SettingProp;
  /** 受けとったと返事をして、書かない */
  ignore?: SettingProp;
  /** この回数だけ命令を受けたら黙る */
  silentAfter?: number;
  /** この番号の命令にだけ返事が遅れ、次の命令と重なる */
  lateReplyAt?: number;
  /** この回数だけ書いたら、読みとれない返事をする */
  garbleAfterWrites?: number;
  /** 何も登録していない枠として、設定をすべて 0xFFFF で返す登録の番号 */
  blank?: number;
  /** 書きこみのたびに、別の登録のこの設定も変わってしまう */
  spill?: { slot: number; prop: SettingProp; word: number };
  /** この番号の書きこみだけ、処理中と返して書かない */
  busyAt?: number;
  /** 登録を選んだと返事をして、選ばない */
  stuckSlot?: boolean;
  /** この回数だけ命令を受けたら、前の番号のまま返事をする */
  staleReplyAfter?: number;
  jpeg?: Uint8Array<ArrayBuffer>;
}

const signed = (value: number) => value & 0xff_ff;
const NO_NOISE_REDUCTION = 0x80_00;
/** 工場出荷時の値。アプリの変換表の誤りを見のがさないよう、ここの数は仕様の表から直に書いている */
const FACTORY: SlotValues = {
  dr: 100,
  priority: 0,
  sim: 1,
  monoWarm: 0,
  monoMagenta: 0,
  grain: 1,
  chrome: 1,
  chromeBlue: 1,
  skin: 1,
  wb: 0x00_02,
  shiftR: 0,
  shiftB: 0,
  kelvin: 0,
  highlight: 0,
  shadow: 0,
  color: 0,
  sharpness: 0,
  noise: 0x20_00,
  clarity: 0,
  imageSize: 7,
  imageQuality: 4,
  lensModulation: 1,
  colorSpace: 1,
};
const SAMPLES: ReadonlyArray<[name: string, changes: SlotValues]> = [
  [
    "CLASSIC CHROME",
    {
      sim: 11,
      grain: 2,
      shiftR: 1,
      shiftB: signed(-3),
      noise: 0x40_00,
      dr: 200,
      highlight: 5,
      shadow: 10,
      chrome: 2,
      chromeBlue: 3,
      color: signed(-10),
    },
  ],
  [
    "VELVIA HILLS",
    { sim: 2, sharpness: 10, noise: 0x70_00, clarity: 20, dr: 200, shadow: signed(-10), chrome: 3, chromeBlue: 2 },
  ],
  ["PORTRAIT", { sim: 3, skin: 2, sharpness: signed(-10), dr: 200, highlight: signed(-10), color: signed(-10) }],
  [
    "ACROS R",
    { sim: 14, monoWarm: 20, grain: 3, sharpness: 10, noise: NO_NOISE_REDUCTION, clarity: 20, dr: 200, shadow: 20 },
  ],
  [
    "NIGHT WALK",
    {
      sim: 17,
      grain: 3,
      wb: 0x80_07,
      kelvin: 3200,
      shiftR: 1,
      shiftB: 2,
      noise: NO_NOISE_REDUCTION,
      dr: 400,
      highlight: signed(-15),
      shadow: 5,
      chrome: 3,
      color: 10,
    },
  ],
  ["HIGH CONTRAST", { sim: 1, priority: 2 }],
  ["", { dr: 0xff_ff }],
];

export function sampleSlots(): Array<Slot> {
  return SAMPLES.map(([name, changes], i) => ({ number: i + 1, name, values: { ...FACTORY, ...changes } }));
}

const isMonochrome = (sim: number) => (sim >= 6 && sim <= 10) || (sim >= 12 && sim <= 15);

/** ほかの設定に止められていて、カメラが書きこみを断る設定 */
function isRefused(prop: number, { sim = 1, priority = 0 }: SlotValues): boolean {
  switch (prop) {
    case 0xd1_90:
    case 0xd1_9d:
    case 0xd1_9e:
      return priority !== 0;
    case 0xd1_96:
    case 0xd1_97:
    case 0xd1_9f:
      return isMonochrome(sim);
    case 0xd1_93:
    case 0xd1_94:
      return !isMonochrome(sim);
  }
  return false;
}

/** WebUSB の端末としてふるまう模擬カメラ。公開されている仕様の返事をまねたもので、実機の代わりにはならない */
export class CameraSimulator implements UsbDevice {
  readonly vendorId = FUJIFILM;
  opened = false;
  configuration: USBConfiguration | null = null;
  readonly slots: Array<Slot>;
  /** 受けとった書きこみ。テストで順番と範囲を確かめる */
  readonly writes: Array<{ prop: number; slot: number; data: Uint8Array }> = [];
  cursor = 1;
  readonly #options: SimulatorOptions;
  #session = false;
  #commands = 0;
  #command: { op: number; transaction: number; params: Array<number> } | null = null;
  #incoming: Array<Uint8Array> = [];
  #expected = 0;
  #receiving = false;
  #outgoing: Array<Uint8Array> = [];
  #unplugged = false;
  #objects = new Map<number, Uint8Array>();
  #hasRaw = false;
  #profile: Uint8Array;

  constructor(options: SimulatorOptions = {}) {
    this.#options = options;
    this.slots = structuredClone(options.slots ?? sampleSlots());
    this.#session = options.staleSession === true;
    this.#profile = new Uint8Array(625);
    const view = new DataView(this.#profile.buffer);
    view.setUint16(0, 29, true);
    view.setInt32(509 + 6 * 4, 200, true);
    view.setInt32(509 + 8 * 4, 1, true);
  }

  unplug(): void {
    this.#unplugged = true;
    this.opened = false;
  }

  async #pause(): Promise<void> {
    if (this.#options.delay) {
      await new Promise((resolve) => void setTimeout(resolve, this.#options.delay));
    }
    if (this.#unplugged) {
      throw new DOMException("The device was disconnected.", "NotFoundError");
    }
  }

  async open(): Promise<void> {
    await this.#pause();
    this.opened = true;
  }

  async close(): Promise<void> {
    this.opened = false;
  }

  async selectConfiguration(): Promise<void> {
    await this.#pause();
    const endpoints = [
      { endpointNumber: 1, direction: "in", type: "bulk", packetSize: PACKET },
      { endpointNumber: 2, direction: "out", type: "bulk", packetSize: PACKET },
    ];
    const alternate = { interfaceClass: 6, interfaceSubclass: 1, interfaceProtocol: 1, endpoints };
    // 画面が読む欄だけを持つ
    this.configuration = {
      configurationValue: 1,
      interfaces: [{ interfaceNumber: 0, alternate, alternates: [alternate], claimed: false }],
    } as unknown as USBConfiguration;
  }

  async claimInterface(): Promise<void> {
    await this.#pause();
  }

  async releaseInterface(): Promise<void> {
    await this.#pause();
  }

  async transferOut(_endpoint: number, data: BufferSource): Promise<USBOutTransferResult> {
    await this.#pause();
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
      : new Uint8Array(data).slice();
    this.#receive(bytes);
    return { status: "ok", bytesWritten: bytes.length };
  }

  async transferIn(_endpoint: number, length: number): Promise<USBInTransferResult> {
    await this.#pause();
    if (this.#options.garbleAfterWrites !== undefined && this.writes.length >= this.#options.garbleAfterWrites) {
      return { status: "ok", data: new DataView(new Uint8Array(4).buffer) };
    }
    if (this.#options.silentAfter !== undefined && this.#commands > this.#options.silentAfter) {
      return new Promise<never>(() => undefined);
    }
    if (this.#commands === this.#options.lateReplyAt) {
      return new Promise<never>(() => undefined);
    }
    const next = this.#outgoing[0] ?? new Uint8Array(0);
    const part = next.slice(0, length);
    if (part.length === next.length) {
      this.#outgoing.shift();
    } else {
      this.#outgoing[0] = next.slice(length);
    }
    return { status: "ok", data: new DataView(part.buffer) };
  }

  #receive(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.#receiving) {
      this.#incoming.push(bytes);
      this.#expected -= bytes.length;
      this.#tryFinish(bytes.length);
      return;
    }
    if (bytes.length === 0) {
      return;
    }
    const view = new DataView(bytes.buffer);
    const type = view.getUint16(4, true);
    const op = view.getUint16(6, true);
    const transaction = view.getUint32(8, true);
    if (type === CONTAINER.command) {
      this.#commands++;
      const params = Array.from({ length: (bytes.length - HEADER) / 4 }, (_, i) =>
        view.getUint32(HEADER + i * 4, true),
      );
      this.#command = { op, transaction, params };
      if (!([OP.setProperty, OP.sendRaw, OP.sendRawInfo] as Array<number>).includes(op)) {
        this.#run(op, transaction, params);
      }
      return;
    }
    this.#incoming = [bytes.subarray(HEADER)];
    this.#receiving = true;
    this.#expected = view.getUint32(0, true) - bytes.length;
    this.#tryFinish(bytes.length);
  }

  /** パケットがいっぱいのまま終わると、まだ続きがあるものとして、短いパケットか空のパケットを待つ */
  #tryFinish(last: number): void {
    if (this.#expected <= 0 && (last === 0 || last % PACKET !== 0)) {
      this.#finishData();
    }
  }

  #finishData(): void {
    this.#receiving = false;
    this.#expected = 0;
    const size = this.#incoming.reduce((sum, part) => sum + part.length, 0);
    const data = new Uint8Array(size);
    let at = 0;
    for (const part of this.#incoming) {
      data.set(part, at);
      at += part.length;
    }
    this.#incoming = [];
    const command = this.#command;
    if (command) {
      this.#respond(command.transaction, this.#store(command.op, command.params[0] ?? 0, data));
    }
  }

  #respond(current: number, code: number, op = 0, data?: Uint8Array): void {
    const { staleReplyAfter = Infinity } = this.#options;
    const transaction = this.#commands > staleReplyAfter ? current - 1 : current;
    if (data) {
      this.#outgoing.push(container(CONTAINER.data, op, transaction, data));
    }
    this.#outgoing.push(container(CONTAINER.response, code, transaction, new Uint8Array(0)));
  }

  #run(op: number, transaction: number, params: Array<number>): void {
    if (op === OP.openSession) {
      if (this.#session) {
        return this.#respond(transaction, SESSION_ALREADY_OPEN);
      }
      if (transaction !== 0) {
        return this.#respond(transaction, 0x20_06);
      }
      this.#session = true;
      return this.#respond(transaction, OK);
    }
    if (op === OP.closeSession) {
      this.#session = false;
      return this.#respond(transaction, OK);
    }
    if (!this.#session) {
      return this.#respond(transaction, 0x20_03);
    }
    const data = this.#read(op, params[0] ?? 0);
    if (data) {
      this.#respond(transaction, OK, op, data);
    } else {
      this.#respond(transaction, NOT_SUPPORTED);
    }
  }

  #read(op: number, param: number): Uint8Array | null {
    if (op === OP.deviceInfo) {
      return this.#deviceInfo();
    }
    if (op === OP.objectHandles) {
      return words32([this.#objects.size, ...this.#objects.keys()]);
    }
    if (op === OP.object) {
      return this.#objects.get(param) ?? null;
    }
    if (op !== OP.getProperty) {
      return null;
    }
    const slot = this.slots[this.cursor - 1];
    if (!slot) {
      return null;
    }
    if (param === PROP.mode) {
      return word16(this.#options.mode ?? 6);
    }
    if (param === PROP.slot) {
      return word16(this.cursor);
    }
    // 名前のない枠は、空の文字列ではなく終わりの記号だけを返す
    if (param === PROP.name) {
      return slot.name ? encodeString(slot.name) : Uint8Array.of(1, 0, 0);
    }
    if (param === PROP.rawProfile) {
      return this.#hasRaw ? this.#profile : null;
    }
    const prop = SETTING_PROPS.find((key) => PROP[key] === param);
    if (prop && this.cursor === this.#options.blank) {
      return word16(0xff_ff);
    }
    // Dレンジ優先が働いている間、ダイナミックレンジは本当の値を返さない
    if (prop === "dr" && slot.values.priority !== 0) {
      return word16(0xff_ff);
    }
    const word = prop && slot.values[prop];
    return word === undefined ? null : word16(word);
  }

  #store(op: number, param: number, data: Uint8Array): number {
    if (op === OP.sendRawInfo) {
      return OK;
    }
    if (op === OP.sendRaw) {
      this.#hasRaw = true;
      return OK;
    }
    if (param === PROP.slot) {
      if (!this.#options.stuckSlot) {
        this.cursor = readWord16(data);
      }
      return OK;
    }
    this.writes.push({ prop: param, slot: this.cursor, data });
    if (this.writes.length === this.#options.unplugAfterWrites) {
      this.unplug();
    }
    if (this.writes.length === this.#options.busyAt) {
      return DEVICE_BUSY;
    }
    const slot = this.slots[this.cursor - 1];
    if (!slot) {
      return GENERAL_ERROR;
    }
    const { spill } = this.#options;
    const other = spill && this.slots[spill.slot - 1];
    if (other) {
      other.values[spill.prop] = spill.word;
    }
    if (param === PROP.name) {
      slot.name = decodeString(data);
      return OK;
    }
    if (param === PROP.rawProfile) {
      this.#profile = data;
      return OK;
    }
    if (param === PROP.rawStart) {
      this.#objects.set(this.#objects.size + 1, this.#options.jpeg ?? Uint8Array.of(0xff, 0xd8, 0xff, 0xd9));
      return OK;
    }
    const prop = SETTING_PROPS.find((key) => PROP[key] === param);
    if (!prop) {
      return NOT_SUPPORTED;
    }
    if (this.#options.refuse === prop) {
      return INVALID_VALUE;
    }
    // 実機と同じく、いま働いていない設定への書きこみは断る
    if (isRefused(param, slot.values)) {
      return ACCESS_DENIED;
    }
    if (this.#options.ignore !== prop) {
      slot.values[prop] = readWord16(data);
    }
    return OK;
  }

  #deviceInfo(): Uint8Array {
    const parts = [
      Uint8Array.of(100, 0, 6, 0, 0, 0, 100, 0),
      encodeString("fujifilm.co.jp: 1.0;"),
      Uint8Array.of(0, 0),
      new Uint8Array(20),
      encodeString("FUJIFILM"),
      encodeString(this.#options.model ?? "X-T5"),
      encodeString(this.#options.firmware ?? "4.32"),
      encodeString("SIMULATED"),
    ];
    const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  }
}
