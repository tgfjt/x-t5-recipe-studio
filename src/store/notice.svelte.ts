export interface Notice {
  id: number;
  /** 出している間に言語を変えても合うように、文は表示するときに作る */
  text: () => string;
  kind: "done" | "problem";
  action?: { label: () => string; run: () => void };
  /** 次の編集で意味を失う知らせ。残しておくと「元に戻す」が別の編集を取り消してしまう */
  untilEdit: boolean;
  /** 「元に戻す」を押さないまま、知らせが消えたとき */
  settled?: () => void;
  /** 何かを消した知らせ。知らせが消えたあとも、次の編集までは ⌘Z で戻せる */
  removed: boolean;
}

/** 画面の下に 1 つだけ出す短い知らせ */
class Notices {
  current: Notice | null = $state(null);
  #id = 0;
  #restore: (() => void) | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(
    text: () => string,
    options: Partial<Pick<Notice, "kind" | "action" | "untilEdit" | "settled" | "removed">> = {},
  ): void {
    this.close();
    const { kind = "done", untilEdit = false, action, settled, removed = false } = options;
    this.current = { id: ++this.#id, text, kind, action, untilEdit, settled, removed };
    if (removed) {
      this.#restore = action?.run ?? null;
    }
    this.hold(false);
  }

  /** 知らせの中のボタンを押したとき */
  act(): void {
    const { current } = this;
    clearTimeout(this.#timer);
    this.current = null;
    if (current?.removed) {
      this.#restore = null;
    }
    current?.action?.run();
  }

  /** ⌘Z。最後にしたことが削除なら、消したものを戻す */
  restore(): boolean {
    if (this.current?.removed) {
      this.act();
      return true;
    }
    const restore = this.#restore;
    this.#restore = null;
    restore?.();
    return restore !== null;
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

  /** レシピを編集したとき */
  edited(): void {
    // 削除のあとに編集したら、⌘Z はその編集を取り消す
    this.#restore = null;
    if (this.current) {
      this.current.removed = false;
    }
    if (this.current?.untilEdit || this.current?.kind === "problem") {
      this.close();
    }
  }

  /** 別の作業を始めたとき。前の作業の失敗を残さない */
  moveOn(): void {
    if (this.current?.kind === "problem") {
      this.close();
    }
  }

  close(): void {
    const { current } = this;
    clearTimeout(this.#timer);
    this.current = null;
    if (current?.settled) {
      // ファイルごと消えるので、もう戻せない
      this.#restore = null;
    }
    current?.settled?.();
  }
}

export const notices = new Notices();
