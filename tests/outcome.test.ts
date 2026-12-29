import { describe, expect, it } from "vite-plus/test";
import type { SlotProp } from "../src/camera/properties.ts";
import type { CameraProblem } from "../src/camera/usb.ts";
import { DEFAULTS } from "../src/recipe/settings.ts";
import type { Result } from "../src/store/camera.svelte.ts";
import { TEXTS } from "../src/text/i18n.svelte.ts";
import type { Failure, Text } from "../src/text/ja.ts";
import { outcomeOf, problemOf } from "../src/ui/outcome.ts";

const langs = Object.entries(TEXTS);
const own = { slot: 3, backupId: "a" };
const purposes = ["checked", "written", "renamed", "restored"] as const;

/** 書き込みの結果として起こりうるものを、組み合わせてすべて作る */
function* results(problems: ReadonlyArray<CameraProblem>): Generator<Result> {
  yield { kind: "checked", ...own };
  yield { kind: "renamed", ...own };
  yield { kind: "written", ...own, recipe: "R", tint: null };
  yield { kind: "written", ...own, recipe: "R", tint: { ...DEFAULTS, sim: "acros", monoWarm: 2 } };
  for (const undone of [null, "all", "name", "restore"] as const) yield { kind: "restored", ...own, undone };
  yield { kind: "unsaved", slot: 3 };
  yield { kind: "locked", slot: 3, props: ["dr"] };
  yield { kind: "locked", slot: 3, props: ["name", "sim"] };
  yield { kind: "unwritable", ...own, name: "é" };
  const before = { imageQuality: 4 };
  const lists: ReadonlyArray<Array<SlotProp>> = [[], ["color"], ["imageQuality"], ["color", "imageQuality"]];
  for (const during of purposes) {
    for (const problem of problems) {
      for (const prop of [null, "sim", "color"] as const) yield { kind: "interrupted", ...own, problem, prop, during };
    }
    for (const props of lists) {
      for (const others of [[], [{ slot: 5, props: ["shadow" as const] }]]) {
        if (props.length + others.length === 0) continue;
        const isStuck = props.includes("imageQuality");
        const stuck = isStuck ? [{ slot: 3, props: ["imageQuality" as const], before }] : [];
        yield { kind: "mismatch", ...own, during, props, others, stuck };
      }
    }
  }
}

const isWritten = (line: string) => line.trim() !== "" && !/undefined|null|\[object/.test(line);

/** 文言の中の、失敗の知らせをすべて */
const failuresIn = (t: Text): Array<[string, Failure]> =>
  Object.entries({ ...t.failures, ...t.photoProblems }).map(([name, failure]) => [
    name,
    typeof failure === "function" ? failure("X", "Y", "Z") : failure,
  ]);

describe.each(langs)("失敗の知らせ（%s）", (_, t) => {
  it("カメラの操作は、どの結果でも、何が起きたか、今の状態、次の操作がそろう", () => {
    const problems = Object.keys(t.camera.problems) as Array<CameraProblem>;
    let count = 0;
    for (const result of results(problems)) {
      for (const isConnected of [true, false]) {
        for (const wasAuto of [true, false]) {
          // 戻せるものがないのは、このアプリで書けない設定だけが変わったとき
          const canRestore = !(result.kind === "mismatch" && result.props.join() === "imageQuality");
          const others = result.kind === "mismatch" ? result.others.map((item) => item.slot) : [];
          const restorable = canRestore ? [result.slot, ...others] : others;
          const now = { isConnected, wasAuto, hidesDr: wasAuto, restorable };
          const { title, state, next, isDone } = outcomeOf(result, now, t);
          const label = JSON.stringify(result);
          expect(isWritten(title), label).toBe(true);
          expect(state.length, label).toBeGreaterThan(0);
          expect(isDone || next.length > 0, label).toBe(true);
          expect([...state, ...next].every(isWritten), label).toBe(true);
          count++;
        }
      }
    }
    expect(count).toBeGreaterThan(500);
  });

  it("接続の失敗も同じ", () => {
    for (const problem of Object.keys(t.camera.problems) as Array<CameraProblem>) {
      for (const untouched of [null, 2]) {
        const { title, state, next } = problemOf(problem, untouched, t);
        expect([title, ...state, ...next].every(isWritten), problem).toBe(true);
      }
    }
  });

  // 前の書き込みが途中で止まったままのことがあるので、カメラ全体が変わっていないとは言い切れない
  it("カメラの設定が変わっていないと言い切る文がない", () => {
    const texts: Array<string> = [];
    const collect = (value: unknown): void => {
      if (typeof value === "string") {
        texts.push(value);
      } else if (typeof value === "function") {
        collect((value as (...names: Array<string>) => string | object)("C2", "X", "Y"));
      } else if (value && typeof value === "object") {
        Object.values(value).forEach(collect);
      }
    };
    collect(t.camera);
    collect(t.failures);
    expect(texts.length).toBeGreaterThan(200);
    const claims = /設定は変わっていません|カスタム登録は変わっていません|(camera’s|custom) settings have not changed/;
    expect(texts.filter((text) => claims.test(text))).toEqual([]);
  });

  it("保存、ファイル、写真の失敗も同じ", () => {
    for (const [name, { title, state, next }] of failuresIn(t)) {
      expect([title, state, next].every(isWritten), name).toBe(true);
    }
  });
});
