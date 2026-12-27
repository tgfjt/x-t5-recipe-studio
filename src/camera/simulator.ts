import { PRESETS } from "../recipe/presets.ts";
import { DEFAULTS } from "../recipe/settings.ts";
import { DR_AUTO, PROP, SETTING_PROPS, encodeSettings, isAwake } from "./properties.ts";
import type { SettingProp, Slot } from "./properties.ts";
import {
  CONTAINER,
  HEADER,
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
  jpeg?: Uint8Array<ArrayBuffer>;
}

export function sampleSlots(): Array<Slot> {
  const names = ["CLASSIC CHROME", "VELVIA HILLS", "PORTRAIT", "ACROS R", "NIGHT WALK", "", ""];
  const presets = ["dryTown", "ridge", "skin", "blackForest", "lastTrain"];
  return names.map((name, i) => {
    const settings = PRESETS.find((preset) => preset.id === presets[i])?.settings ?? DEFAULTS;
    const values = { ...encodeSettings(DEFAULTS), kelvin: 0, ...encodeSettings(settings) };
    // 何も登録していない枠は、ダイナミックレンジが AUTO
    if (i === 6) {
      values.dr = DR_AUTO;
    }
    return { number: i + 1, name, values };
  });
}

/** WebUSB の端末としてふるまう模擬カメラ。X-T5 の返事のしかたをまねるが、実機の代わりにはならない */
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
    if (bytes.length > 0) {
      this.#receive(bytes);
    }
    return { status: "ok", bytesWritten: bytes.length };
  }

  async transferIn(_endpoint: number, length: number): Promise<USBInTransferResult> {
    await this.#pause();
    if (this.#options.silentAfter !== undefined && this.#commands > this.#options.silentAfter) {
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
    if (this.#expected > 0) {
      this.#incoming.push(bytes);
      this.#expected -= bytes.length;
      if (this.#expected <= 0) {
        this.#finishData();
      }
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
    this.#expected = view.getUint32(0, true) - bytes.length;
    if (this.#expected <= 0) {
      this.#finishData();
    }
  }

  #finishData(): void {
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

  #respond(transaction: number, code: number, op = 0, data?: Uint8Array): void {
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
      this.cursor = readWord16(data);
      return OK;
    }
    this.writes.push({ prop: param, slot: this.cursor, data });
    if (this.writes.length === this.#options.unplugAfterWrites) {
      this.unplug();
    }
    const slot = this.slots[this.cursor - 1];
    if (!slot) {
      return GENERAL_ERROR;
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
    if (prop !== "kelvin" && !isAwake(prop, slot.values)) {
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
