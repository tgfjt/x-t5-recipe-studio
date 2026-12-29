import { i18n } from "../text/i18n.svelte.ts";
import type { Failure } from "../text/ja.ts";

/** 失敗は、何が起きたか、今の状態、次の操作の 3 つに分けて出す */
export type NoticePart = string | Failure;

export interface Action {
  label: () => string;
  /** 終わるまで待てるように、非同期の処理は Promise を返す。何も変えなかったときは false */
  run: () => void | boolean | Promise<void | boolean>;
  /** ⌘Z でも同じことができる */
  hasKey?: boolean;
  /** うまくいったときに伝える文 */
  after?: () => string;
}

/** 知らせに付ける「取り消す」 */
export const undoAction = (run: Action["run"], hasKey = false): Action => ({
  label: () => i18n.t.recipe.undone,
  run,
  hasKey,
  after: () => i18n.t.recipe.takenBack,
});

export interface Notice {
  id: number;
  /** 出している間に言語を変えても合うように、文は表示するときに作る */
  text: () => NoticePart | ReadonlyArray<NoticePart>;
  kind: "done" | "problem";
  action?: Action;
  /** 次の編集で意味を失う知らせ。残しておくと「元に戻す」が別の編集を取り消してしまう */
  untilEdit: boolean;
}

/** 取り消せる削除 */
interface Removal {
  /** その削除を伝えている知らせ */
  notice: number;
  action: Action;
  /** もう取り消せなくなったとき */
  settled?: (() => void) | undefined;
  /** 消したあとに編集した。⌘Z はその編集を取り消すが、知らせのボタンでは、まだ戻せる */
  isPast: boolean;
}

interface Options {
  kind?: Notice["kind"];
  action?: Notice["action"] | undefined;
  untilEdit?: boolean;
}

/** 画面の下に 1 つだけ出す短い知らせ */
class Notices {
  current: Notice | null = $state(null);
  #id = 0;
  /** 知らせが消えたあとも、次の編集までは、新しい順に ⌘Z で戻せる */
  #removals: Array<Removal> = [];
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(text: Notice["text"], { kind = "done", untilEdit = false, action }: Options = {}): void {
    this.close();
    this.current = { id: ++this.#id, text, kind, ...(action && { action }), untilEdit };
    this.hold(false);
  }

  fail(text: () => Failure | ReadonlyArray<NoticePart>, options: Omit<Options, "kind"> = {}): void {
    this.show(text, { ...options, kind: "problem" });
  }

  /** 消したことや読み込んだことの知らせ。ボタンでも ⌘Z でも取り消せる。返した関数を呼ぶと、もう取り消せなくなる */
  removed(
    text: Notice["text"],
    putBack: Action["run"],
    { settled, kind = "done" }: { settled?: () => void; kind?: Notice["kind"] } = {},
  ): () => void {
    const action = undoAction(putBack, true);
    this.show(text, { action, kind });
    const notice = this.#id;
    this.#removals.push({ notice, action, settled, isPast: false });
    return () => {
      this.#settle((removal) => removal.notice === notice);
      if (this.current?.id === notice) {
        this.close();
      }
    };
  }

  /** 知らせの中のボタンを押したとき */
  act(): void {
    const { current } = this;
    clearTimeout(this.#timer);
    this.current = null;
    this.#removals = this.#removals.filter(({ notice }) => notice !== current?.id);
    if (current?.action) {
      void this.#run(current.action);
    }
  }

  /** 失敗などの別の知らせが出ていなければ、終わったことを伝える */
  async #run({ run, after }: Action): Promise<void> {
    const isDone = await run();
    if (after && isDone !== false && !this.current) {
      this.show(after);
    }
  }

  /** ⌘Z。最後にしたことが削除なら、消したものを戻す。続けて消したものは、1 つずつ戻る */
  restore(): boolean {
    const last = this.#removals.at(-1);
    if (!last || last.isPast) {
      return false;
    }
    this.#removals = this.#removals.slice(0, -1);
    if (this.current?.id === last.notice) {
      this.close();
    }
    void this.#run(last.action);
    return true;
  }

  /** ポインターやフォーカスが載っている間は消さない */
  hold(on: boolean): void {
    clearTimeout(this.#timer);
    const { current } = this;
    // 問題の知らせは、読みおえた人が自分で閉じる
    if (on || !current || current.kind === "problem") {
      return;
    }
    this.#timer = setTimeout(() => this.close(), current.action ? 9000 : 4000);
  }

  /** レシピを編集したときと、カメラに書きはじめたとき。前の削除は、もう ⌘Z では戻らない */
  edited(): void {
    const shown = this.current?.id;
    this.#removals = this.#removals.map((removal) => ({ ...removal, isPast: true }));
    this.#settle(({ notice }) => notice !== shown);
    if (this.current?.untilEdit || this.current?.kind === "problem") {
      this.close();
    } else if (this.current?.action?.hasKey) {
      const { action } = this.current;
      this.current = { ...this.current, action: { ...action, hasKey: false } };
    }
  }

  /** もう取り消せない削除を片づける */
  #settle(isOver: (removal: Removal) => boolean): void {
    const over = this.#removals.filter(isOver);
    this.#removals = this.#removals.filter((removal) => !over.includes(removal));
    for (const { settled } of over) {
      settled?.();
    }
  }

  /** 別の作業を始めたとき。前の作業の失敗を残さない */
  moveOn(): void {
    if (this.current?.kind === "problem") {
      this.close();
    }
  }

  close(): void {
    clearTimeout(this.#timer);
    this.current = null;
    this.#settle(({ isPast }) => isPast);
  }
}

export const notices = new Notices();
