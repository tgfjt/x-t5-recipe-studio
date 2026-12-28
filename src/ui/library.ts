import { RecipeFileError, parseRecipeFile, writeRecipeFile } from "../recipe/recipe.ts";
import type { Recipe } from "../recipe/recipe.ts";
import { toHash } from "../recipe/link.ts";
import { download, fileName } from "../store/download.ts";
import { notices } from "../store/notice.svelte.ts";
import { photos } from "../store/photos.svelte.ts";
import { recipes } from "../store/recipes.svelte.ts";
import { i18n } from "../text/i18n.svelte.ts";
import { chooseFiles } from "./files.ts";

function explain(file: File, { problem }: RecipeFileError): string {
  const { problems } = i18n.t.library;
  const settings: Record<string, string> = i18n.t.settings;
  const reason = () => {
    switch (problem.kind) {
      case "bad-value":
        return problems["bad-value"](problem.recipe, settings[problem.key] ?? problem.key);
      case "no-settings":
        return problems["no-settings"](problem.recipe);
      default:
        return problems[problem.kind];
    }
  };
  return problems.of(file.name, reason());
}

/** レシピのファイルを読み込み、結果の文と、増えたレシピを返す */
async function readRecipes(
  files: ReadonlyArray<File>,
): Promise<{ done: (() => string) | null; failed: Array<() => string>; added: Array<Recipe> }> {
  const added: Array<Recipe> = [];
  const failed: Array<() => string> = [];
  let same = 0;
  for (const file of files) {
    try {
      const result = await recipes.import(parseRecipeFile(await file.text()));
      if (result) {
        added.push(...result.added);
        same += result.same;
      } else {
        failed.push(() => i18n.t.library.storageFailed);
      }
    } catch (error) {
      if (!(error instanceof RecipeFileError)) {
        throw error;
      }
      failed.push(() => explain(file, error));
    }
  }
  const isEmpty = added.length === 0 && same === 0;
  const done = () => {
    const { imported, importedSame, importedNothing } = i18n.t.library;
    if (added.length === 0) {
      return importedNothing(same);
    }
    return same > 0 ? importedSame(added.length, same) : imported(added.length);
  };
  return { done: isEmpty ? null : done, failed, added };
}

/** レシピと写真のファイルを読み込む。onlyRecipes なら、すべてレシピとして読む。いくつあっても、結果は 1 つの知らせにまとめる */
export async function openFiles(files: ReadonlyArray<File>, onlyRecipes = false): Promise<void> {
  if (files.length === 0) {
    return;
  }
  notices.close();
  const json = files.filter((file) => onlyRecipes || /\.json$/i.test(file.name));
  const pictures = files.filter((file) => !json.includes(file));
  const { done, failed, added } = await readRecipes(json);
  if (pictures.length > 0) {
    failed.push(...(await photos.open(pictures)));
  }
  const lines = [done, ...failed].filter((line) => line !== null);
  if (lines.length > 0) {
    notices.show(() => lines.map((line) => line()).join("\n"), {
      kind: failed.length > 0 ? "problem" : "done",
      action:
        added.length > 0 ? { label: () => i18n.t.recipe.undone, run: () => void recipes.withdraw(added) } : undefined,
    });
  }
}

export async function importRecipes(): Promise<void> {
  await openFiles(await chooseFiles(".json,application/json", true), true);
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
    notices.show(() => i18n.t.recipe.shareFailed, { kind: "problem" });
  }
}
