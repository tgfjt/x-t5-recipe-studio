import { BackupFileError, backupFileName, parseBackupFile, writeBackupFile } from "../camera/backup.ts";
import { Camera, CannotRestoreRange, InterruptedWrite } from "../camera/camera.ts";
import type { Backup, CameraInfo } from "../camera/camera.ts";
import { decodeSettings, encodeSettings, toCameraName } from "../camera/properties.ts";
import type { Difference, SettingProp, Slot } from "../camera/properties.ts";
import { developInCamera } from "../camera/raw.ts";
import type { RawStage } from "../camera/raw.ts";
import { CameraSimulator } from "../camera/simulator.ts";
import { CameraError, FUJIFILM, openTransport } from "../camera/usb.ts";
import type { CameraProblem } from "../camera/usb.ts";
import { PRESETS } from "../recipe/presets.ts";
import { DEFAULTS } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { en } from "../text/en.ts";
import { i18n } from "../text/i18n.svelte.ts";
import { db } from "./db.ts";
import type { PendingWrite, StoredBackup } from "./db.ts";
import { download } from "./download.ts";
import { notices } from "./notice.svelte.ts";
import { photos } from "./photos.svelte.ts";
import type { PhotoEntry } from "./photos.svelte.ts";
import { recipes } from "./recipes.svelte.ts";

export type Phase = "idle" | "choosing" | "connecting" | "reading" | "ready" | "writing" | "developing";

export type Result =
  | { kind: "written" | "restored" | "checked"; slot: number; backupId: string }
  | { kind: "mismatch"; slot: number; backupId: string; props: Array<Difference["prop"]> }
  | { kind: "interrupted"; slot: number; backupId: string; problem: CameraProblem }
  | { kind: "locked"; slot: number };

export interface SlotView extends Slot {
  settings: Settings;
  unknown: Array<SettingProp>;
}

type Purpose = "written" | "restored" | "checked";

class CameraStore {
  phase: Phase = $state("idle");
  info: CameraInfo | null = $state(null);
  simulated: boolean = $state(false);
  progress: { done: number; total: number } = $state({ done: 0, total: 1 });
  #slots: Array<Slot> = $state.raw([]);
  readonly slots: Array<SlotView> = $derived(
    this.#slots.map((slot) => ({ ...slot, ...decodeSettings(slot.values, DEFAULTS) })),
  );
  selected: number | null = $state(null);
  readonly slot: SlotView | null = $derived(this.slots.find(({ number }) => number === this.selected) ?? null);
  problem: CameraProblem | null = $state(null);
  result: Result | null = $state(null);
  /** 書いている登録の番号 */
  target: number | null = $state(null);
  stage: RawStage | null = $state(null);
  developed: { photo: string; image: ImageBitmap } | null = $state.raw(null);
  #kept: Array<StoredBackup> = $state.raw([]);
  #rehearsed: Array<StoredBackup> = $state.raw([]);
  /** 模擬カメラのバックアップは、実機のものと混ぜない */
  readonly backups: Array<StoredBackup> = $derived(this.simulated ? this.#rehearsed : this.#kept);
  pending: PendingWrite | null = $state(null);
  #checked: Array<string> = $state([]);
  readonly isChecked: boolean = $derived(this.info !== null && this.#checked.includes(this.#identity()));
  readonly busy: boolean = $derived(!["idle", "ready"].includes(this.phase));

  #camera: Camera | null = null;
  #device: USBDevice | null = null;

  #identity(): string {
    return `${this.simulated ? "simulated " : ""}${this.info?.model} ${this.info?.firmware}`;
  }

  get available(): boolean {
    return "usb" in navigator;
  }

  async start(): Promise<void> {
    if (this.available) {
      navigator.usb.addEventListener("disconnect", ({ device }) => {
        if (device === this.#device && !this.busy) {
          this.#drop("disconnected");
        }
      });
    }
    const [backups, pending, checked] = await Promise.all([db.all("backups"), db.all("pending"), db.all("checked")]);
    this.#kept = backups.toSorted((a, b) => b.takenAt - a.takenAt);
    this.pending = pending[0] ?? null;
    this.#checked = checked.map(({ id }) => id);
  }

  #drop(problem: CameraProblem | null): void {
    void this.#camera?.close();
    this.#camera = null;
    this.#device = null;
    this.info = null;
    this.#slots = [];
    this.selected = null;
    this.phase = "idle";
    this.problem = problem;
  }

  async disconnect(): Promise<void> {
    this.result = null;
    this.#drop(null);
  }

  async connect(simulated: boolean): Promise<void> {
    if (this.busy) {
      return;
    }
    this.#drop(null);
    this.result = null;
    this.simulated = simulated;
    if (!simulated && !this.available) {
      this.problem = "no-webusb";
      return;
    }
    try {
      this.phase = "choosing";
      const device = simulated ? new CameraSimulator({ delay: 1 }) : await this.#choose();
      if (!simulated) {
        this.#device = device as USBDevice;
      }
      this.phase = "connecting";
      this.#camera = await Camera.identify(await openTransport(device));
      this.info = this.#camera.info;
      if (this.info.supported) {
        await this.#read();
      }
      this.phase = "ready";
      if (this.pending && !simulated) {
        this.selected = this.pending.slot;
      }
    } catch (error) {
      this.#drop(error instanceof CameraError ? error.problem : "protocol");
    }
  }

  async #choose(): Promise<USBDevice> {
    try {
      return await navigator.usb.requestDevice({ filters: [{ vendorId: FUJIFILM }] });
    } catch (error) {
      const chose = error instanceof DOMException && error.name === "NotFoundError";
      throw new CameraError(chose ? "cancelled" : "in-use", "", { cause: error });
    }
  }

  async #read(): Promise<void> {
    this.phase = "reading";
    this.progress = { done: 0, total: 7 };
    this.#slots = (await this.#camera?.read((done, total) => (this.progress = { done, total }))) ?? [];
  }

  async #keep(backup: Backup, slot: number): Promise<string> {
    const stored: StoredBackup = { ...backup, id: crypto.randomUUID() };
    if (this.simulated) {
      this.#rehearsed = [stored, ...this.#rehearsed];
    } else {
      // ここで失敗したら、カメラには何も書かない
      await db.put("backups", stored);
      const pending: PendingWrite = { id: "pending", slot, backupId: stored.id };
      await db.put("pending", pending);
      this.#kept = [stored, ...this.#kept];
      this.pending = pending;
    }
    return stored.id;
  }

  async #clearPending(): Promise<void> {
    this.pending = null;
    await db.remove("pending", "pending").catch(() => undefined);
  }

  async #write(target: Slot, restoring: boolean, purpose: Purpose): Promise<void> {
    const camera = this.#camera;
    if (!camera || this.phase !== "ready") {
      return;
    }
    this.phase = "writing";
    this.target = target.number;
    this.result = null;
    this.problem = null;
    this.progress = { done: 0, total: 15 };
    const slot = target.number;
    let backupId = "";
    try {
      const outcome = await camera.write(target, {
        restoring,
        save: async (backup) => {
          try {
            backupId = await this.#keep(backup, slot);
          } catch (error) {
            notices.show(i18n.t.library.storageFailed, { kind: "problem" });
            throw error;
          }
        },
        progress: (done, total) => (this.progress = { done, total }),
      });
      this.#slots = outcome.slots;
      this.phase = "ready";
      if (outcome.ok) {
        this.result = { kind: purpose, slot, backupId };
        if (!this.simulated) {
          await this.#clearPending();
        }
        if (purpose === "checked") {
          await this.#markChecked();
        }
      } else {
        this.result = { kind: "mismatch", slot, backupId, props: outcome.differences.map(({ prop }) => prop) };
      }
    } catch (error) {
      if (error instanceof CannotRestoreRange) {
        this.result = { kind: "locked", slot };
        this.phase = "ready";
      } else if (error instanceof InterruptedWrite) {
        const { problem } = error.reason;
        // 断られただけなら接続は生きている。つながったまま、元に戻す操作を出す
        if (problem === "refused") {
          this.phase = "ready";
        } else {
          this.#drop(null);
        }
        this.result = { kind: "interrupted", slot, backupId, problem };
      } else if (error instanceof CameraError) {
        this.#drop(error.problem);
      } else {
        this.phase = "ready";
      }
    } finally {
      this.target = null;
    }
  }

  async #markChecked(): Promise<void> {
    const id = this.#identity();
    this.#checked = [...this.#checked, id];
    if (!this.simulated) {
      await db.put("checked", { id, at: Date.now() }).catch(() => undefined);
    }
  }

  /** 今の内容を同じ値のまま書きもどし、変わらないことを確かめる */
  async check(slot: Slot): Promise<void> {
    await this.#write({ number: slot.number, name: slot.name, values: slot.values }, false, "checked");
  }

  async put(number: number, name: string, settings: Settings): Promise<void> {
    if (!this.isChecked) {
      return;
    }
    await this.#write({ number, name, values: encodeSettings(settings) }, false, "written");
  }

  async rename(slot: Slot, name: string): Promise<void> {
    if (!this.isChecked) {
      return;
    }
    await this.#write({ number: slot.number, name, values: {} }, false, "written");
  }

  async restore(number: number, backupId: string): Promise<void> {
    const backup = this.backups.find(({ id }) => id === backupId);
    const saved = backup?.slots.find((slot) => slot.number === number);
    const own =
      backupId === this.pending?.backupId || (this.result?.kind !== "locked" && backupId === this.result?.backupId);
    if (saved && backup?.model === this.info?.model && (this.isChecked || own)) {
      await this.#write(saved, true, "restored");
    }
  }

  async ignorePending(): Promise<void> {
    await this.#clearPending();
  }

  downloadBackup(backup: StoredBackup): void {
    const { id: _id, ...plain } = backup;
    download(backupFileName(plain), writeBackupFile(plain));
  }

  async loadBackup(file: File): Promise<void> {
    const { t } = i18n;
    try {
      const backup: StoredBackup = { ...parseBackupFile(await file.text()), id: crypto.randomUUID() };
      if (this.info && backup.model !== this.info.model) {
        notices.show(t.camera.otherModel(backup.model), { kind: "problem" });
        return;
      }
      if (this.simulated) {
        this.#rehearsed = [backup, ...this.#rehearsed];
        return;
      }
      await db.put("backups", backup);
      this.#kept = [backup, ...this.#kept];
    } catch (error) {
      const text = error instanceof BackupFileError ? t.camera.badBackup : t.library.storageFailed;
      notices.show(text, { kind: "problem" });
    }
  }

  async take(slot: SlotView): Promise<void> {
    const name = slot.name || `C${slot.number}`;
    const recipe = await recipes.add(name, slot.settings, [`C${slot.number}`]);
    if (recipe) {
      notices.show(i18n.t.camera.taken(recipe.name));
    }
  }

  async develop(photo: PhotoEntry, settings: Settings): Promise<void> {
    const camera = this.#camera;
    if (!camera || this.phase !== "ready") {
      return;
    }
    this.phase = "developing";
    this.problem = null;
    try {
      const jpeg = await developInCamera(camera, await photos.rafOf(photo), settings, (stage) => (this.stage = stage));
      const image = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      this.developed = { photo: photo.id, image };
      this.phase = "ready";
    } catch (error) {
      const problem = error instanceof CameraError ? error.problem : "protocol";
      if (problem === "refused" || problem === "forbidden") {
        this.phase = "ready";
        this.problem = problem;
      } else {
        this.#drop(problem);
      }
    } finally {
      this.stage = null;
    }
  }
}

/** カメラの登録名の案。日本語の名前は使えないので、付属レシピの英語名かフィルムシミュレーション名にする */
export function suggestCameraName(name: string, source: string | null, renamed: boolean, settings: Settings): string {
  const preset = renamed ? undefined : PRESETS.find(({ id }) => source === `built-in:${id}`);
  return (
    (preset && toCameraName(en.presets[preset.id]).toUpperCase()) ||
    toCameraName(name) ||
    toCameraName(en.sims[settings.sim])
  );
}

export const camera = new CameraStore();
