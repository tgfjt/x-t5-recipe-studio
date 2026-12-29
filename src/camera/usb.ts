import { CONTAINER, HEADER, OK, OP, SESSION_ALREADY_OPEN, container, encodeString, words32 } from "./ptp.ts";
import type { PtpResponse } from "./ptp.ts";
import type { SlotProp } from "./properties.ts";
import { CAMERA_NAME_MAX, PROP, SETTING_PROPS, SLOT_COUNT, isWritable } from "./properties.ts";

export const FUJIFILM = 0x04_cb;
const CHUNK = 512 * 1024;
const MAX_REPLY = 256 * 1024 * 1024;

/** アプリが使う範囲の WebUSB。模擬カメラも同じ形を持つ */
export type UsbDevice = Pick<
  USBDevice,
  | "vendorId"
  | "opened"
  | "configuration"
  | "open"
  | "close"
  | "selectConfiguration"
  | "claimInterface"
  | "releaseInterface"
  | "transferIn"
  | "transferOut"
>;

export type CameraProblem =
  /** ブラウザに WebUSB がない */
  | "no-webusb"
  /** 選択の画面を閉じた */
  | "cancelled"
  /** ほかのアプリが使っている、または権限がない */
  | "in-use"
  /** 接続モードが違う */
  | "wrong-mode"
  | "not-fujifilm"
  | "timeout"
  | "disconnected"
  /** カメラが断った */
  | "refused"
  /** 決まりにない返事 */
  | "protocol"
  /** バックアップの間に、カメラで設定が変わった */
  | "changed"
  /** このアプリが許していない書きこみ */
  | "forbidden";

export class CameraError extends Error {
  readonly problem: CameraProblem;
  readonly detail: string;
  /** カメラが受け付けなかった設定 */
  readonly prop: SlotProp | null;
  constructor(
    problem: CameraProblem,
    detail = "",
    { prop = null, ...options }: ErrorOptions & { prop?: SlotProp | null } = {},
  ) {
    super(detail ? `${problem}: ${detail}` : problem, options);
    this.problem = problem;
    this.detail = detail;
    this.prop = prop;
  }
}

export interface Transport {
  request(op: number, params?: ReadonlyArray<number>, data?: Uint8Array): Promise<PtpResponse>;
  /** 書きこみを許す。確かめた機種だけに使う */
  allowWrites(): void;
  close(): Promise<void>;
}

const hex = (value: number) => `0x${value.toString(16)}`;

const READS = new Set<number>([OP.deviceInfo, OP.objectHandles, OP.object, OP.getProperty]);

/** 送ってよい書きこみを、プロパティと値の組で確かめる。画面側に誤りがあっても、ここから先へは進まない */
export function checkWrite(op: number, params: ReadonlyArray<number>, data: Uint8Array): void {
  // RAF をカメラの一時領域へ送る。カスタム登録には触れない
  if ((op === OP.sendRawInfo && data.length < 128) || (op === OP.sendRaw && params.length === 0)) {
    return;
  }
  if (op !== OP.setProperty || params.length !== 1) {
    throw new CameraError("forbidden", hex(op));
  }
  const [prop] = params as [number];
  if (prop === PROP.name) {
    const text = new TextDecoder("utf-16le").decode(data.subarray(1)).replace(/\0$/, "");
    const encoded = encodeString(text);
    if (/^[ -~]*$/.test(text) && text.length <= CAMERA_NAME_MAX && encoded.length === data.length) {
      return;
    }
  } else if (prop === PROP.rawProfile) {
    // 29 項目の表で、フィルムシミュレーションとダイナミックレンジが X-T5 にある値のもの
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const field = (index: number) => view.getInt32(509 + index * 4, true);
    if (
      data.length === 625 &&
      view.getUint16(0, true) === 29 &&
      isWritable("sim", field(8)) &&
      isWritable("dr", field(6))
    ) {
      return;
    }
  } else if (data.length === 2) {
    const word = (data[0] ?? 0) | ((data[1] ?? 0) << 8);
    if (prop === PROP.slot && word >= 1 && word <= SLOT_COUNT) {
      return;
    }
    if (prop === PROP.rawStart && word === 0) {
      return;
    }
    const setting = SETTING_PROPS.find((key) => PROP[key] === prop);
    if (setting && isWritable(setting, word)) {
      return;
    }
  }
  throw new CameraError("forbidden", hex(prop));
}

interface Ports {
  interfaceNumber: number;
  input: number;
  output: number;
  packetSize: number;
}

function findPorts(device: UsbDevice): Ports {
  for (const { interfaceNumber, alternate } of device.configuration?.interfaces ?? []) {
    if (alternate.interfaceClass !== 6 || alternate.interfaceSubclass !== 1) {
      continue;
    }
    const bulk = alternate.endpoints.filter((endpoint) => endpoint.type === "bulk");
    const input = bulk.find((endpoint) => endpoint.direction === "in");
    const output = bulk.find((endpoint) => endpoint.direction === "out");
    if (input && output) {
      return {
        interfaceNumber,
        input: input.endpointNumber,
        output: output.endpointNumber,
        packetSize: output.packetSize,
      };
    }
  }
  throw new CameraError("wrong-mode");
}

function translate(error: unknown): CameraError {
  if (error instanceof CameraError) {
    return error;
  }
  if (error instanceof DOMException) {
    if (error.name === "NotFoundError" || error.name === "NetworkError") {
      return new CameraError("disconnected", error.message, { cause: error });
    }
    if (error.name === "SecurityError" || error.name === "InvalidStateError") {
      return new CameraError("in-use", error.message, { cause: error });
    }
  }
  return new CameraError("protocol", error instanceof Error ? error.message : String(error), { cause: error });
}

export interface UsbOptions {
  /** 1 回の転送を待つ時間（ミリ秒） */
  timeout?: number;
}

export async function openTransport(device: UsbDevice, { timeout = 8000 }: UsbOptions = {}): Promise<Transport> {
  if (device.vendorId !== FUJIFILM) {
    throw new CameraError("not-fujifilm");
  }
  let ports: Ports;
  try {
    if (!device.opened) {
      await device.open();
    }
    if (!device.configuration) {
      await device.selectConfiguration(1);
    }
    ports = findPorts(device);
    await device.claimInterface(ports.interfaceNumber);
  } catch (error) {
    if (device.opened) {
      await device.close().catch(() => undefined);
    }
    if (error instanceof CameraError) {
      throw error;
    }
    // Windows ではドライバー、macOS では「写真」などのアプリが先に使っているとここに来る
    throw new CameraError("in-use", error instanceof Error ? error.message : "", { cause: error });
  }
  const session = new UsbTransport(device, ports, timeout);
  try {
    await session.open();
  } catch (error) {
    await session.close();
    throw error;
  }
  return session;
}

class UsbTransport implements Transport {
  readonly #device: UsbDevice;
  readonly #ports: Ports;
  readonly #timeout: number;
  #transaction = 0;
  #writable = false;
  #lost: CameraError | null = null;
  #closed = false;
  /** 命令は 1 つずつ。前の返事を読みおえるまで次を送らない */
  #tail: Promise<unknown> = Promise.resolve();

  constructor(device: UsbDevice, ports: Ports, timeout: number) {
    this.#device = device;
    this.#ports = ports;
    this.#timeout = timeout;
  }

  async open(): Promise<void> {
    let { code } = await this.#queue(OP.openSession, [1]);
    if (code === SESSION_ALREADY_OPEN) {
      // 前の接続が閉じられずに残っている。閉じてから開きなおす
      await this.#queue(OP.closeSession, []);
      this.#transaction = 0;
      ({ code } = await this.#queue(OP.openSession, [1]));
    }
    if (code !== OK) {
      throw new CameraError("refused", `OpenSession ${hex(code)}`);
    }
  }

  allowWrites(): void {
    this.#writable = true;
  }

  async request(op: number, params: ReadonlyArray<number> = [], data?: Uint8Array): Promise<PtpResponse> {
    if (data) {
      if (!this.#writable) {
        throw new CameraError("forbidden", hex(op));
      }
      checkWrite(op, params, data);
    } else if (!READS.has(op)) {
      throw new CameraError("forbidden", hex(op));
    }
    return this.#queue(op, params, data?.slice());
  }

  async #queue(op: number, params: ReadonlyArray<number>, data?: Uint8Array): Promise<PtpResponse> {
    const run = this.#tail.then(async () => {
      if (this.#lost) {
        throw this.#lost;
      }
      if (this.#closed) {
        throw new CameraError("disconnected");
      }
      try {
        return await this.#exchange(op, params, data);
      } catch (error) {
        // 途中で切れた返事の残りを次の返事と取りちがえないよう、この接続は使わない
        this.#lost = translate(error);
        throw this.#lost;
      }
    });
    this.#tail = run.catch(() => undefined);
    return run;
  }

  async #bounded<T>(action: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new CameraError("timeout")), this.#timeout);
    });
    try {
      return await Promise.race([action, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #send(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    for (let at = 0; at < bytes.length; at += CHUNK) {
      const part = bytes.subarray(at, at + CHUNK);
      const { status, bytesWritten } = await this.#bounded(this.#device.transferOut(this.#ports.output, part));
      if (status !== "ok" || bytesWritten !== part.length) {
        throw new CameraError("protocol", `transferOut ${status}`);
      }
    }
    // パケットの大きさで割りきれるときは、終わりを知らせる空のパケットを送る
    if (bytes.length % this.#ports.packetSize === 0) {
      await this.#bounded(this.#device.transferOut(this.#ports.output, new Uint8Array(0)));
    }
  }

  async #exchange(op: number, params: ReadonlyArray<number>, data?: Uint8Array): Promise<PtpResponse> {
    const transaction = this.#transaction++;
    await this.#send(container(CONTAINER.command, op, transaction, words32(params)));
    if (data) {
      await this.#send(container(CONTAINER.data, op, transaction, data));
    }

    let buffer = new Uint8Array(0);
    let empties = 0;
    const take = async (count: number) => {
      const parts = [buffer];
      let size = buffer.length;
      while (size < count) {
        const { status, data: view } = await this.#bounded(this.#device.transferIn(this.#ports.input, CHUNK));
        if (status !== "ok" || !view) {
          throw new CameraError("protocol", `transferIn ${status ?? ""}`);
        }
        if (view.byteLength === 0 && ++empties > 4) {
          throw new CameraError("protocol", "empty reply");
        }
        parts.push(new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength));
        size += view.byteLength;
      }
      const all = new Uint8Array(size);
      let at = 0;
      for (const part of parts) {
        all.set(part, at);
        at += part.length;
      }
      buffer = all.slice(count);
      return all.slice(0, count);
    };

    let received = new Uint8Array(0);
    for (;;) {
      const head = new DataView((await take(HEADER)).buffer);
      const size = head.getUint32(0, true) - HEADER;
      const type = head.getUint16(4, true);
      const code = head.getUint16(6, true);
      if (size < 0 || size > MAX_REPLY || head.getUint32(8, true) !== transaction) {
        throw new CameraError("protocol", "container");
      }
      const body = await take(size);
      if (type === CONTAINER.response) {
        return { code, data: received };
      }
      if (type !== CONTAINER.data || code !== op) {
        throw new CameraError("protocol", "container type");
      }
      received = body;
    }
  }

  async close(): Promise<void> {
    if (this.#closed) {
      return;
    }
    if (!this.#lost) {
      await this.#queue(OP.closeSession, []).catch(() => undefined);
    }
    this.#closed = true;
    if (!this.#device.opened) {
      return;
    }
    await this.#device.releaseInterface(this.#ports.interfaceNumber).catch(() => undefined);
    await this.#device.close().catch(() => undefined);
  }
}
