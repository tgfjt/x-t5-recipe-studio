import type { Failure } from "../text/ja.ts";

/** 失敗は、何が起きたか、今の状態、次の操作の 3 つに分けて出す */
export type NoticePart = string | Failure;

export interface Notice {
  id: number;
  /** 出している間に言語を変えても合うように、文は表示するときに作る */
  text: () => NoticePart | ReadonlyArray<NoticePart>;
  kind: "done" | "problem";
  action?: { label: () => string; run: () => void };
  /** 次の編集で意味を失う知らせ。残しておくと「元に戻す」が別の編集を取り消してしまう */
  untilEdit: boolean;
}

/** 取り消せる削除 */
interface Removal {
  /** その削除を伝えている知らせ */
  notice: number;
  putBack: () => void;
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

  /** 何かを消した知らせ。label は取り消すボタンの名前 */
  removed(text: () => string, label: () => string, putBack: () => void, settled?: () => void): void {
    this.show(text, { action: { label, run: putBack } });
    this.#removals.push({ notice: this.#id, putBack, settled, isPast: false });
  }

  /** 知らせの中のボタンを押したとき */
  act(): void {
    const { current } = this;
    clearTimeout(this.#timer);
    this.current = null;
    this.#removals = this.#removals.filter(({ notice }) => notice !== current?.id);
    current?.action?.run();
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
    last.putBack();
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

  /** レシピを編集したとき。これからの ⌘Z は、その編集を取り消す */
  edited(): void {
    const shown = this.current?.id;
    this.#removals = this.#removals.map((removal) => ({ ...removal, isPast: true }));
    this.#settle(({ notice }) => notice !== shown);
    if (this.current?.untilEdit || this.current?.kind === "problem") {
      this.close();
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
