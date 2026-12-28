import { PhotoError, isSupportedName, loadFile, loadSample } from "../photo/load.ts";
import type { LoadedPhoto } from "../photo/load.ts";
import type { Pixels } from "../photo/pixels.ts";
import { SAMPLES } from "../photo/samples.ts";
import type { SampleId } from "../photo/samples.ts";
import type { Sim } from "../recipe/settings.ts";
import { i18n, remember, remembered } from "../text/i18n.svelte.ts";
import { db, files } from "./db.ts";
import type { StoredPhoto } from "./db.ts";
import { notices } from "./notice.svelte.ts";
import type { Failure } from "../text/ja.ts";

export interface PhotoEntry {
  id: string;
  kind: "sample" | "raf" | "picture";
  /** サンプルの名前は言語ごとに text/ から引く */
  name: string | null;
  kelvin: number;
  model: string | null;
  /** カメラの JPEG が仕上げられたフィルムシミュレーション */
  shot: Sim | null;
}

const LAST = "test-strip.photo";
const FULL_KEPT = 3;

const samples: Array<PhotoEntry> = SAMPLES.map(({ id, kelvin }) => ({
  id,
  kind: "sample",
  name: null,
  kelvin,
  model: null,
  shot: null,
}));

function entryOf({ id, name, kelvin, model, shot, small }: StoredPhoto): PhotoEntry {
  return { id, kind: small instanceof Blob ? "picture" : "raf", name, kelvin, model, shot };
}

/** 外した写真は消えるまでの間だけ記録に残るので、一覧には出さない */
const listed = (photos: ReadonlyArray<StoredPhoto>) =>
  photos.filter(({ removedAt }) => removedAt === undefined).toSorted((a, b) => b.addedAt - a.addedAt);
/** 外したことを取り消す知らせが、必ず消えている長さ（ミリ秒） */
const UNDOABLE = 60 * 60_000;

class Photos {
  #mine: Array<PhotoEntry> = $state([]);
  readonly all: Array<PhotoEntry> = $derived([...this.#mine, ...samples]);
  #currentId: string = $state(remembered(LAST) ?? SAMPLES[0].id);
  readonly current: PhotoEntry = $derived(this.all.find(({ id }) => id === this.#currentId) ?? samples[0]);
  /** 読みこみ中のファイルの種類 */
  adding: "raf" | "picture" | null = $state(null);
  readonly #stored = new Map<string, StoredPhoto>();
  /** 保存している途中の写真 */
  readonly #saving = new Map<string, Promise<boolean>>();
  /** ブラウザに保存していない写真の、元のファイル。ページを閉じるまで使えるようにする */
  readonly #unsaved = new Map<string, Blob>();
  readonly #small = new Map<string, Promise<Pixels>>();
  readonly #full = new Map<string, Promise<LoadedPhoto>>();

  async start(): Promise<void> {
    const all = await db.all("photos");
    // 取り消せる間に閉じられて残った記録を片づける
    const isOld = ({ removedAt }: StoredPhoto) => removedAt !== undefined && Date.now() - removedAt > UNDOABLE;
    await Promise.all(all.filter(isOld).map(async ({ id }) => db.remove("photos", id))).catch(() => undefined);
    const stored = listed(all);
    for (const photo of stored) {
      this.#remember(photo);
    }
    this.#mine = stored.map(entryOf);
    await files.keepOnly(new Set(all.filter((photo) => !isOld(photo)).map(({ id }) => id))).catch(() => undefined);
  }

  /** ほかのタブで読みこんだり外したりした写真に合わせる */
  async refresh(): Promise<void> {
    if (this.adding) {
      return;
    }
    const stored = listed(await db.all("photos"));
    // 保存できなかった写真は、このタブにだけある
    const own = this.#mine.filter(({ id }) => !this.#stored.has(id));
    for (const photo of stored) {
      if (!this.#stored.has(photo.id)) {
        this.#remember(photo);
      }
    }
    const ids = new Set(stored.map(({ id }) => id));
    // 外したばかりで、まだ元に戻せるものは、記録だけを残す
    this.#mine = [...own, ...stored.map(entryOf)];
    if (!ids.has(this.#currentId) && this.current.id !== this.#currentId) {
      this.select(this.current.id);
    }
  }

  #remember(stored: StoredPhoto): void {
    const { id, small, shot } = stored;
    this.#stored.set(id, stored);
    this.#small.set(
      id,
      small instanceof Blob ? loadFile(small, shot).then(({ pixels }) => pixels) : Promise.resolve(small),
    );
  }

  nameOf({ id, name }: PhotoEntry): string {
    return name ?? i18n.t.samples[id as SampleId];
  }

  select(id: string): void {
    this.#currentId = id;
    remember(LAST, id);
  }

  step(direction: 1 | -1): void {
    const at = this.all.findIndex(({ id }) => id === this.current.id);
    const next = this.all[at + direction];
    if (next) {
      this.select(next.id);
    }
  }

  async small(entry: PhotoEntry): Promise<Pixels> {
    let loading = this.#small.get(entry.id);
    if (!loading) {
      loading = loadSample(`${import.meta.env.BASE_URL}samples/${entry.id}-s.avif`);
      this.#small.set(entry.id, loading);
      loading.catch(() => this.#small.delete(entry.id));
    }
    return loading;
  }

  async full(entry: PhotoEntry): Promise<LoadedPhoto> {
    let loading = this.#full.get(entry.id);
    if (loading) {
      this.#full.delete(entry.id);
    } else {
      loading = this.#load(entry);
    }
    this.#full.set(entry.id, loading);
    loading.catch(() => this.#full.delete(entry.id));
    // RAF は 1 枚で 100MB ほどになるので、近くの数枚だけを残す
    for (const id of [...this.#full.keys()].slice(0, -FULL_KEPT)) {
      this.#full.delete(id);
    }
    return loading;
  }

  async #file(id: string): Promise<Blob> {
    return this.#unsaved.get(id) ?? files.get(id);
  }

  async #load({ id, kind, kelvin }: PhotoEntry): Promise<LoadedPhoto> {
    if (kind !== "sample") {
      return loadFile(await this.#file(id));
    }
    const pixels = await loadSample(`${import.meta.env.BASE_URL}samples/${id}.avif`);
    return { pixels, small: pixels, original: null, kelvin, model: null, shot: null };
  }

  /** 読み込めなかったファイルなど、知らせる文を返す */
  async open(list: ReadonlyArray<File>): Promise<Array<() => Failure>> {
    const problems: Array<() => Failure> = [];
    for (const file of list) {
      problems.push(...(await this.#open(file)));
    }
    return problems;
  }

  async #open(file: File): Promise<Array<() => Failure>> {
    this.adding = /\.raf$/i.test(file.name) ? "raf" : "picture";
    try {
      const loaded = await loadFile(file);
      const stored: StoredPhoto = {
        id: crypto.randomUUID(),
        name: file.name.replace(/\.[^.]+$/, ""),
        addedAt: Date.now(),
        kelvin: loaded.kelvin,
        model: loaded.model,
        shot: loaded.shot,
        small: loaded.small.kind === "camera" ? loaded.small : await toBlob(loaded.small.image),
      };
      this.#small.set(stored.id, Promise.resolve(loaded.small));
      this.#full.set(stored.id, Promise.resolve(loaded));
      this.#mine = [entryOf(stored), ...this.#mine];
      this.select(stored.id);
      this.#unsaved.set(stored.id, file);
      const saving = this.#keep(stored, file);
      this.#saving.set(stored.id, saving);
      const isKept = await saving;
      this.#saving.delete(stored.id);
      if (isKept) {
        this.#unsaved.delete(stored.id);
      }
      return [
        ...(loaded.damaged ? [() => i18n.t.failures.photoDamaged(file.name)] : []),
        ...(isKept ? [] : [() => i18n.t.failures.photoNotStored(file.name)]),
      ];
    } catch (error) {
      // 読み込みの途中で、ファイルが移動されたか、カードが抜かれた
      const isReadable = await file
        .slice(0, 1)
        .arrayBuffer()
        .then(
          () => true,
          () => false,
        );
      if (!isReadable) {
        return [() => i18n.t.failures.fileUnreadable(file.name)];
      }
      const problem = error instanceof PhotoError ? error.problem : "broken";
      // 名前が対応している形式なら、形式が違うのではなく中身が壊れている
      const isBroken = problem === "not-supported" && isSupportedName(file.name);
      return [() => i18n.t.photoProblems[isBroken ? "broken" : problem](file.name)];
    } finally {
      this.adding = null;
    }
  }

  /** 次に開いたときのために保存する。できなくても、今は使える */
  async #keep(stored: StoredPhoto, file: Blob): Promise<boolean> {
    try {
      await files.put(stored.id, file);
      await db.put("photos", stored);
      this.#stored.set(stored.id, stored);
      return true;
    } catch {
      await files.remove(stored.id).catch(() => undefined);
      return false;
    }
  }

  remove(entry: PhotoEntry): void {
    const at = this.all.findIndex(({ id }) => id === entry.id);
    const next = this.all[at + 1];
    const wasCurrent = this.current.id === entry.id;
    this.#mine = this.#mine.filter(({ id }) => id !== entry.id);
    if (wasCurrent) {
      this.select((this.all[at] ?? this.all[0]).id);
    }
    const instead = this.current.id;
    // 保存が終わる前に外しても、記録が残らないようにする
    const saving = this.#saving.get(entry.id);
    const record = async (change: Partial<StoredPhoto>) => {
      await saving;
      const stored = this.#stored.get(entry.id);
      if (stored) {
        await db.put("photos", { ...stored, ...change });
      }
    };
    const putBack = () => {
      if (this.#mine.some(({ id }) => id === entry.id)) {
        return;
      }
      // 外したあとに読みこんだ写真は残し、もとの位置に入れる
      const place = this.#mine.findIndex(({ id }) => id === next?.id);
      this.#mine = this.#mine.toSpliced(place === -1 ? this.#mine.length : place, 0, entry);
      if (wasCurrent && this.current.id === instead) {
        this.select(entry.id);
      }
    };
    let isKept = false;
    const forget = async () => {
      if (isKept) {
        return;
      }
      await saving;
      this.#small.delete(entry.id);
      this.#full.delete(entry.id);
      this.#unsaved.delete(entry.id);
      this.#stored.delete(entry.id);
      void db.remove("photos", entry.id).catch(() => undefined);
      void files.remove(entry.id).catch(() => undefined);
    };
    notices.removed(
      () => i18n.t.photo.removed(this.nameOf(entry)),
      () => i18n.t.recipe.undone,
      () => {
        putBack();
        void record({}).catch(() => notices.fail(() => i18n.t.failures.photoNotPutBack));
      },
      // 取り消せる間は、ファイルを消さない
      () => void forget(),
    );
    void record({ removedAt: Date.now() }).catch(() => {
      // 開き直すと一覧に戻ってしまうので、外さなかったことにする
      isKept = true;
      putBack();
      notices.fail(() => i18n.t.failures.photoNotRemoved);
    });
  }

  /** カメラに現像させるための、元の RAF */
  async rafOf(entry: PhotoEntry): Promise<Uint8Array> {
    return new Uint8Array(await (await this.#file(entry.id)).arrayBuffer());
  }
}

async function toBlob(image: ImageBitmap): Promise<Blob> {
  const canvas = new OffscreenCanvas(image.width, image.height);
  canvas.getContext("2d")?.drawImage(image, 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
}

export const photos = new Photos();
