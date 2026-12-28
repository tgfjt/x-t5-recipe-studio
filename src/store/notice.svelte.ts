export interface Notice {
  id: number;
  text: string;
  kind: "done" | "problem";
  action?: { label: string; run: () => void };
  /** 次の編集で意味を失う知らせ。残しておくと「元に戻す」が別の編集を取り消してしまう */
  untilEdit: boolean;
  /** 「元に戻す」を押さないまま、知らせが消えたとき */
  settled?: () => void;
}

/** 画面の下に 1 つだけ出す短い知らせ */
class Notices {
  current: Notice | null = $state(null);
  #id = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(text: string, options: Partial<Pick<Notice, "kind" | "action" | "untilEdit" | "settled">> = {}): void {
    this.close();
    const { kind = "done", untilEdit = false, action, settled } = options;
    this.current = { id: ++this.#id, text, kind, action, untilEdit, settled };
    this.hold(false);
  }

  /** 知らせの中のボタンを押したとき */
  act(): void {
    const { current } = this;
    clearTimeout(this.#timer);
    this.current = null;
    current?.action?.run();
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
    current?.settled?.();
  }
}

export const notices = new Notices();
