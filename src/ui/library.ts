import { isBackupFile } from "../camera/backup.ts";
import { RecipeFileError, parseRecipeFile, writeRecipeFile } from "../recipe/recipe.ts";
import type { Recipe } from "../recipe/recipe.ts";
import { toHash } from "../recipe/link.ts";
import { download, fileName } from "../store/download.ts";
import { camera } from "../store/camera.svelte.ts";
import { notices } from "../store/notice.svelte.ts";
import type { NoticePart } from "../store/notice.svelte.ts";
import type { Failure } from "../text/ja.ts";
import { photos } from "../store/photos.svelte.ts";
import { recipes } from "../store/recipes.svelte.ts";
import { i18n } from "../text/i18n.svelte.ts";
import { chooseFiles } from "./files.ts";

function explain(file: File, { problem }: RecipeFileError): Failure {
  const { failures, settings } = i18n.t;
  const names: Record<string, string> = settings;
  switch (problem.kind) {
    case "bad-value":
      return failures.badValue(file.name, problem.recipe, names[problem.key] ?? problem.key);
    case "missing-value":
      return failures.missingValue(file.name, problem.recipe, names[problem.key] ?? problem.key);
    case "no-settings":
      return failures.noSettings(file.name, problem.recipe);
    case "newer-version":
      return failures.newerFile(file.name);
    case "empty":
      return failures.emptyFile(file.name);
    default:
      return failures.notJson(file.name);
  }
}

interface Read {
  done: Array<() => NoticePart>;
  failed: Array<() => NoticePart>;
  undo: Array<() => Promise<void>>;
}

/** レシピとバックアップのファイルを読み込み、結果の文と、取り消す操作を返す */
async function readJson(files: ReadonlyArray<File>, onlyBackups: boolean): Promise<Read> {
  const read: Read = { done: [], failed: [], undo: [] };
  let added = 0;
  let same = 0;
  for (const file of files) {
    const text = await file.text().catch(() => null);
    if (text === null) {
      read.failed.push(() => i18n.t.failures.fileUnreadable(file.name));
      continue;
    }
    if (onlyBackups || isBackupFile(text)) {
      const line = await camera.loadBackup(file);
      (typeof line() === "string" ? read.done : read.failed).push(line);
      continue;
    }
    try {
      const result = await recipes.import(parseRecipeFile(text));
      if (!result) {
        read.failed.push(() => i18n.t.failures.recipeNotAdded);
        continue;
      }
      added += result.added.length;
      same += result.same;
      if (!result.isComplete) {
        read.failed.push(() => i18n.t.failures.marksNotImported);
      }
      if (result.undo) {
        read.undo.push(result.undo);
      }
    } catch (error) {
      if (!(error instanceof RecipeFileError)) {
        throw error;
      }
      read.failed.push(() => explain(file, error));
    }
  }
  if (added + same > 0) {
    read.done.unshift(() => {
      const { imported, importedSame, importedNothing } = i18n.t.library;
      if (added === 0) {
        return importedNothing(same);
      }
      return same > 0 ? importedSame(added, same) : imported(added);
    });
  }
  return read;
}

/** レシピ、バックアップ、写真のファイルを読み込む。from は、どのボタンから選んだか。いくつあっても、結果は 1 つの知らせにまとめる */
export async function openFiles(files: ReadonlyArray<File>, from: "any" | "recipe" | "backup" = "any"): Promise<void> {
  if (files.length === 0) {
    return;
  }
  notices.close();
  const json = files.filter((file) => from !== "any" || /\.json$/i.test(file.name));
  const pictures = files.filter((file) => !json.includes(file));
  const { done, failed, undo } = await readJson(json, from === "backup");
  if (pictures.length > 0) {
    failed.push(...(await photos.open(pictures)));
  }
  const lines = [...done, ...failed];
  if (lines.length === 0) {
    return;
  }
  const undoAll = async () => {
    for (const run of undo.toReversed()) {
      await run();
    }
  };
  const text = () => lines.map((line) => line());
  const kind = failed.length > 0 ? "problem" : "done";
  if (undo.length > 0) {
    notices.removed(text, undoAll, { kind });
  } else {
    notices.show(text, { kind });
  }
}

export async function importRecipes(): Promise<void> {
  await openFiles(await chooseFiles(".json,application/json", true), "recipe");
}

export function exportRecipes(list: ReadonlyArray<Recipe>): void {
  const [only] = list;
  const name = list.length === 1 && only ? only.name : `recipes-${list.length}`;
  download(`${fileName(name)}.json`, writeRecipeFile(list));
}

/** いま写真に当てている内容を、保存していなくても書き出す */
export function currentRecipe(): Recipe {
  return {
    id: "",
    name: recipes.name,
    tags: recipes.tags,
    favorite: recipes.source?.favorite ?? false,
    settings: recipes.settings,
    builtIn: false,
    createdAt: 0,
    updatedAt: 0,
  };
}

export async function copyLink(): Promise<void> {
  const url = new URL(location.href);
  url.hash = toHash(currentRecipe());
  try {
    await navigator.clipboard.writeText(url.href);
    notices.show(() => i18n.t.recipe.shared);
  } catch {
    notices.fail(() => i18n.t.failures.linkNotCopied);
  }
}
