const PREFIX = "test-strip.unwritten.";

/** 付けたらすぐに画面へ出し、あとから保存が終わるもの */
export interface MarkChange {
  recipe: string;
  favorite?: boolean;
  tags?: ReadonlyArray<string>;
}

/**
 * IndexedDB への保存が終わる前にページが閉じられても、変更を失わないための控え。
 * すぐに書ける localStorage に置き、保存が終わったら消す。返した関数を呼ぶと消える
 */
export function noteUnwritten(change: MarkChange): () => void {
  const key = `${PREFIX}${Date.now()}.${crypto.randomUUID()}`;
  try {
    localStorage.setItem(key, JSON.stringify(change));
  } catch {
    // 控えを残せなくても、保存は続ける
  }
  return () => forget(key);
}

function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 残せなかったなら、消すものもない
  }
}

function read(text: string): MarkChange | null {
  try {
    const { recipe, favorite, tags } = JSON.parse(text) as Partial<Record<keyof MarkChange, unknown>>;
    if (typeof recipe !== "string") {
      return null;
    }
    return {
      recipe,
      ...(typeof favorite === "boolean" && { favorite }),
      ...(Array.isArray(tags) && { tags: tags.filter((tag) => typeof tag === "string") }),
    };
  } catch {
    return null;
  }
}

/** 前に開いたときに、保存が終わらなかった変更を、古い順に取り出す */
export function takeUnwritten(): Array<MarkChange> {
  try {
    const found = (Object.entries(localStorage) as Array<[string, string]>)
      .filter(([key]) => key.startsWith(PREFIX))
      .toSorted(([a], [b]) => a.localeCompare(b));
    return found.flatMap(([key, text]) => {
      forget(key);
      return read(text) ?? [];
    });
  } catch {
    return [];
  }
}
