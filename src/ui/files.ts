export const PHOTO_TYPES = ".raf,.RAF,image/jpeg,image/png,image/webp,image/avif";

/** ファイルを選ぶ画面を開く。選ばずに閉じたら空の配列 */
export async function chooseFiles(accept: string, multiple = false): Promise<Array<File>> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
}
