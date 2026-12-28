export const isMac: boolean = navigator.userAgent.includes("Mac");
export const isWindows: boolean = navigator.userAgent.includes("Windows");
/** 説明に出すキーの名前 */
export const KEY_NAMES = {
  save: isMac ? "⌘S" : "Ctrl+S",
  undo: isMac ? "⌘Z" : "Ctrl+Z",
  redo: isMac ? "⇧⌘Z" : "Ctrl+Y",
} as const;

/** ⌘S / Ctrl+S。文字を入力している欄からも、画面全体のキー操作へ渡す */
export const isSave = (event: KeyboardEvent): boolean =>
  !event.isComposing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s";
