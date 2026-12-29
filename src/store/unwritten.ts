const PREFIX = "test-strip.unwritten.";

/** 付けたらすぐに画面へ出し、あとから保存が終わるもの */
export interface MarkChange {
  recipe: string;
  favorite?: boolean;
  /** タグは、足したものと外したものだけを書く。一覧を丸ごと書くと、あとから付けたタグを消してしまう */
  added?: ReadonlyArray<string>;
  removed?: ReadonlyArray<string>;
}

/**
 * IndexedDB への保存が終わる前にページが閉じられても、変更を失わないための控え。
 * すぐに書ける localStorage に置き、保存が終わったら消す。返した関数を呼ぶと消える
 */
export function noteUnwritten(change: MarkChange): () => void {
  const key = `${PREFIX}${Date.now()}.${crypto.randomUUID()}`;
  try {
    replaceOlder(change);
    localStorage.setItem(key, JSON.stringify(change));
  } catch {
    // 控えを残せなくても、保存は続ける
  }
  return () => forget(key);
}

const notes = (): Array<[key: string, text: string]> =>
  (Object.entries(localStorage) as Array<[string, string]>)
    .filter(([key]) => key.startsWith(PREFIX))
    .toSorted(([a], [b]) => a.localeCompare(b));

/** 閉じたタブに残った控えのうち、同じお気に入りと同じタグについての古い内容を消す。ほかのタグの控えは残す */
function replaceOlder({ recipe, favorite, added = [], removed = [] }: MarkChange): void {
  const touched = new Set([...added, ...removed]);
  for (const [key, text] of notes()) {
    const old = read(text);
    if (old?.recipe !== recipe) {
      continue;
    }
    const rest = (tags: ReadonlyArray<string> = []) => tags.filter((tag) => !touched.has(tag));
    const kept: MarkChange = {
      recipe,
      ...(old.favorite !== undefined && favorite === undefined && { favorite: old.favorite }),
      added: rest(old.added),
      removed: rest(old.removed),
    };
    if (kept.favorite === undefined && !kept.added?.length && !kept.removed?.length) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify(kept));
    }
  }
}

function forget(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // 残せなかったなら、消すものもない
  }
}

const texts = (value: unknown): Array<string> =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

function read(text: string): MarkChange | null {
  try {
    const { recipe, favorite, added, removed } = JSON.parse(text) as Partial<Record<keyof MarkChange, unknown>>;
    if (typeof recipe !== "string") {
      return null;
    }
    return {
      recipe,
      ...(typeof favorite === "boolean" && { favorite }),
      added: texts(added),
      removed: texts(removed),
    };
  } catch {
    return null;
  }
}

/** 前に開いたときに、保存が終わらなかった変更を、古い順に取り出す */
export function takeUnwritten(): Array<MarkChange> {
  try {
    return notes().flatMap(([key, text]) => {
      forget(key);
      return read(text) ?? [];
    });
  } catch {
    return [];
  }
}
