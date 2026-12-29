import type { Backup } from "../camera/camera.ts";
import type { RawPixels } from "../photo/pixels.ts";
import type { Sim } from "../recipe/settings.ts";
import type { Recipe } from "../recipe/recipe.ts";

export interface StoredPhoto {
  id: string;
  name: string;
  addedAt: number;
  kelvin: number;
  model: string | null;
  shot: Sim | null;
  /** 一覧に出す小さな写真。RAF は現像前の画素、ほかは画像ファイルのまま */
  small: RawPixels | Blob;
  /** 一覧から外した時刻。取り消せる間は、どのタブもファイルを消さない */
  removedAt?: number;
}

/** バックアップをとった理由 */
export interface BackupReason {
  kind: "written" | "restored" | "checked" | "renamed";
  slot: number;
  /** 入れようとしたレシピの名前。名前の変更では、新しい登録名 */
  name: string;
  /** 前の書きこみが途中で止まっていて、slot の中身が書きかけだった */
  half: boolean;
}

export interface StoredBackup extends Backup {
  id: string;
  /** ファイルから読みこんだものにはない */
  reason?: BackupReason;
}

/** 書きこみを始めたしるし。登録ごとに 1 つ持ち、照合まで終わったら消す */
export interface PendingWrite {
  /** C1〜C7 */
  id: string;
  slot: number;
  /** 「変更前の設定」。書きかけのまま何度やりなおしても変えない */
  backupId: string;
  /** 途中で止まった操作 */
  kind?: BackupReason["kind"];
  /** 途中で止まったのではなく、照合で違いが出た。other は、登録していないのに変わっていた枠 */
  cause?: "mismatch" | "other";
}

/** 付属レシピのお気に入りと、付け直したタグ */
export interface Mark {
  id: string;
  tags?: Array<string>;
}

/** 書きこみを確かめた機種とファームウェアの組 */
interface Checked {
  id: string;
  at: number;
}

interface Stores {
  recipes: Recipe;
  marks: Mark;
  photos: StoredPhoto;
  backups: StoredBackup;
  pending: PendingWrite;
  checked: Checked;
}
type StoreName = keyof Stores;

const NAMES: ReadonlyArray<StoreName> = ["recipes", "marks", "photos", "backups", "pending", "checked"];
const VERSION = 1;

let opening: Promise<IDBDatabase> | undefined;

async function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("test-strip", VERSION);
    request.addEventListener("upgradeneeded", () => {
      for (const name of NAMES) {
        if (!request.result.objectStoreNames.contains(name)) {
          request.result.createObjectStore(name, { keyPath: "id" });
        }
      }
    });
    request.addEventListener("success", () => {
      const db = request.result;
      // 別のタブが新しい版で開くときは、道をあける
      db.addEventListener("versionchange", () => {
        db.close();
        opening = undefined;
      });
      resolve(db);
    });
    request.addEventListener("error", () => reject(request.error ?? new Error("indexedDB")));
    request.addEventListener("blocked", () => reject(new Error("indexedDB: blocked")));
  });
  opening.catch(() => (opening = undefined));
  return opening;
}

async function run<T>(
  name: StoreName,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => { readonly result: T; readonly error: DOMException | null },
): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(name, mode, { durability: "strict" });
    const request = work(transaction.objectStore(name));
    // 書きこみは、要求の成功ではなくトランザクションの完了を待つ
    transaction.addEventListener("complete", () => resolve(request.result));
    transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("indexedDB: aborted")));
    transaction.addEventListener("error", () => reject(transaction.error ?? request.error ?? new Error("indexedDB")));
  });
}

export const db = {
  /** まだ書かれていないものも含めて、今の内容を見てから書きかえる。change が null を返せば消す */
  async revise<N extends StoreName>(
    name: N,
    id: string,
    change: (stored: Stores[N] | null) => Stores[N] | null,
  ): Promise<void> {
    await run(name, "readwrite", (store) => {
      const reading = store.get(id) as IDBRequest<Stores[N] | undefined>;
      reading.addEventListener("success", () => {
        const next = change(reading.result ?? null);
        if (next) {
          store.put(next);
        } else {
          store.delete(id);
        }
      });
      return reading;
    });
  },
  async all<N extends StoreName>(name: N): Promise<Array<Stores[N]>> {
    return run<Array<Stores[N]>>(name, "readonly", (store) => store.getAll() as IDBRequest<Array<Stores[N]>>);
  },
  async put<N extends StoreName>(name: N, value: Stores[N]): Promise<void> {
    await run(name, "readwrite", (store) => store.put(value));
  },
  async putAll<N extends StoreName>(name: N, values: ReadonlyArray<Stores[N]>): Promise<void> {
    await run(name, "readwrite", (store) => {
      let last: IDBRequest<IDBValidKey> | IDBRequest<number> = store.count();
      for (const value of values) {
        last = store.put(value);
      }
      return last;
    });
  },
  async remove(name: StoreName, id: string): Promise<void> {
    await run(name, "readwrite", (store) => store.delete(id));
  },
  /** 消したときの中身を返す。ほかのタブが先に消していれば null */
  async take<N extends StoreName>(name: N, id: string): Promise<Stores[N] | null> {
    let taken: Stores[N] | null = null;
    await run(name, "readwrite", (store) => {
      const reading = store.get(id) as IDBRequest<Stores[N] | undefined>;
      reading.addEventListener("success", () => {
        taken = reading.result ?? null;
        store.delete(id);
      });
      return reading;
    });
    return taken;
  },
  /**
   * 今の中身を読み、change が返した中身で置きかえる。読んでから書くまでに、ほかのタブは割りこめない。
   * change が null を返したときと、もとがなくなっていたときは、何も書かずに null を返す
   */
  async amend<N extends StoreName>(
    name: N,
    id: string,
    change: (stored: Stores[N]) => Stores[N] | null,
  ): Promise<Stores[N] | null> {
    let next: Stores[N] | null = null;
    await run(name, "readwrite", (store) => {
      const reading = store.get(id) as IDBRequest<Stores[N] | undefined>;
      reading.addEventListener("success", () => {
        next = reading.result ? change(reading.result) : null;
        if (next) {
          store.put(next);
        }
      });
      return reading;
    });
    return next;
  },
  /** バックアップを消す。途中で止まった登録や、ほかのタブが今書いている登録を戻すのに要るものは、消さずに false を返す */
  async discardBackup(id: string): Promise<boolean> {
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["backups", "pending"], "readwrite", { durability: "strict" });
      const marks = transaction.objectStore("pending").getAll() as IDBRequest<Array<PendingWrite>>;
      marks.addEventListener("success", () => {
        const isFree = marks.result.every(({ backupId }) => backupId !== id);
        if (isFree) {
          transaction.objectStore("backups").delete(id);
        }
        transaction.addEventListener("complete", () => resolve(isFree));
      });
      transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("indexedDB: aborted")));
      transaction.addEventListener("error", () => reject(transaction.error ?? new Error("indexedDB")));
    });
  },
  /**
   * カメラに書きはじめるしるしを、書く前の内容といっしょに残す。
   * 前の書きこみが止まったままなら、そのときのしるしを変えずに返す。
   * goal は、いま戻そうとしている内容。途中で止まっても、戻す先はこれのままにする
   */
  async begin(
    backup: StoredBackup,
    slot: number,
    goal: StoredBackup = backup,
  ): Promise<{ backup: StoredBackup; pending: PendingWrite }> {
    const id = `C${slot}`;
    const database = await open();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(["backups", "pending"], "readwrite", { durability: "strict" });
      const marks = transaction.objectStore("pending");
      const earlier = marks.get(id) as IDBRequest<PendingWrite | undefined>;
      earlier.addEventListener("success", () => {
        const { reason } = backup;
        const stored = reason ? { ...backup, reason: { ...reason, half: earlier.result !== undefined } } : backup;
        const pending = earlier.result ?? { id, slot, backupId: goal.id, ...(reason && { kind: reason.kind }) };
        transaction.objectStore("backups").put(stored);
        if (goal !== backup) {
          // ほかのタブで削除されていても、戻す先を失わない
          transaction.objectStore("backups").put(goal);
        }
        marks.put(pending);
        transaction.addEventListener("complete", () => resolve({ backup: stored, pending }));
      });
      transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("indexedDB: aborted")));
      transaction.addEventListener("error", () => reject(transaction.error ?? new Error("indexedDB")));
    });
  },
};

const JUST_ADDED = 10 * 60_000;

/** 読みこんだ写真のファイルは、大きいので OPFS に置く */
async function folder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("photos", { create: true });
}

export const files = {
  async put(id: string, file: Blob): Promise<void> {
    const handle = await (await folder()).getFileHandle(id, { create: true });
    const writable = await handle.createWritable();
    try {
      await writable.write(file);
      await writable.close();
    } catch (error) {
      await writable.abort().catch(() => undefined);
      throw error;
    }
  },
  async get(id: string): Promise<File> {
    return (await (await folder()).getFileHandle(id)).getFile();
  },
  /** 一覧から外したあと、消す前に閉じられて残ったファイルを片づける */
  async keepOnly(ids: ReadonlySet<string>): Promise<void> {
    const photos = await folder();
    for await (const [id, handle] of photos.entries()) {
      // 置いたばかりのファイルは、ほかのタブが一覧に足している途中かもしれない
      if (!ids.has(id) && handle instanceof FileSystemFileHandle) {
        const { lastModified } = await handle.getFile();
        if (Date.now() - lastModified > JUST_ADDED) {
          await photos.removeEntry(id);
        }
      }
    }
  },
  async remove(id: string): Promise<void> {
    await (await folder()).removeEntry(id).catch(() => undefined);
  },
};
