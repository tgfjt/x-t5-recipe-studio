import { RecipeFileError, parseRecipeFile, writeRecipeFile } from "../recipe/recipe.ts";
import type { Recipe } from "../recipe/recipe.ts";
import { toHash } from "../recipe/link.ts";
import { download, fileName } from "../store/download.ts";
import { notices } from "../store/notice.svelte.ts";
import { recipes } from "../store/recipes.svelte.ts";
import { i18n } from "../text/i18n.svelte.ts";
import { chooseFiles } from "./files.ts";

export async function importRecipes(files?: ReadonlyArray<File>): Promise<void> {
  for (const file of files ?? (await chooseFiles(".json,application/json"))) {
    try {
      await recipes.import(parseRecipeFile(await file.text()));
    } catch (error) {
      const { problems } = i18n.t.library;
      if (!(error instanceof RecipeFileError)) {
        throw error;
      }
      const { problem } = error;
      const settings: Record<string, string> = i18n.t.settings;
      const text =
        problem.kind === "bad-value"
          ? problems["bad-value"](problem.recipe, settings[problem.key] ?? problem.key)
          : problems[problem.kind];
      notices.show(text, { kind: "problem" });
    }
  }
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
  const { t } = i18n;
  const url = new URL(location.href);
  url.hash = toHash(currentRecipe());
  try {
    await navigator.clipboard.writeText(url.href);
    notices.show(t.recipe.shared);
  } catch {
    notices.show(t.recipe.shareFailed, { kind: "problem" });
  }
}
