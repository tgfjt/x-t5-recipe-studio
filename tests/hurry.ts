import { afterAll, beforeAll, vi } from "vite-plus/test";

/** カメラの処理を待つ時間を縮める。順番は変わらない */
export function hurry(): void {
  const later = globalThis.setTimeout;
  beforeAll(() => {
    vi.stubGlobal("setTimeout", (run: () => void, ms = 0) => later(run, ms / 40));
  });
  afterAll(() => {
    vi.stubGlobal("setTimeout", later);
  });
}
