/** ブラウザのダウンロードとして保存する */
export function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** ファイル名に使えない文字を除く */
export function fileName(name: string): string {
  return name.replaceAll(/[\\/:*?"<>|]/g, "-").trim() || "recipe";
}
