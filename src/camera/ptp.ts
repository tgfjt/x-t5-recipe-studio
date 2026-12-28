/** PTP（ISO 15740）の入れものと文字列。値はすべてリトルエンディアン */

export const OP = {
  deviceInfo: 0x10_01,
  openSession: 0x10_02,
  closeSession: 0x10_03,
  objectHandles: 0x10_07,
  object: 0x10_09,
  getProperty: 0x10_15,
  setProperty: 0x10_16,
  /** FUJIFILM 独自。RAW をカメラの一時領域へ送る */
  sendRawInfo: 0x90_0c,
  sendRaw: 0x90_0d,
} as const;

export const OK = 0x20_01;
/** Device_Busy */
export const BUSY = 0x20_19;
export const SESSION_ALREADY_OPEN = 0x20_1e;
export const DEVICE_BUSY = 0x20_19;

export const HEADER = 12;
export const CONTAINER = { command: 1, data: 2, response: 3 } as const;

export interface PtpResponse {
  code: number;
  data: Uint8Array<ArrayBuffer>;
}

export function container(
  type: number,
  code: number,
  transaction: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HEADER + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, bytes.length, true);
  view.setUint16(4, type, true);
  view.setUint16(6, code, true);
  view.setUint32(8, transaction, true);
  bytes.set(payload, HEADER);
  return bytes;
}

export function words32(values: ReadonlyArray<number>): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(values.length * 4);
  const view = new DataView(bytes.buffer);
  values.forEach((value, i) => view.setUint32(i * 4, value, true));
  return bytes;
}

export function word16(value: number): Uint8Array<ArrayBuffer> {
  return Uint8Array.of(value & 0xff, (value >> 8) & 0xff);
}

export function readWord16(data: Uint8Array): number {
  if (data.length !== 2) {
    throw new RangeError("PTP: expected a 16-bit value");
  }
  return (data[0] ?? 0) | ((data[1] ?? 0) << 8);
}

/** 長さ（終わりの NUL を含む文字数）に続けて UTF-16LE。空の文字列は長さ 0 だけ */
export function encodeString(text: string): Uint8Array<ArrayBuffer> {
  if (text === "") {
    return Uint8Array.of(0);
  }
  if (text.length > 254 || text.includes("\0")) {
    throw new RangeError("PTP: string does not fit");
  }
  const bytes = new Uint8Array(1 + (text.length + 1) * 2);
  bytes[0] = text.length + 1;
  for (let i = 0; i < text.length; i++) {
    bytes.set(word16(text.charCodeAt(i)), 1 + i * 2);
  }
  return bytes;
}

export function decodeString(data: Uint8Array): string {
  const count = data[0] ?? 0;
  if (data.length !== 1 + count * 2) {
    throw new RangeError("PTP: malformed string");
  }
  const text = new TextDecoder("utf-16le").decode(data.subarray(1));
  const end = text.indexOf("\0");
  return end === -1 ? text : text.slice(0, end);
}

export interface DeviceInfo {
  manufacturer: string;
  model: string;
  firmware: string;
}

/** 製造番号は読みとばす。アプリのどこにも残さない */
export function parseDeviceInfo(data: Uint8Array): DeviceInfo {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8;
  const string = () => {
    const from = at;
    at += 1 + view.getUint8(at) * 2;
    return decodeString(data.subarray(from, at)).trim();
  };
  string();
  at += 2;
  for (let list = 0; list < 5; list++) {
    at += 4 + view.getUint32(at, true) * 2;
  }
  const manufacturer = string();
  const model = string().replace(/^FUJIFILM\s+/i, "");
  const firmware = string().replace(/^Ver\.?\s*/i, "");
  return { manufacturer, model, firmware };
}
