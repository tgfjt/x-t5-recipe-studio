export interface Notice {
  id: number;
  text: string;
  kind: "done" | "problem";
  action?: { label: string; run: () => void };
  /** 次の編集で意味を失う知らせ。残しておくと「元に戻す」が別の編集を取り消してしまう */
  untilEdit: boolean;
}

/** 画面の下に 1 つだけ出す短い知らせ */
class Notices {
  current: Notice | null = $state(null);
  #id = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  show(text: string, options: { kind?: Notice["kind"]; action?: Notice["action"]; untilEdit?: boolean } = {}): void {
    clearTimeout(this.#timer);
    const { kind = "done", action, untilEdit = false } = options;
    this.current = { id: ++this.#id, text, kind, action, untilEdit };
    this.hold(false);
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
    if (this.current?.untilEdit) {
      this.close();
    }
  }

  close(): void {
    clearTimeout(this.#timer);
    this.current = null;
  }
}

export const notices = new Notices();
