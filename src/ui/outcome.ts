import { READ_ONLY_PROPS, decodeSettings } from "../camera/properties.ts";
import type { SettingProp, SlotProp, SlotValues } from "../camera/properties.ts";
import type { CameraProblem } from "../camera/usb.ts";
import { DEFAULTS } from "../recipe/settings.ts";
import { signedText, valueText } from "../recipe/values.ts";
import type { Result } from "../store/camera.svelte.ts";
import type { Text } from "../text/ja.ts";

/** カメラの操作の結果。何が起きたか、カメラが今どうなっているか、次に何をすればよいかを、いつも同じ順で出す */
export interface Outcome {
  isDone: boolean;
  title: string;
  state: ReadonlyArray<string>;
  /** うまくいったときは、することがなければ空 */
  next: ReadonlyArray<string>;
}

/** 結果だけでは決まらないこと */
export interface Situation {
  isConnected: boolean;
  /** 登録先のダイナミックレンジを読み取れない */
  hidesDr: boolean;
  /** 変更前のダイナミックレンジが AUTO だった */
  wasAuto: boolean;
  /** このアプリで元に戻せる変化がある登録先 */
  restorable: ReadonlyArray<number>;
}

const c = (slot: number) => `C${slot}`;
export const joined = (names: ReadonlyArray<string>, t: Text): string => names.join(t.lang === "ja" ? "、" : ", ");
export const propNames = (names: ReadonlyArray<SlotProp>, t: Text): string =>
  joined(
    names.map((name) => t.camera.props[name]),
    t,
  );

/** カスタム登録で意味が確かめられている、画質モードの値 */
const IMAGE_QUALITY: Record<number, string> = { 4: "FINE+RAW", 5: "NORMAL+RAW" };

/** 変更前の値。カメラでの呼び名を確かめられた値だけを出す */
function original(names: ReadonlyArray<SettingProp>, before: SlotValues, t: Text): string {
  const { settings } = decodeSettings(before, DEFAULTS);
  const values = names.flatMap((name) => {
    const value =
      name === "imageQuality"
        ? IMAGE_QUALITY[before[name] ?? 0]
        : name === "monoWarm" || name === "monoMagenta"
          ? signedText(settings[name])
          : undefined;
    return value ? [`${t.camera.props[name]} ${value}`] : [];
  });
  return joined(values, t);
}

type Mismatch = Extract<Result, { kind: "mismatch" }>;

/** レシピの設定はすべて合っていて、このアプリが書かない設定だけが変わった */
const isOnlyStuck = ({ during, props }: Mismatch) =>
  (during === "written" || during === "renamed") &&
  props.length > 0 &&
  props.every((prop) => prop !== "name" && READ_ONLY_PROPS.has(prop));

function titleOfMismatch(result: Mismatch, t: Text): string {
  const text = t.camera;
  const at = c(result.slot);
  if (isOnlyStuck(result)) {
    return text.changedOnCamera(at, propNames(result.props, t));
  }
  if (result.during === "checked") {
    return text.checkFailed(at);
  }
  if (result.props.length === 0) {
    return text.mismatchOthers(at, strays(result, t));
  }
  return (result.during === "restored" ? text.mismatchRestored : text.mismatch)(at);
}

const strays = ({ others }: Mismatch, t: Text) =>
  joined(
    others.map((item) => t.camera.settingsOf(c(item.slot), propNames(item.props, t))),
    t,
  );

export function titleOf(result: Result, t: Text): string {
  const text = t.camera;
  const at = c(result.slot);
  switch (result.kind) {
    case "written":
      return text.written(at, result.recipe);
    case "renamed":
      return text.renamed(at);
    case "restored":
      return (result.undone ? text.undone[result.undone] : text.restored)(at);
    case "checked":
      return text.firstDone;
    case "mismatch":
      return titleOfMismatch(result, t);
    case "interrupted":
      return text.interrupted[result.during](at);
    case "unsaved":
      return text.notBackedUp(at);
    case "locked":
      return text.cannotPut(at);
    case "unwritable":
      return text.notRestored(at);
  }
}

/** 登録できない理由と、どうすれば登録できるか */
export const lockedText = (slot: number, names: ReadonlyArray<SlotProp>, t: Text): string =>
  names.length === 1 && names[0] === "dr" ? t.camera.drLocked(c(slot)) : t.camera.locked(c(slot), propNames(names, t));

function mismatched(result: Mismatch, now: Situation, t: Text): Pick<Outcome, "state" | "next"> {
  const text = t.camera;
  const at = c(result.slot);
  const state: Array<string> = [];
  if (isOnlyStuck(result)) {
    state.push(text.othersMatched(at));
  } else if (result.props.length > 0) {
    const during = result.during === "renamed" ? "written" : result.during;
    state.push(text.mismatchBody[during](propNames(result.props, t)));
  }
  if (result.props.length > 0) {
    if (result.others.length > 0) {
      state.push(text.mismatchElsewhere(strays(result, t)));
    }
  } else {
    state.push(result.during === "checked" ? text.mismatchOnlyOthers(at, strays(result, t)) : text.matched(at));
  }
  const next = result.stuck.map(({ slot, props, before }) => {
    const values = original(props, before, t);
    const how = values ? text.originalValues(values) : text.originalUnknown;
    return text.mismatchOnCamera(c(slot), propNames(props, t)) + (t.lang === "ja" ? "" : " ") + how;
  });
  if (now.wasAuto) {
    next.push(text.drWasAuto);
  }
  // 書き込んだ登録先が合っていれば、戻すのはほかの登録先だけ
  const wrong = now.restorable.filter((slot) => result.props.length > 0 || slot !== result.slot);
  const [only] = wrong;
  if (only !== undefined) {
    if (!now.isConnected) {
      next.push(text.problems.disconnected.next, text.restoreLater);
    } else if (wrong.length > 1) {
      next.push(
        text.restoreEach(
          joined(
            wrong.map((slot) => c(slot)),
            t,
          ),
        ),
      );
    } else {
      const isOwn = only === result.slot;
      const how =
        isOwn && isOnlyStuck(result)
          ? text.restoreAlso
          : isOwn && result.during === "restored"
            ? text.restoreAgain
            : text.restoreNow;
      next.push(how(c(only)));
    }
  }
  return { state, next };
}

function interrupted(
  result: Extract<Result, { kind: "interrupted" }>,
  { isConnected }: Situation,
  t: Text,
): Pick<Outcome, "state" | "next"> {
  const text = t.camera;
  const at = c(result.slot);
  const reason = text.problems[result.problem];
  if (result.problem !== "refused") {
    return {
      state: [reason.title + (t.lang === "ja" ? "。" : "."), text.interruptedBody(at)],
      next: isConnected ? [text.restoreNow(at)] : [reason.next, text.restoreLater],
    };
  }
  const state = [
    result.prop ? text.refusedSetting(text.props[result.prop]) : reason.title + (t.lang === "ja" ? "。" : "."),
    text.interruptedBody(at),
  ];
  if (!isConnected) {
    return { state, next: [text.problems.disconnected.next, text.restoreLater] };
  }
  if (result.during === "restored") {
    return { state, next: [text.refusedAgain(at)] };
  }
  const again = text.refusedRetry[result.during](result.prop ? text.props[result.prop] : null);
  return { state, next: [text.refusedAdvice, text.restoreNow(at), again] };
}

export function outcomeOf(result: Result, now: Situation, t: Text): Outcome {
  const text = t.camera;
  const title = titleOf(result, t);
  const at = c(result.slot);
  switch (result.kind) {
    case "written":
      return {
        isDone: true,
        title,
        state: [text.writtenBody],
        next: result.tint ? [text.tintLeft(at, valueText("tint", result.tint, t))] : [],
      };
    case "renamed":
      return { isDone: true, title, state: [text.renamedBody], next: [] };
    case "restored":
      return {
        isDone: true,
        title,
        state: [
          result.undone === "name"
            ? text.renamedBody
            : now.hidesDr
              ? text.restoredExceptDr
              : result.undone === "restore"
                ? text.unrestoredBody
                : text.restoredBody,
        ],
        next: [],
      };
    case "checked":
      return { isDone: true, title, state: [text.firstDoneBody(at)], next: [] };
    case "mismatch":
      return { isDone: false, title, ...mismatched(result, now, t) };
    case "interrupted":
      return { isDone: false, title, ...interrupted(result, now, t) };
    case "unsaved":
      return { isDone: false, title, state: [text.notBackedUpState], next: [text.notBackedUpNext] };
    case "locked":
      return { isDone: false, title, state: [text.nothingWritten], next: [lockedText(result.slot, result.props, t)] };
    case "unwritable":
      return { isDone: false, title, state: [text.unwritableName(result.name)], next: [text.unwritableNext] };
  }
}

/** 書き込みに関わらない、接続や通信の失敗。untouched は、書きはじめる前だった登録先 */
export function problemOf(problem: CameraProblem, untouched: number | null, t: Text): Outcome {
  const { title, next } = t.camera.problems[problem];
  const { nothingWritten, idleWhenLost, untouched: notStarted } = t.camera;
  const state =
    problem === "changed" || (untouched === null && problem !== "disconnected")
      ? nothingWritten
      : untouched === null
        ? idleWhenLost
        : notStarted(c(untouched));
  return { isDone: false, title, state: [state], next: [next] };
}
