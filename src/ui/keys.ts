export const isMac: boolean = navigator.userAgent.includes("Mac");
/** 説明に出すキーの名前 */
export const KEY_NAMES = {
  save: isMac ? "⌘S" : "Ctrl+S",
  undo: isMac ? "⌘Z" : "Ctrl+Z",
  redo: isMac ? "⇧⌘Z" : "Ctrl+Y",
} as const;
