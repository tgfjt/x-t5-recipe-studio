import type { Backup } from "./camera.ts";
import { OPTIONAL_PROPS, SETTING_PROPS, SLOT_COUNT } from "./properties.ts";
import type { Slot, SlotValues } from "./properties.ts";

const FORMAT = "x-t5-recipe-studio/camera-backup";
/** アプリの名前を変える前に書き出したファイル */
const OLD_FORMAT = "test-strip/camera-backup";

/** Date で表せる最後の時刻 */
const LATEST = 8.64e15;

export class BackupFileError extends Error {}

/** ファイルから読んだバックアップ。simulated は、模擬カメラの設定を保存したもの */
export interface BackupFile {
  backup: Backup;
  simulated: boolean;
}

export function writeBackupFile(backup: Backup, simulated = false): string {
  return `${JSON.stringify({ format: FORMAT, version: 1, ...(simulated ? { simulated } : null), ...backup }, null, 2)}\n`;
}

export function backupFileName({ model, takenAt }: Backup, simulated = false): string {
  const at = new Date(takenAt);
  const two = (value: number) => String(value).padStart(2, "0");
  const day = `${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}`;
  return `${model}${simulated ? "_simulated" : ""}_C1-C7_${day}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}.json`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 書きもどせない名前も受けつける。書くときに Camera.write が調べる */
function parseSlot(value: unknown, number: number): Slot {
  if (!isRecord(value) || value.number !== number || typeof value.name !== "string" || !isRecord(value.values)) {
    throw new BackupFileError();
  }
  const values: SlotValues = {};
  for (const prop of SETTING_PROPS) {
    const word = value.values[prop];
    if (word === undefined && OPTIONAL_PROPS.has(prop)) {
      continue;
    }
    if (typeof word !== "number" || !Number.isInteger(word) || word < 0 || word > 0xff_ff) {
      throw new BackupFileError();
    }
    values[prop] = word;
  }
  return { number, name: value.name, values };
}

/** レシピのファイルと取りちがえて選ばれたとき、バックアップとして読めるように見分ける */
export function isBackupFile(text: string): boolean {
  try {
    const data: unknown = JSON.parse(text);
    return isRecord(data) && (data.format === FORMAT || data.format === OLD_FORMAT);
  } catch {
    return false;
  }
}

export function parseBackupFile(text: string): BackupFile {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BackupFileError();
  }
  if (!isRecord(data) || (data.format !== FORMAT && data.format !== OLD_FORMAT) || data.version !== 1) {
    throw new BackupFileError();
  }
  const { model, firmware, takenAt, slots } = data;
  if (typeof model !== "string" || typeof firmware !== "string" || typeof takenAt !== "number") {
    throw new BackupFileError();
  }
  if (!(takenAt >= 0 && takenAt <= LATEST)) {
    throw new BackupFileError();
  }
  if (!Array.isArray(slots) || slots.length !== SLOT_COUNT) {
    throw new BackupFileError();
  }
  const backup = { model, firmware, takenAt, slots: slots.map((slot, i) => parseSlot(slot, i + 1)) };
  return { backup, simulated: data.simulated === true };
}
