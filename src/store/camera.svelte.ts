import { BackupFileError, backupFileName, parseBackupFile, writeBackupFile } from "../camera/backup.ts";
import { Camera, CannotRestore, InterruptedWrite, SUPPORTED_MODEL, lostBy } from "../camera/camera.ts";
import type { Backup, CameraInfo } from "../camera/camera.ts";
import {
  compareSlot,
  decodeSettings,
  encodeSettings,
  canBeCameraName,
  READ_ONLY_PROPS,
  isCameraName,
  toCameraName,
  unrestorable,
} from "../camera/properties.ts";
import type { Difference, SettingProp, Slot, SlotProp, SlotValues } from "../camera/properties.ts";
import { developInCamera } from "../camera/raw.ts";
import type { RawStage } from "../camera/raw.ts";
import { CameraSimulator } from "../camera/simulator.ts";
import { CameraError, FUJIFILM, openTransport } from "../camera/usb.ts";
import type { CameraProblem } from "../camera/usb.ts";
import { PRESETS } from "../recipe/presets.ts";
import { DEFAULTS, isInactive } from "../recipe/settings.ts";
import type { Settings } from "../recipe/settings.ts";
import { en } from "../text/en.ts";
import { TEXTS, i18n } from "../text/i18n.svelte.ts";
import { db } from "./db.ts";
import type { BackupReason, PendingWrite, StoredBackup } from "./db.ts";
import { download } from "./download.ts";
import { notices } from "./notice.svelte.ts";
import type { NoticePart } from "./notice.svelte.ts";
import { photos } from "./photos.svelte.ts";
import type { PhotoEntry } from "./photos.svelte.ts";
import { recipes } from "./recipes.svelte.ts";

export type Phase = "idle" | "choosing" | "connecting" | "reading" | "ready" | "writing" | "developing";

type Undone = "all" | "name" | "restore";

export type Result =
  | { kind: "checked" | "renamed"; slot: number; backupId: string }
  /** tint は、レシピにあってカメラの登録と違うモノクロームカラー。書かないので、カメラで設定してもらう */
  | { kind: "written"; slot: number; backupId: string; recipe: string; tint: Settings | null }
  /** undone は、直前の書きこみの前に戻したとき。name は名前の変更だけ、restore はバックアップから戻した操作を取り消した。null は、選んだバックアップの内容に変えた */
  | { kind: "restored"; slot: number; backupId: string; undone: Undone | null }
  /** others は、書いていないのに変わっていた登録 */
  | {
      kind: "mismatch";
      slot: number;
      backupId: string;
      during: Purpose;
      props: Array<SlotProp>;
      others: Array<{ slot: number; props: Array<SlotProp> }>;
      /** 変わったのに、このアプリでは元に戻せない設定 */
      stuck: Array<{ slot: number; props: Array<SettingProp>; before: SlotValues }>;
    }
  | {
      kind: "interrupted";
      slot: number;
      backupId: string;
      problem: CameraProblem;
      prop: SlotProp | null;
      during: Purpose;
    }
  /** 書く前のバックアップを保存できなかったので、何も書いていない */
  | { kind: "unsaved"; slot: number }
  | { kind: "locked"; slot: number; props: ReadonlyArray<SlotProp> }
  /** バックアップの登録名に、カメラへ書けない文字がある */
  | { kind: "unwritable"; slot: number; name: string; backupId: string };

export interface SlotView extends Slot {
  settings: Settings;
  unknown: Array<SettingProp>;
}

/** 実際のカメラに書いている間だけ持つ鍵。ほかのタブに、途中で止まったのではなく進行中だと伝える */
const WRITING = "test-strip.writing";
/** X-T5にREALA ACEが加わったファームウェア。富士フイルムの更新履歴による */
const REALA_ACE_SINCE = 4;

type Purpose = BackupReason["kind"];

/** カメラへの書きこみの記録を保存する。カメラの操作は続けられるので、失敗したら知らせるだけにする */
const recording = async (saving: Promise<unknown>) =>
  saving.then(
    () => undefined,
    () => notices.fail(() => i18n.t.failures.recordNotSaved),
  );

/** 同じカメラから同じ時刻に読み取ったバックアップ */
const sameBackup = (a: StoredBackup, b: StoredBackup) =>
  a.takenAt === b.takenAt && JSON.stringify(a.slots) === JSON.stringify(b.slots);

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
  /** 一覧の中で開いているバックアップと、その中で選んだ登録の番号 */
  #open: { id: string; slot: number } | null = $state(null);
  readonly opened: (SlotView & { id: string }) | null = $derived.by(() => {
    const open = this.#open;
    const saved = this.backups.find(({ id }) => id === open?.id)?.slots.find(({ number }) => number === open?.slot);
    return open && saved ? { id: open.id, ...saved, ...decodeSettings(saved.values, DEFAULTS) } : null;
  });
  problem: CameraProblem | null = $state(null);
  result: Result | null = $state(null);
  /** 進行中の書きこみ。recipe は、画面に出すレシピの名前 */
  job: { kind: Purpose; slot: number; recipe: string } | null = $state(null);
  #connectedAt = 0;
  stage: RawStage | null = $state(null);
  developed: {
    photo: string;
    recipe: string;
    settings: Settings;
    image: ImageBitmap;
    skipped: Array<SettingProp>;
  } | null = $state.raw(null);
  #kept: Array<StoredBackup> = $state.raw([]);
  #rehearsed: Array<StoredBackup> = $state.raw([]);
  /** 模擬カメラのバックアップは、実機のものと混ぜない */
  readonly backups: Array<StoredBackup> = $derived(this.simulated ? this.#rehearsed : this.#kept);
  #unfinished: Array<PendingWrite> = $state.raw([]);
  #rehearsedUnfinished: Array<PendingWrite> = $state.raw([]);
  /** ほかのタブが今、カメラに書いている */
  #isElsewhere: boolean = $state(false);
  readonly #marks: Array<PendingWrite> = $derived(this.simulated ? this.#rehearsedUnfinished : this.#unfinished);
  /** 途中で止まったままの登録。ほかのタブが書いている間は、止まったのか進行中か分からないので出さない */
  readonly pending: Array<PendingWrite> = $derived(this.#isElsewhere && !this.simulated ? [] : this.#marks);
  #checked: Array<string> = $state([]);
  readonly isChecked: boolean = $derived(this.info !== null && this.#checked.includes(this.#identity()));
  /** 書いていない登録先まで変わった。同じ値を書き直すテストは、変わったあとなら成功してしまうので、つなぎ直すまで書かせない */
  hasStrayed: boolean = $state(false);
  /** 「今の設定のままにする」の取り消しを、もうできなくする関数。実機と練習用カメラを分け、登録先ごとに 1 つ */
  readonly #withdraw = new Map<string, () => void>();
  /** 登録テストに失敗し、まだ元に戻していない登録先 */
  #failed: Array<number> = $state([]);
  /** 書きはじめる前に接続が切れた登録先 */
  untouched: number | null = $state(null);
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
    await this.#recall();
  }

  /** 保存してある記録を読む。ほかのタブで書いた分も見えるように、つなぐたびに読みなおす */
  async #recall(): Promise<void> {
    const [backups, pending, checked] = await Promise.all([db.all("backups"), db.all("pending"), db.all("checked")]);
    this.#kept = backups.toSorted((a, b) => b.takenAt - a.takenAt);
    const held = (await navigator.locks?.query())?.held ?? [];
    this.#unfinished = pending;
    this.#isElsewhere = held.some(({ name }) => name === WRITING);
    if (this.#isElsewhere) {
      // 終わるのを待って、読みなおす
      void navigator.locks.request(WRITING, { mode: "shared" }, () => undefined).then(async () => this.refresh());
    }
    this.#checked = checked.map(({ id }) => id);
  }

  /** ほかのタブで書きこみが途中で止まったときも、案内を出す */
  async refresh(): Promise<void> {
    if (!this.busy) {
      await this.#recall();
    }
  }

  /** 登録先の選択とバックアップは、どちらか 1 つだけを開く。写真で比べる相手を 1 つにする */
  openBackup(backup: StoredBackup | null, slot = backup?.reason?.slot ?? 1): void {
    this.#open = backup && { id: backup.id, slot };
    this.selected = null;
    this.developed = null;
  }

  select(number: number | null): void {
    this.#open = null;
    this.selected = number;
    this.developed = null;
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

  /** 読みおえた結果を閉じる。元に戻す操作が残っていれば、その案内に替わる */
  dismiss(): void {
    this.result = null;
    this.problem = null;
    this.untouched = null;
  }

  async disconnect(): Promise<void> {
    this.result = null;
    this.untouched = null;
    this.#drop(null);
  }

  async connect(simulated: boolean): Promise<void> {
    if (this.busy) {
      return;
    }
    this.#drop(null);
    this.hasStrayed = false;
    this.#failed = [];
    this.result = null;
    this.untouched = null;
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
      if (!simulated) {
        await this.#recall().catch(() => undefined);
      }
      this.#camera = await Camera.identify(await openTransport(device));
      this.info = this.#camera.info;
      this.#connectedAt = Date.now();
      if (this.info.supported) {
        await this.#read();
      }
      this.phase = "ready";
      this.selected = this.pending[0]?.slot ?? null;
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

  /**
   * 書く前の内容を保存する。taken はそのバックアップ、backupId は「変更前の設定」にあたるバックアップの id。
   * 前の書きこみが途中で止まっていればそのときの内容、変更を元に戻している間は goal が「変更前の設定」になる
   */
  async #keep(
    backup: Backup,
    { slot, kind, name }: Omit<BackupReason, "half">,
    goal: StoredBackup | undefined,
  ): Promise<{ taken: string; backupId: string }> {
    const earlier = this.pending.find((item) => item.slot === slot);
    const reason: BackupReason = { kind, slot, name, half: earlier !== undefined };
    const stored: StoredBackup = { ...backup, id: crypto.randomUUID(), reason };
    if (this.simulated) {
      const pending: PendingWrite = earlier ?? { id: `C${slot}`, slot, backupId: goal?.id ?? stored.id, kind };
      this.#rehearsed = [stored, ...this.#rehearsed];
      this.#rehearsedUnfinished = [...this.#rehearsedUnfinished.filter((item) => item !== earlier), pending];
      return { taken: stored.id, backupId: pending.backupId };
    }
    // 空き容量が減ったときに、ブラウザがバックアップを消さないように頼む。断られても、書きこみは続ける
    void navigator.storage?.persist?.().catch(() => undefined);
    // ここで失敗したら、カメラには何も書かない
    const { backup: kept, pending } = await db.begin(stored, slot, goal);
    this.#kept = [kept, ...this.#kept];
    this.#unfinished = [...this.#unfinished.filter((item) => item.slot !== slot), pending];
    return { taken: stored.id, backupId: pending.backupId };
  }

  /** 照合で違いが出た登録を覚える。ページを開き直しても、つなぎ直しても、元に戻せる */
  async #markMismatch(
    slot: number,
    backupId: string,
    purpose: Purpose,
    isWrong: boolean,
    others: { slots: ReadonlyArray<number>; taken: string },
  ): Promise<void> {
    const list = this.pending;
    const marks: Array<PendingWrite> = others.slots.flatMap((number) =>
      list.some((item) => item.slot === number)
        ? []
        : [{ id: `C${number}`, slot: number, backupId: others.taken, cause: "other" }],
    );
    const own = list.find((item) => item.slot === slot);
    if (own && isWrong) {
      marks.push({ ...own, cause: "mismatch", kind: purpose });
    } else if (own && own.backupId === backupId) {
      await this.#settle(slot);
    }
    const slots = new Set(marks.map((item) => item.slot));
    const merge = (items: Array<PendingWrite>) => [...items.filter((item) => !slots.has(item.slot)), ...marks];
    if (this.simulated) {
      this.#rehearsedUnfinished = merge(this.#rehearsedUnfinished);
      return;
    }
    this.#unfinished = merge(this.#unfinished);
    await recording(Promise.all(marks.map(async (mark) => db.put("pending", mark))));
  }

  async #settle(slot: number): Promise<void> {
    if (this.simulated) {
      this.#rehearsedUnfinished = this.#rehearsedUnfinished.filter((item) => item.slot !== slot);
      return;
    }
    const done = this.#unfinished.filter((item) => item.slot === slot);
    this.#unfinished = this.#unfinished.filter((item) => item.slot !== slot);
    await recording(Promise.all(done.map(async ({ id }) => db.remove("pending", id))));
  }

  async #write(
    target: Slot | number,
    purpose: Purpose,
    {
      recipe = "",
      tint = null,
      undone = null,
      goal,
    }: {
      recipe?: string;
      tint?: Settings | null;
      undone?: Undone | null;
      goal?: StoredBackup | undefined;
    } = {},
  ): Promise<void> {
    const camera = this.#camera;
    if (!camera || this.phase !== "ready") {
      return;
    }
    this.phase = "writing";
    const { promise: written, resolve: release } = Promise.withResolvers<void>();
    if (!this.simulated) {
      void navigator.locks?.request(WRITING, async () => written);
    }
    const slot = typeof target === "number" ? target : target.number;
    const name = recipe || (typeof target === "number" ? "" : target.name);
    this.job = { kind: purpose, slot, recipe };
    // 書いたあとに前の中断の記録を戻すと、正しく終わった登録まで中断と出る。
    // ほかの削除も、⌘Z で戻るのは次の作業を始めるまで
    const ignored = `${this.simulated} ${slot}`;
    this.#withdraw.get(ignored)?.();
    this.#withdraw.delete(ignored);
    notices.edited();
    this.result = null;
    this.untouched = null;
    this.problem = null;
    this.progress = { done: 0, total: 15 };
    const wasPending = this.pending.some((item) => item.slot === slot);
    let backupId = "";
    let taken = "";
    let isUnsaved = false;
    try {
      const outcome = await camera.write(target, {
        restoring: purpose === "restored",
        recovering: purpose === "restored" && wasPending,
        save: async (backup) => {
          try {
            ({ taken, backupId } = await this.#keep(backup, { slot, kind: purpose, name }, goal));
          } catch (error) {
            isUnsaved = true;
            throw error;
          }
        },
        progress: (done, total) => (this.progress = { done, total }),
      });
      this.#slots = outcome.slots;
      this.phase = "ready";
      if (outcome.ok) {
        const done = { slot, backupId };
        if (purpose === "written") {
          this.result = { kind: purpose, ...done, recipe, tint };
        } else if (purpose === "restored") {
          this.result = { kind: purpose, ...done, undone };
        } else {
          this.result = { kind: purpose, ...done };
        }
        if (purpose !== "checked") {
          // 登録先の選択を閉じ、終わったことが分かるようにする
          this.select(null);
        }
        // 書きかけの登録は、確かめたり名前を変えたりしても書きかけのまま
        if (!wasPending || purpose === "written" || purpose === "restored") {
          await this.#settle(slot);
        }
        if (purpose === "restored") {
          this.#failed = this.#failed.filter((number) => number !== slot);
        }
        if (purpose === "checked") {
          await this.#markChecked();
        }
      } else {
        const { differences } = outcome;
        const props = differences.filter((item) => item.slot === slot).map(({ prop }) => prop);
        const slotsOf = (list: typeof differences) => [...new Set(list.map((item) => item.slot))];
        const others = slotsOf(differences)
          .filter((number) => number !== slot)
          .map((number) => ({
            slot: number,
            props: differences.filter((item) => item.slot === number).map(({ prop }) => prop),
          }));
        const isStuck = (item: Difference): item is Difference & { prop: SettingProp } =>
          item.prop !== "name" && READ_ONLY_PROPS.has(item.prop);
        const changed = differences.filter(isStuck);
        const stuck = slotsOf(changed).map((number) => {
          const own = changed.filter((item) => item.slot === number);
          return {
            slot: number,
            props: own.map(({ prop }) => prop),
            before: Object.fromEntries(own.map(({ prop, expected }) => [prop, expected])),
          };
        });
        this.result = { kind: "mismatch", slot, backupId, during: purpose, props, others, stuck };
        if (others.length > 0) {
          this.hasStrayed = true;
          await this.#unmarkChecked();
        }
        if (purpose === "checked" && props.length > 0) {
          this.#failed = [...this.#failed, slot];
        }
        // 戻す操作を残すのは、このアプリで戻せる設定が変わった登録だけ
        const wrong = slotsOf(differences.filter((item) => !isStuck(item)));
        await this.#markMismatch(slot, backupId, purpose, wrong.includes(slot), {
          slots: wrong.filter((number) => number !== slot),
          taken,
        });
      }
    } catch (error) {
      if (error instanceof InterruptedWrite) {
        await this.#interrupted(camera, slot, backupId, error.reason, purpose);
        return;
      }
      // 1 文字も書いていないので、このために付けたしるしは外す
      if (backupId && !wasPending) {
        await this.#settle(slot);
      }
      if (isUnsaved) {
        this.result = { kind: "unsaved", slot };
        this.phase = "ready";
      } else if (error instanceof CannotRestore) {
        this.result = { kind: "locked", slot, props: error.props };
        this.phase = "ready";
      } else {
        // 読み取れない返事は、CameraError にならないことがある。黙って終わらせない
        const problem = error instanceof CameraError ? error.problem : "protocol";
        if (problem === "refused") {
          this.phase = "ready";
          this.problem = problem;
        } else {
          this.#drop(problem);
        }
        this.untouched = slot;
      }
    } finally {
      release();
      this.job = null;
    }
  }

  async #interrupted(
    camera: Camera,
    slot: number,
    backupId: string,
    { problem, prop }: CameraError,
    during: Purpose,
  ): Promise<void> {
    // 断られただけなら接続は生きている。今の中身を読みなおし、つながったまま、元に戻す操作を出す
    try {
      if (problem !== "refused") {
        throw new CameraError(problem);
      }
      this.#slots = await camera.read();
      this.phase = "ready";
    } catch {
      this.#drop(null);
    }
    this.result = { kind: "interrupted", slot, backupId, problem, prop, during };
  }

  async #markChecked(): Promise<void> {
    const id = this.#identity();
    this.#checked = [...this.#checked, id];
    if (!this.simulated) {
      // 残せなければ、開き直したあとにもう一度テストしてもらうことになるだけなので、知らせない
      await db.put("checked", { id, at: Date.now() }).catch(() => undefined);
    }
  }

  /** 前に成功していても、テストからやり直してもらう */
  async #unmarkChecked(): Promise<void> {
    const id = this.#identity();
    this.#checked = this.#checked.filter((item) => item !== id);
    if (!this.simulated) {
      await recording(db.remove("checked", id));
    }
  }

  /** 登録テストに失敗したまま、元に戻していない */
  hasFailed(slot: number): boolean {
    return this.#failed.includes(slot);
  }

  /** カメラに今入っている内容を同じ値のまま書きもどし、変わらないことを確かめる */
  async check(slot: number): Promise<void> {
    const now = this.#slots.find(({ number }) => number === slot);
    if (
      now &&
      this.untestable(now).length === 0 &&
      !this.hasStrayed &&
      !this.hasFailed(slot) &&
      !this.isUnfinished(slot)
    ) {
      await this.#write(slot, "checked");
    }
  }

  /** recipe は、画面に出すレシピの名前 */
  async put(number: number, name: string, settings: Settings, recipe: string): Promise<void> {
    // ダイナミックレンジの AUTO は書けない。黙って抜かずに止める
    if (this.isTooOldFor(settings)) {
      return;
    }
    if (!this.isChecked || this.isUnfinished(number) || (settings.dr === "auto" && settings.priority === "off")) {
      return;
    }
    await this.#write({ number, name, values: encodeSettings(settings) }, "written", {
      recipe,
      tint: this.differsInTint(number, settings) ? settings : null,
    });
  }

  async rename(slot: Slot, name: string): Promise<void> {
    if (!this.isChecked || this.isUnfinished(slot.number)) {
      return;
    }
    await this.#write({ number: slot.number, name, values: {} }, "renamed");
  }

  /**
   * 元に戻すボタンが、何の前に戻すか。画面の文と書き込む内容の両方を、これで決める。
   * name は登録名の変更だけ、restore はバックアップから戻した操作、all は登録の内容すべて。null は、選んだバックアップの内容に変える
   */
  undoing(number: number, backupId: string): Undone | null {
    // 途中で止まった登録は、直前の操作が何でも、すべての設定を戻す
    if (this.pending.some((item) => item.slot === number && item.backupId === backupId)) {
      return "all";
    }
    const { result } = this;
    if (!result || !("backupId" in result) || result.slot !== number || result.backupId !== backupId) {
      return null;
    }
    return result.kind === "renamed" ? "name" : result.kind === "restored" ? "restore" : "all";
  }

  async restore(number: number, backupId: string): Promise<void> {
    const backup = this.backups.find(({ id }) => id === backupId);
    const saved = backup?.slots.find((slot) => slot.number === number);
    const undone = this.undoing(number, backupId);
    if (
      saved &&
      backup?.model === this.info?.model &&
      (undone || (this.isChecked && !this.isUnfinished(number) && unrestorable(saved.values).length === 0))
    ) {
      if (!isCameraName(saved.name)) {
        this.result = { kind: "unwritable", slot: number, name: saved.name, backupId };
        return;
      }
      const target = undone === "name" ? { number, name: saved.name, values: {} } : saved;
      await this.#write(target, "restored", { undone, goal: undone ? backup : undefined });
    }
  }

  /** 書くと元に戻せなくなる、今の登録の内容 */
  lostBy(slot: Slot, settings: Settings): Array<SlotProp> {
    return lostBy(encodeSettings(settings), slot);
  }

  /** 書きかけの登録を戻すと失われる、今の値。別のカメラをつないだか、カメラで設定を変えたときにだけある */
  lostByRestoring(backupId: string, number: number): Array<SlotProp> {
    const isSlot = (slot: Slot) => slot.number === number;
    const saved = this.backups.find(({ id }) => id === backupId)?.slots.find(isSlot);
    const now = this.#slots.find(isSlot);
    if (!saved || !now) {
      return [];
    }
    return lostBy(saved.values, now, true).filter((prop) =>
      prop === "name" ? saved.name !== now.name : saved.values[prop] !== now.values[prop],
    );
  }

  /** このアプリで書けない値。あれば、同じ内容を書くだけの登録テストにも使わない */
  untestable(slot: Slot): Array<SlotProp> {
    return [...(isCameraName(slot.name) ? [] : ["name" as const]), ...unrestorable(slot.values)];
  }

  /** カメラのファームウェアが古く、レシピのフィルムシミュレーションがまだない */
  isTooOldFor({ sim }: Settings): boolean {
    return sim === "reala-ace" && Number.parseFloat(this.info?.firmware ?? "") < REALA_ACE_SINCE;
  }

  /** レシピのモノクロームカラーが、登録に入っている値と違う */
  differsInTint(number: number, settings: Settings): boolean {
    const now = this.slots.find((slot) => slot.number === number)?.settings;
    if (!now || isInactive(settings, "monoWarm")) {
      return false;
    }
    const { monoWarm, monoMagenta } = isInactive(now, "monoWarm") ? DEFAULTS : now;
    return settings.monoWarm !== monoWarm || settings.monoMagenta !== monoMagenta;
  }

  /** このバックアップの登録のうち、カメラに書けない値。レシピの登録と同じ条件で止める */
  unwritableIn(backup: StoredBackup, number: number): Array<SettingProp> {
    const saved = backup.slots.find((slot) => slot.number === number);
    return saved ? unrestorable(saved.values) : [];
  }

  /** 今はDレンジ優先が有効で、戻すとOFFになる。上書きされるダイナミックレンジを、あとから戻せない */
  losesDr(backup: StoredBackup, number: number): boolean {
    const saved = backup.slots.find((slot) => slot.number === number);
    return (
      this.hidesDr(number) && saved !== undefined && decodeSettings(saved.values, DEFAULTS).settings.priority === "off"
    );
  }

  /** Dレンジ優先が有効な登録からは、ダイナミックレンジの値を読み取れない */
  hidesDr(number: number): boolean {
    return this.slots.some((slot) => slot.number === number && slot.settings.priority !== "off");
  }

  /** 接続する前に起きたこと。別のカメラをつないだ見こみがある */
  isEarlier(backupId: string): boolean {
    return (this.backups.find(({ id }) => id === backupId)?.takenAt ?? 0) < this.#connectedAt;
  }

  /**
   * 途中で止まったままの枠。元に戻すか、戻さずに続けるかを選ぶまで、新しい内容は書かせない。
   * 書いてしまうと、「変更前」が中断の前なのか、今回の登録の前なのか決まらなくなる
   */
  isUnfinished(slot: number): boolean {
    return this.pending.some((item) => item.slot === slot);
  }

  async ignorePending(slot: number): Promise<void> {
    const mark = this.pending.find((item) => item.slot === slot);
    const { result, simulated } = this;
    if (result?.slot === slot) {
      this.result = null;
    }
    await this.#settle(slot);
    if (!mark) {
      return;
    }
    const ignoredAt = Date.now();
    const undo = async (): Promise<boolean> => {
      // 取り消すまでに、同じ登録へ書いていたら戻さない。今つないでいるのが練習用カメラでも、実機の記録は実機の記録へ戻す
      const list = simulated ? this.#rehearsedUnfinished : this.#unfinished;
      if (list.some((item) => item.slot === slot)) {
        return false;
      }
      // 別のタブで、同じ登録に書き終えていることもある
      const backups = simulated ? this.#rehearsed : await db.all("backups").catch(() => this.#kept);
      if (backups.some(({ reason, takenAt }) => reason?.slot === slot && takenAt >= ignoredAt)) {
        return false;
      }
      if (simulated) {
        this.#rehearsedUnfinished = [...list, mark];
        return true;
      }
      try {
        await db.put("pending", mark);
      } catch {
        notices.fail(() => i18n.t.failures.recordNotSaved);
        return false;
      }
      this.#unfinished = [...this.#unfinished, mark];
      return true;
    };
    const key = `${simulated} ${slot}`;
    this.#withdraw.get(key)?.();
    this.#withdraw.set(
      key,
      notices.removed(() => i18n.t.camera.ignored(`C${slot}`), undo),
    );
  }

  /** 書いていない 6 つの登録が半分以上違えば、別の X-T5 をつないだ見こみが高い。製造番号は保存していないので、中身で見る */
  looksDifferent(backupId: string, slot: number): boolean {
    const saved = this.backups.find(({ id }) => id === backupId)?.slots ?? [];
    const differing = saved.filter((item, i) => {
      const now = this.#slots[i];
      return item.number !== slot && now !== undefined && compareSlot(item, now).length > 0;
    });
    return differing.length >= 3;
  }

  /** ほかの登録先への書きこみで変わったまま */
  isAffected(slot: number): boolean {
    return this.pending.some((item) => item.slot === slot && item.cause === "other");
  }

  /** 書きこみが途中で止まったか、意図しない変化が残っている。登録より先に、元に戻してもらう */
  readonly needsRestore: boolean = $derived(
    this.pending.length > 0 || this.result?.kind === "interrupted" || this.result?.kind === "mismatch",
  );

  /** 書きかけの登録を戻すためのものは消さない */
  isNeeded({ id }: StoredBackup): boolean {
    return this.#marks.some(({ backupId }) => backupId === id);
  }

  async removeBackup(backup: StoredBackup): Promise<void> {
    if (this.isNeeded(backup)) {
      return;
    }
    const { simulated } = this;
    const put = (list: Array<StoredBackup>) => [...list, backup].toSorted((a, b) => b.takenAt - a.takenAt);
    const drop = (list: Array<StoredBackup>) => list.filter(({ id }) => id !== backup.id);
    const undo = async () => {
      if (this.backups.some((item) => sameBackup(item, backup))) {
        return;
      }
      if (simulated) {
        this.#rehearsed = put(this.#rehearsed);
        return;
      }
      await db.put("backups", backup);
      this.#kept = put(this.#kept);
    };
    try {
      if (simulated) {
        this.#rehearsed = drop(this.#rehearsed);
      } else {
        if (!(await db.discardBackup(backup.id))) {
          // 一覧を読んだあとに、ほかのタブが書きはじめた
          notices.fail(() => i18n.t.failures.backupInUse);
          await this.#recall();
          return;
        }
        this.#kept = drop(this.#kept);
      }
    } catch {
      notices.fail(() => i18n.t.failures.backupNotDeleted);
      return;
    }
    if (this.result && "backupId" in this.result && this.result.backupId === backup.id) {
      this.result = null;
    }
    notices.removed(
      () => i18n.t.camera.backupRemoved,
      () => undo().catch(() => notices.fail(() => i18n.t.failures.backupNotAdded)),
    );
  }

  downloadBackup(backup: StoredBackup): void {
    const { id: _id, reason: _reason, ...plain } = backup;
    download(backupFileName(plain, this.simulated), writeBackupFile(plain, this.simulated));
  }

  /** 読み込んだ結果の文を返す。失敗なら Failure */
  async loadBackup(file: File): Promise<() => NoticePart> {
    const text = await file.text().catch(() => null);
    if (text === null) {
      return () => i18n.t.failures.fileUnreadable(file.name);
    }
    try {
      const read = parseBackupFile(text);
      const backup: StoredBackup = { ...read.backup, id: crypto.randomUUID() };
      // 模擬カメラの設定を、実際のカメラに書かない
      if (read.simulated && !this.simulated) {
        return () => i18n.t.failures.simulatedBackup(file.name);
      }
      if (backup.model !== SUPPORTED_MODEL) {
        return () => i18n.t.failures.otherModel(file.name, backup.model);
      }
      if (this.backups.some((item) => sameBackup(item, backup))) {
        return () => i18n.t.camera.backupKnown;
      }
      if (this.simulated) {
        this.#rehearsed = [backup, ...this.#rehearsed];
      } else {
        await db.put("backups", backup);
        this.#kept = [backup, ...this.#kept];
      }
      return () => i18n.t.camera.backupLoaded;
    } catch (error) {
      const isBad = error instanceof BackupFileError;
      return () => (isBad ? i18n.t.failures.badBackup(file.name) : i18n.t.failures.backupNotAdded);
    }
  }

  async take(slot: SlotView): Promise<void> {
    const name = slot.name || `C${slot.number}`;
    await recipes.add(name, slot.settings, [`C${slot.number}`], () => (saved) => {
      const { taken, unknownReplaced, props } = i18n.t.camera;
      const replaced = slot.unknown.map((prop) => props[prop]).join(i18n.lang === "ja" ? "、" : ", ");
      return replaced ? [taken(saved), unknownReplaced(replaced)] : [taken(saved)];
    });
  }

  /** 元に戻す操作をカメラが受け付けないとき、手で設定できるように、バックアップの内容をレシピにする */
  async takeFrom(backupId: string, number: number): Promise<void> {
    const saved = this.backups.find(({ id }) => id === backupId)?.slots.find((slot) => slot.number === number);
    if (saved) {
      await this.take({ ...saved, ...decodeSettings(saved.values, DEFAULTS) });
    }
  }

  async develop(photo: PhotoEntry, settings: Settings, recipe: string): Promise<void> {
    const camera = this.#camera;
    // 模擬カメラは写真を現像できない
    if (!camera || this.simulated || this.phase !== "ready") {
      return;
    }
    this.phase = "developing";
    this.untouched = null;
    this.problem = null;
    this.result = null;
    const raf = await photos.rafOf(photo).catch(() => null);
    if (!raf) {
      this.phase = "ready";
      notices.fail(() => i18n.t.failures.photoMissing);
      return;
    }
    try {
      const { jpeg, skipped } = await developInCamera(camera, raf, settings, (stage) => (this.stage = stage));
      const image = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" })).catch(() => null);
      this.phase = "ready";
      if (!image) {
        notices.fail(() => i18n.t.failures.developUnreadable);
        return;
      }
      this.developed = { photo: photo.id, recipe, settings, image, skipped };
    } catch (error) {
      const problem = error instanceof CameraError ? error.problem : "protocol";
      if (problem === "forbidden") {
        this.phase = "ready";
        notices.fail(() => i18n.t.failures.developForbidden);
      } else if (problem === "refused") {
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

/**
 * カメラの登録名の案。カメラで使えない文字があれば、残った文字だけの意味のない名前にせず、
 * 付属レシピの英語名かフィルムシミュレーション名にする
 */
export function suggestCameraName(name: string, settings: Settings): string {
  const [, base = name, count = ""] = /^(.*?)( \d+)?$/.exec(name) ?? [];
  const preset = PRESETS.find(({ id }) => Object.values(TEXTS).some(({ presets }) => presets[id] === base));
  if (preset) {
    return toCameraName(en.presets[preset.id] + count).toUpperCase();
  }
  return (canBeCameraName(name) && toCameraName(name)) || toCameraName(en.sims[settings.sim]);
}

export const camera = new CameraStore();
