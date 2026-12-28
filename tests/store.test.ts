import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { db } from "../src/store/db.ts";
import { notices } from "../src/store/notice.svelte.ts";
import { SharedEdits } from "../src/store/edits.ts";
import { recipes } from "../src/store/recipes.svelte.ts";
import { DEFAULTS } from "../src/recipe/settings.ts";
import { Camera } from "../src/camera/camera.ts";
import { CameraSimulator, sampleSlots } from "../src/camera/simulator.ts";
import { writeBackupFile } from "../src/camera/backup.ts";
import type { SimulatorOptions } from "../src/camera/simulator.ts";
import { camera, suggestCameraName } from "../src/store/camera.svelte.ts";
import { parseRecipeFile, writeRecipeFile } from "../src/recipe/recipe.ts";
import { i18n } from "../src/text/i18n.svelte.ts";
import { hurry } from "./hurry.ts";

hurry();

const { locks } = navigator;

const mine = () => recipes.all.filter(({ builtIn }) => !builtIn);

beforeEach(async () => {
  for (const { id } of await db.all("recipes")) await db.remove("recipes", id);
  for (const { id } of await db.all("marks")) await db.remove("marks", id);
  await recipes.refresh();
  for (const recipe of [...recipes.unsaved, ...recipes.all]) {
    if (recipes.editsOf(recipe) || recipes.unsaved.includes(recipe)) {
      recipes.select(recipe);
      if (recipes.source) recipes.revert();
      else recipes.discard();
    }
  }
  const standard = recipes.all.find(({ id }) => id === "built-in:standard");
  if (standard) recipes.select(standard);
});

describe("レシピの管理", () => {
  it("付属レシピを変えて保存すると、付属はそのままで自分のレシピが増える", async () => {
    recipes.set({ ...DEFAULTS, color: 2 });
    expect(recipes.changed).toBe(true);
    await recipes.save();
    expect(recipes.changed).toBe(false);
    expect(mine()).toHaveLength(1);
    expect(recipes.all.find(({ id }) => id === "built-in:standard")?.settings).toEqual(DEFAULTS);
    expect((await db.all("recipes"))[0]?.settings.color).toBe(2);
  });

  it("自分のレシピは上書きし、名前がぶつかれば番号を付ける", async () => {
    await recipes.duplicate();
    const [first] = mine();
    recipes.set({ ...recipes.settings, shadow: 1 });
    await recipes.save();
    expect(mine()).toHaveLength(1);
    expect(mine()[0]?.id).toBe(first?.id);
    await recipes.duplicate();
    expect(new Set(recipes.all.map(({ name }) => name)).size).toBe(recipes.all.length);
  });

  it("付属レシピに付けたタグは、複製せずにその場で保存し、元のタグに戻せば記録も消える", async () => {
    const plain = [...recipes.tags];
    await recipes.tag([...plain, "旅行"]);
    expect(recipes.changed).toBe(false);
    expect(mine()).toHaveLength(0);
    expect((await db.all("marks")).map(({ tags }) => tags)).toEqual([[...plain, "旅行"]]);
    await recipes.refresh();
    expect(recipes.source?.tags).toContain("旅行");
    expect(recipes.source?.favorite).toBe(false);
    // お気に入りとタグは、互いを消さない
    if (recipes.source) await recipes.favorite(recipes.source);
    expect(recipes.source).toMatchObject({ favorite: true, tags: [...plain, "旅行"] });
    await recipes.tag(plain);
    expect((await db.all("marks")).map(({ id }) => id)).toEqual(["built-in:standard"]);
  });

  it("消したタグは、そのあとに付けたタグを残したまま、もとの位置に戻せる", async () => {
    const plain = [...recipes.tags];
    const [first = "", ...rest] = plain;
    recipes.untag(first);
    await vi.waitFor(async () => expect((await db.all("marks")).map(({ tags }) => tags)).toEqual([rest]));
    expect(notices.current?.text()).toBe(i18n.t.recipe.tagRemoved(first));
    await recipes.tag([...rest, "旅行"]);
    expect(notices.restore()).toBe(true);
    await vi.waitFor(() => expect(recipes.tags).toEqual([...plain, "旅行"]));
    expect(mine()).toHaveLength(0);
    // 保存していない編集のタグは、編集の取り消しで戻る
    recipes.set({ ...DEFAULTS, color: 2 });
    recipes.untag(first);
    expect(recipes.tags).not.toContain(first);
    notices.act();
    expect(recipes.tags).toContain(first);
    expect(recipes.settings.color).toBe(2);
  });

  it("編集中の付属レシピに付けたタグは、保存する新しいレシピだけに付く", async () => {
    recipes.set({ ...DEFAULTS, color: 2 });
    await recipes.tag(["旅行"]);
    await recipes.save();
    expect(mine()[0]?.tags).toEqual(["旅行"]);
    expect(recipes.all.find(({ id }) => id === "built-in:standard")?.tags).not.toContain("旅行");
  });

  it("自分のレシピのタグは、編集を保存しなくても残り、編集は続けられる", async () => {
    await recipes.duplicate();
    recipes.set({ ...recipes.settings, shadow: 1 });
    await recipes.tag(["海"]);
    expect((await db.all("recipes"))[0]).toMatchObject({ tags: ["海"], settings: { shadow: 0 } });
    expect(recipes.settings.shadow).toBe(1);
    expect(recipes.changed).toBe(true);
    await recipes.save();
    expect(mine()).toHaveLength(1);
    expect(mine()[0]).toMatchObject({ tags: ["海"], settings: { shadow: 1 } });
    // 保存できなければ、付けたことにしない
    const failing = vi.spyOn(db, "amend").mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    await recipes.tag(["海", "夏"]);
    failing.mockRestore();
    expect(recipes.tags).toEqual(["海"]);
    expect(notices.current?.kind).toBe("problem");
  });

  it("名前が重なって番号が付いたレシピも、もう一度読み込んで増やさない", async () => {
    await recipes.duplicate();
    const [first] = mine();
    if (!first) throw new Error("保存されていない");
    const file = parseRecipeFile(writeRecipeFile([{ ...first, settings: { ...first.settings, shadow: 2 } }]));
    expect((await recipes.import(file))?.added).toHaveLength(1);
    expect(mine()).toHaveLength(2);
    expect(await recipes.import(file)).toMatchObject({ added: [], same: 1 });
    expect(mine()).toHaveLength(2);
  });

  it("ほかのタブで変わったレシピは上書きせず、別のレシピとして保存する", async () => {
    await recipes.duplicate();
    const [first] = await db.all("recipes");
    if (!first) throw new Error("保存されていない");
    await db.put("recipes", { ...first, name: "別のタブ", updatedAt: first.updatedAt + 1 });
    recipes.set({ ...recipes.settings, shadow: 2 });
    await recipes.save();
    expect(await db.all("recipes")).toHaveLength(2);
    expect(mine().map(({ name }) => name)).toContain("別のタブ");
    expect(recipes.settings.shadow).toBe(2);
  });

  it("ほかのタブの保存を読みなおしたあとでも、編集を始めた時点と違えば上書きしない", async () => {
    await recipes.duplicate();
    const [first] = await db.all("recipes");
    if (!first) throw new Error("保存されていない");
    recipes.set({ ...recipes.settings, shadow: 1 });
    const theirs = { ...first, settings: { ...first.settings, highlight: 1 }, updatedAt: first.updatedAt + 1 };
    await db.put("recipes", theirs);
    await recipes.refresh();
    expect(recipes.settings).toMatchObject({ shadow: 1, highlight: 0 });
    await recipes.save();
    const stored = await db.all("recipes");
    expect(stored).toHaveLength(2);
    expect(stored).toContainEqual(theirs);
  });

  it("手を加えていないレシピは、ほかのタブで保存した内容に合わせる", async () => {
    await recipes.duplicate();
    const [first] = await db.all("recipes");
    if (!first) throw new Error("保存されていない");
    await db.put("recipes", {
      ...first,
      settings: { ...first.settings, highlight: 1 },
      updatedAt: first.updatedAt + 1,
    });
    await recipes.refresh();
    expect(recipes.settings.highlight).toBe(1);
    expect(recipes.changed).toBe(false);
  });

  it("保存したあとに取り消して、また保存しても、同じレシピに入る", async () => {
    await recipes.duplicate();
    recipes.set({ ...recipes.settings, shadow: 1 });
    await recipes.save();
    recipes.undo();
    expect(recipes.settings.shadow).toBe(0);
    await recipes.save();
    expect(await db.all("recipes")).toHaveLength(1);
  });

  it("お気に入りは、ほかのタブで変えた設定に触れない", async () => {
    await recipes.duplicate();
    const [item] = mine();
    const [first] = await db.all("recipes");
    if (!item || !first) throw new Error("保存されていない");
    const settings = { ...first.settings, highlight: 1 };
    await db.put("recipes", { ...first, settings, updatedAt: first.updatedAt + 1 });
    await recipes.favorite(item);
    expect((await db.all("recipes"))[0]).toMatchObject({ settings, favorite: true });
  });

  it("削除したあとの編集は、削除を取り消しても残る", async () => {
    await recipes.duplicate();
    const [item] = mine();
    if (!item) throw new Error("保存されていない");
    recipes.set({ ...recipes.settings, color: 1 });
    await recipes.remove(item);
    const next = recipes.source?.id;
    expect(next).not.toBe(item.id);
    recipes.set({ ...recipes.settings, color: 3 });
    void notices.current?.action?.run();
    await vi.waitFor(() => expect(mine()).toHaveLength(1));
    expect(recipes.settings.color).toBe(3);
    expect(recipes.source?.id).toBe(next);
  });

  it("続けて 2 回保存しても 1 つだけ増え、待つ間の編集は残る", async () => {
    recipes.set({ ...DEFAULTS, color: 2 });
    const saving = Promise.all([recipes.save(), recipes.save()]);
    recipes.set({ ...recipes.settings, shadow: 3 });
    await saving;
    expect(await db.all("recipes")).toMatchObject([{ settings: { color: 2, shadow: 0 } }]);
    expect(recipes.settings).toMatchObject({ color: 2, shadow: 3 });
    const again = Promise.all([recipes.save(), recipes.save()]);
    recipes.set({ ...recipes.settings, highlight: 1 });
    await again;
    expect(await db.all("recipes")).toMatchObject([{ settings: { color: 2, shadow: 3, highlight: 0 } }]);
    await recipes.save();
    expect(await db.all("recipes")).toMatchObject([{ settings: { highlight: 1 } }]);
  });

  it("削除を取り消すと、ほかのタブで保存した新しい内容が戻る", async () => {
    await recipes.duplicate();
    const [item] = mine();
    const [first] = await db.all("recipes");
    if (!item || !first) throw new Error("保存されていない");
    const theirs = { ...first, settings: { ...first.settings, highlight: 2 }, updatedAt: first.updatedAt + 1 };
    await db.put("recipes", theirs);
    await recipes.remove(item);
    notices.act();
    await vi.waitFor(async () => expect(await db.all("recipes")).toEqual([theirs]));
  });

  it("次の編集をしたら、前の編集を戻す知らせは消える", () => {
    recipes.set({ ...DEFAULTS, color: 4 });
    recipes.revert();
    expect(notices.current?.action).toBeDefined();
    recipes.set({ ...recipes.settings, shadow: 1 });
    expect(notices.current).toBeNull();
  });

  it("続けた増減は 1 回で取り消せて、やり直せる", () => {
    recipes.set({ ...DEFAULTS, color: 1 }, "nudge color");
    recipes.set({ ...DEFAULTS, color: 2 }, "nudge color");
    recipes.set({ ...DEFAULTS, color: 2, shadow: 1 }, "nudge shadow");
    recipes.undo();
    expect(recipes.settings).toMatchObject({ color: 2, shadow: 0 });
    recipes.undo();
    expect(recipes.settings.color).toBe(0);
    recipes.redo();
    recipes.redo();
    expect(recipes.settings).toMatchObject({ color: 2, shadow: 1 });
  });

  it("別のレシピを選んでも、保存していない編集はレシピごとに残る。保存すると消える", async () => {
    const [standard, ridge] = ["built-in:standard", "built-in:ridge"].map((id) =>
      recipes.all.find((recipe) => recipe.id === id),
    );
    if (!standard || !ridge) throw new Error("付属レシピがない");
    recipes.set({ ...DEFAULTS, color: 4 });
    recipes.select(ridge);
    expect(recipes.settings.sim).toBe("velvia");
    expect(recipes.editsOf(standard)?.settings.color).toBe(4);
    recipes.set({ ...recipes.settings, shadow: 3 });
    recipes.select(standard);
    expect(recipes.settings.color).toBe(4);
    expect(recipes.editsOf(ridge)?.settings.shadow).toBe(3);
    await recipes.save();
    expect(recipes.editsOf(standard)).toBeNull();
    expect(recipes.unsaved).toEqual([]);
  });

  it("新しく作ったレシピは、保存する前に離れても一覧に残り、削除できる", () => {
    const [standard] = recipes.all.filter(({ id }) => id === "built-in:standard");
    if (!standard) throw new Error("付属レシピがない");
    recipes.create();
    recipes.select(standard);
    expect(recipes.unsaved).toEqual([]);
    recipes.create();
    recipes.set({ ...recipes.settings, grain: "strong-large" });
    recipes.select(standard);
    const [made] = recipes.unsaved;
    if (!made) throw new Error("一覧にない");
    recipes.select(made);
    expect(recipes.settings.grain).toBe("strong-large");
    recipes.discard();
    expect(recipes.unsaved).toEqual([]);
    void notices.current?.action?.run();
    expect(recipes.unsaved).toHaveLength(1);
    expect(recipes.settings.grain).toBe("strong-large");
  });

  it("削除したレシピの編集は、未保存のレシピとして残らない。取り消せば編集ごと戻る", async () => {
    await recipes.duplicate();
    const [item] = mine();
    const [standard] = recipes.all.filter(({ id }) => id === "built-in:standard");
    if (!item || !standard) throw new Error("保存されていない");
    recipes.set({ ...recipes.settings, color: 3 });
    recipes.select(standard);
    await recipes.remove(item);
    expect(recipes.unsaved).toEqual([]);
    void notices.current?.action?.run();
    await vi.waitFor(() => expect(mine()).toHaveLength(1));
    expect(recipes.editsOf(item)?.settings.color).toBe(3);
  });

  it("削除は取り消せて、データベースにも戻る", async () => {
    await recipes.duplicate();
    const [item] = mine();
    if (!item) throw new Error("保存されていない");
    await recipes.remove(item);
    expect(recipes.source).not.toBeNull();
    expect(recipes.name).not.toBe(item.name);
    expect(await db.all("recipes")).toHaveLength(0);
    void notices.current?.action?.run();
    await vi.waitFor(async () => expect(await db.all("recipes")).toHaveLength(1));
    await vi.waitFor(() => expect(recipes.draft.source).toBe(item.id));
  });

  it("書き出したファイルを読み込んでも、同じ内容のレシピは増えない。取り消せる", async () => {
    recipes.set({ ...DEFAULTS, color: 2 });
    await recipes.save();
    const file = parseRecipeFile(writeRecipeFile(recipes.all));
    expect(await recipes.import(file)).toMatchObject({ added: [], undo: null, same: file.length });
    const [one] = file;
    if (!one) throw new Error("空のファイル");
    const twins = [1, 3].map((shadow) => ({ ...one, settings: { ...one.settings, shadow } }));
    const result = await recipes.import(twins);
    expect(new Set(recipes.all.map(({ name }) => name)).size).toBe(recipes.all.length);
    expect(mine()).toHaveLength(3);
    await result?.undo?.();
    expect(await db.all("recipes")).toHaveLength(1);
  });

  it("別の言語で書き出した付属レシピも、同じものとみなす", async () => {
    const file = [{ name: "Standard", tags: ["color"], favorite: false, settings: DEFAULTS }];
    expect(await recipes.import(file)).toMatchObject({ added: [], same: 1 });
  });

  it("保存の領域が使えないときは、保存したと言わない", async () => {
    recipes.blocked = true;
    recipes.set({ ...DEFAULTS, color: 2 });
    await recipes.save();
    expect(notices.current).toMatchObject({ kind: "problem" });
    expect(notices.current?.text()).toMatch(/失われます|will be lost/);
    expect(await db.all("recipes")).toHaveLength(0);
    recipes.blocked = false;
    await recipes.refresh();
  });

  it("保存できないときは一覧を変えずに知らせる", async () => {
    const failing = vi.spyOn(db, "putAll").mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    await recipes.duplicate();
    expect(mine()).toHaveLength(0);
    expect(notices.current?.kind).toBe("problem");
    failing.mockRestore();
  });
});

/** 実機と同じ道を通すため、練習用カメラを WebUSB の端末として選ばせる */
function plug(options: SimulatorOptions = {}): CameraSimulator {
  const device = new CameraSimulator(options);
  vi.stubGlobal("navigator", { locks, usb: { requestDevice: async () => device, addEventListener: () => undefined } });
  return device;
}

describe("カメラへの転送", () => {
  it("書きこみを確かめるまで、レシピは送れない", async () => {
    const device = plug({ firmware: "4.31" });
    await camera.connect(false);
    expect(camera.phase).toBe("ready");
    await camera.put(2, "TEST", DEFAULTS, "テスト");
    expect(device.writes).toHaveLength(0);
    await camera.disconnect();
  });

  it("確かめ、入れ、戻す。書く前の内容は必ず保存される", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    const before = structuredClone(device.slots);
    const slot = camera.slots[1];
    if (!slot) throw new Error("読めていない");
    await camera.check(slot.number);
    expect(camera.result?.kind).toBe("checked");
    expect(device.slots).toEqual(before);
    await camera.put(2, "TEST", { ...DEFAULTS, sim: "classic-neg", color: 3 }, "テスト");
    expect(camera.result?.kind).toBe("written");
    expect(device.slots[1]?.name).toBe("TEST");
    expect(await db.all("backups")).toHaveLength(2);
    expect(await db.all("pending")).toHaveLength(0);
    if (camera.result?.kind === "written") await camera.restore(2, camera.result.backupId);
    expect(device.slots).toEqual(before);
    await camera.disconnect();
  });

  it("登録テストの前は、名前の変更もバックアップからの復元もできない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.31" });
    const slots = structuredClone(device.slots);
    slots[0].values.color = 40;
    await db.put("backups", { id: "early", model: "X-T5", firmware: "4.31", takenAt: 2, slots });
    await camera.connect(false);
    expect(camera.isChecked).toBe(false);
    await camera.rename(camera.slots[0], "NEW");
    await camera.restore(1, "early");
    expect(device.writes).toEqual([]);
    expect(await db.all("pending")).toEqual([]);
    await camera.disconnect();
  });

  it("書けない値のあるバックアップは、ほかの枠と同じ条件で止める", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    const slots = structuredClone(device.slots);
    device.slots[6].values.dr = 200;
    const backup = { id: "auto", model: "X-T5", firmware: "4.32", takenAt: 2, slots };
    await db.put("backups", backup);
    await camera.connect(false);
    expect(camera.unwritableIn(backup, 7)).toEqual(["dr"]);
    await camera.restore(7, "auto");
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("上書きすると元に戻せない登録は、書く前に分かる", async () => {
    plug({ firmware: "4.32" });
    await camera.connect(false);
    expect(camera.slots.map((slot) => camera.lostBy(slot, DEFAULTS).length > 0)).toEqual([
      ...Array.from({ length: 6 }, () => false),
      true,
    ]);
    await camera.disconnect();
  });

  it("ほかのタブが書いている間は中断と言わず、戻すためのバックアップを消させない", { timeout: 20_000 }, async () => {
    const backup = { id: "busy", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() };
    const { promise, resolve } = Promise.withResolvers<void>();
    const writing = navigator.locks.request("test-strip.writing", async () => promise);
    await db.begin(backup, 2);
    await camera.refresh();
    expect(camera.pending).toEqual([]);
    expect(camera.isNeeded(backup)).toBe(true);
    await camera.removeBackup(backup);
    expect(await db.discardBackup("busy")).toBe(false);
    expect((await db.all("backups")).map(({ id }) => id)).toContain("busy");
    // 書いていたタブが終われば、残ったしるしを中断として出す
    resolve();
    await writing;
    await vi.waitFor(() => expect(camera.pending).toMatchObject([{ slot: 2, backupId: "busy" }]));
    await camera.ignorePending(2);
    expect(await db.discardBackup("busy")).toBe(true);
  });

  it("実機の中断の記録は、練習用カメラにつないでから取り消しても戻る", { timeout: 20_000 }, async () => {
    const backup = { id: "real", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() };
    await db.begin(backup, 2);
    await camera.refresh();
    await camera.ignorePending(2);
    expect(await db.all("pending")).toEqual([]);
    await camera.connect(true);
    expect(notices.restore()).toBe(true);
    await vi.waitFor(() => expect(notices.current?.text()).toBe(i18n.t.recipe.takenBack));
    expect(await db.all("pending")).toMatchObject([{ slot: 2, backupId: "real" }]);
    await camera.disconnect();
    camera.simulated = false;
    expect(camera.pending).toMatchObject([{ slot: 2, backupId: "real" }]);
    await camera.ignorePending(2);
    // 同じ登録に別の記録が付いていれば戻さず、取り消したとも伝えない
    await db.begin({ ...backup, id: "newer" }, 2);
    await camera.refresh();
    notices.act();
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(notices.current).toBeNull();
    expect(camera.pending).toMatchObject([{ backupId: "newer" }]);
    await camera.ignorePending(2);
    notices.close();
  });

  it(
    "中断をそのままにしたあと、同じ登録先への登録が終わったら、中断の記録を戻さない",
    { timeout: 20_000 },
    async () => {
      const backup = { id: "before", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() };
      await db.begin(backup, 2);
      await camera.refresh();
      plug({ firmware: "4.32" });
      await camera.connect(false);
      await camera.ignorePending(2);
      await camera.check(2);
      await camera.put(2, "AFTER", DEFAULTS, "テスト");
      expect(camera.result?.kind).toBe("written");
      expect(notices.restore()).toBe(false);
      expect(camera.pending).toEqual([]);
      expect(await db.all("pending")).toEqual([]);
      // 別のタブで書き終えたときも同じ
      await db.begin({ ...backup, id: "again" }, 3);
      await camera.refresh();
      await camera.ignorePending(3);
      const reason = { kind: "written" as const, slot: 3, name: "OTHER", half: false };
      await db.put("backups", { ...backup, id: "elsewhere", takenAt: Date.now() + 1, reason });
      expect(notices.restore()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(await db.all("pending")).toEqual([]);
      expect(notices.current).toBeNull();
      await camera.disconnect();
    },
  );

  it("バックアップを削除できなかったら、一覧に残して知らせる", async () => {
    const backup = { id: "stay", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() };
    await db.put("backups", backup);
    await camera.refresh();
    const failing = vi
      .spyOn(db, "discardBackup")
      .mockRejectedValueOnce(new DOMException("closed", "InvalidStateError"));
    await camera.removeBackup(backup);
    failing.mockRestore();
    expect(camera.backups.map(({ id }) => id)).toContain("stay");
    expect(notices.current?.text()).toEqual(i18n.t.failures.backupNotDeleted);
    await camera.removeBackup(backup);
    expect(camera.backups.map(({ id }) => id)).not.toContain("stay");
  });

  it("一覧を読んだあとに必要になったバックアップも、消さない", async () => {
    const backup = { id: "late", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() };
    await db.put("backups", backup);
    await camera.refresh();
    expect(camera.isNeeded(backup)).toBe(false);
    await db.put("pending", { id: "C2", slot: 2, backupId: "late" });
    await camera.removeBackup(backup);
    expect((await db.all("backups")).map(({ id }) => id)).toContain("late");
    expect(notices.current?.kind).toBe("problem");
    await camera.ignorePending(2);
  });

  it("ダイナミックレンジがAUTOのレシピは、値を抜いて書いたりしない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    await camera.put(2, "AUTO", { ...DEFAULTS, dr: "auto" }, "テスト");
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("バックアップを保存できなければ、カメラに何も書かない", async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    vi.spyOn(db, "begin").mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
    await camera.put(2, "TEST", { ...DEFAULTS, color: 3 }, "テスト");
    expect(device.writes.filter(({ data }) => data.length > 0 && camera.slots.length > 0)).toHaveLength(0);
    expect(camera.phase).toBe("ready");
    await camera.disconnect();
  });

  it("途中で抜けても、つなぎなおせば書く前に戻せる", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", unplugAfterWrites: 4 });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    await camera.put(3, "HALF", { ...DEFAULTS, sim: "velvia", color: 4, shadow: 2 }, "テスト");
    expect(camera.result?.kind).toBe("interrupted");
    expect((await db.all("pending"))[0]?.slot).toBe(3);
    const second = plug({ firmware: "4.32", slots: first.slots });
    await camera.connect(false);
    expect(camera.pending.map(({ slot }) => slot)).toEqual([3]);
    await camera.restore(3, camera.pending[0]?.backupId ?? "");
    expect(second.slots).toEqual(before);
    expect(await db.all("pending")).toHaveLength(0);
    await camera.disconnect();
  });

  const half = { ...DEFAULTS, sim: "velvia", color: 4, shadow: 2 } as const;

  it("復元がまた途中で抜けても、最初の内容へ戻せる", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", unplugAfterWrites: 6 });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    await camera.put(3, "HALF", half, "テスト");
    const original = camera.pending[0]?.backupId ?? "";
    const second = plug({ firmware: "4.32", slots: first.slots, unplugAfterWrites: 3 });
    await camera.connect(false);
    await camera.restore(3, original);
    expect(camera.result).toMatchObject({ kind: "interrupted", backupId: original });
    expect(camera.pending).toMatchObject([{ slot: 3, backupId: original }]);
    expect(camera.backups[0]?.reason).toMatchObject({ kind: "restored", slot: 3, half: true });
    const third = plug({ firmware: "4.32", slots: second.slots });
    await camera.connect(false);
    await camera.restore(3, original);
    expect(third.slots).toEqual(before);
    expect(camera.pending).toEqual([]);
    await camera.disconnect();
  });

  it("復元を断られても戻す先は変わらず、別の枠に書いても書きかけの印は残る", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", refuse: "clarity" });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    await camera.put(3, "HALF", half, "テスト");
    expect(camera.phase).toBe("ready");
    expect(camera.slots[2]?.settings.sim).toBe("velvia");
    const original = camera.pending[0]?.backupId ?? "";
    await camera.restore(3, original);
    expect(camera.result).toMatchObject({ kind: "interrupted", backupId: original });
    await camera.disconnect();

    const second = plug({ firmware: "4.32", slots: first.slots });
    await camera.connect(false);
    await camera.put(2, "OTHER", DEFAULTS, "テスト");
    expect(camera.result?.kind).toBe("written");
    expect(camera.pending).toMatchObject([{ slot: 3, backupId: original }]);
    await camera.restore(3, original);
    expect(second.slots[2]).toEqual(before[2]);
    expect(await db.all("pending")).toHaveLength(0);
    await camera.disconnect();
  });

  it("中断したままの枠には、戻すか戻さないかを選ぶまで書けない", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", unplugAfterWrites: 4 });
    await camera.connect(false);
    await camera.put(3, "HALF", half, "テスト");
    const original = camera.pending[0]?.backupId ?? "";
    // 中断のあとに、カメラで登録し直した
    const { slots } = first;
    slots[2].name = "MY NEW ONE";
    slots[2].values.color = 30;
    const now = structuredClone(slots);
    await db.put("backups", { id: "older", model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() });
    const device = plug({ firmware: "4.32", slots });
    await camera.connect(false);
    await camera.put(3, "AGAIN", DEFAULTS, "テスト");
    await camera.rename(camera.slots[2], "RENAMED");
    await camera.restore(3, "older");
    expect(device.writes).toEqual([]);
    expect(camera.pending).toMatchObject([{ slot: 3, backupId: original }]);
    // 戻さずに続ければ、「変更前」は登録し直した内容になる
    await camera.ignorePending(3);
    await camera.put(3, "AGAIN", DEFAULTS, "テスト");
    expect(camera.result?.kind).toBe("written");
    if (camera.result?.kind === "written") await camera.restore(3, camera.result.backupId);
    expect(device.slots).toEqual(now);
    await camera.disconnect();
  });

  it("登録を元に戻す途中で抜けても、つなぎなおせば登録する前に戻せる", { timeout: 20_000 }, async () => {
    // 登録に要る書きこみの回数を数えて、元に戻す途中で抜けさせる
    const trial = plug({ firmware: "4.32" });
    await camera.connect(false);
    await camera.check(2);
    const checked = trial.writes.length;
    await camera.put(2, "NEW", half, "テスト");
    const count = trial.writes.length - checked;
    await camera.disconnect();

    const first = plug({ firmware: "4.32", unplugAfterWrites: count + 4 });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    await camera.put(2, "NEW", half, "テスト");
    expect(camera.result?.kind).toBe("written");
    if (camera.result?.kind === "written") await camera.restore(2, camera.result.backupId);
    expect(camera.result).toMatchObject({ kind: "interrupted", during: "restored" });
    const second = plug({ firmware: "4.32", slots: first.slots });
    await camera.connect(false);
    await camera.restore(2, camera.pending[0]?.backupId ?? "");
    expect(second.slots).toEqual(before);
    await camera.disconnect();
  });

  it(
    "Dレンジ優先が有効な設定に戻したときは、ダイナミックレンジを確かめていないと分かる",
    { timeout: 20_000 },
    async () => {
      const slots = sampleSlots();
      slots[1].values.priority = 1;
      plug({ firmware: "4.32", slots });
      await camera.connect(false);
      await camera.check(2);
      await camera.put(2, "NEW", half, "テスト");
      expect(camera.hidesDr(2)).toBe(false);
      if (camera.result?.kind === "written") await camera.restore(2, camera.result.backupId);
      expect(camera.result).toMatchObject({ kind: "restored", undone: "all" });
      expect(camera.hidesDr(2)).toBe(true);
      // 復元を取り消して D レンジ優先のない設定に変わったら、注意は出さない
      await camera.put(2, "AGAIN", half, "テスト");
      expect(camera.hidesDr(2)).toBe(false);
      await camera.disconnect();
    },
  );

  it("このアプリで戻せない設定だけが変わったら、戻す操作を勧めない", { timeout: 20_000 }, async () => {
    plug({ firmware: "4.32", spill: { slot: 1, prop: "imageQuality", word: 2 } });
    await camera.connect(false);
    await camera.put(1, "TEST", half, "テスト");
    expect(camera.result).toMatchObject({
      kind: "mismatch",
      stuck: [{ slot: 1, props: ["imageQuality"], before: { imageQuality: 4 } }],
    });
    expect(camera.pending).toHaveLength(0);
    await camera.disconnect();
  });

  it("書きはじめる前に止まった知らせは、次の接続に残らない", async () => {
    camera.untouched = 2;
    plug({ firmware: "4.32" });
    await camera.connect(false);
    expect(camera.untouched).toBeNull();
    await camera.disconnect();
  });

  it("同じバックアップを2回読み込んでも、1つだけ残る", async () => {
    const plain = { model: "X-T5", firmware: "4.32", takenAt: 77, slots: sampleSlots() };
    const file = () => new File([writeBackupFile(plain)], "backup.json");
    expect((await camera.loadBackup(file()))()).toEqual(i18n.t.camera.backupLoaded);
    const count = camera.backups.length;
    expect((await camera.loadBackup(file()))()).toEqual(i18n.t.camera.backupKnown);
    expect(camera.backups).toHaveLength(count);
    // 削除したあとに読み込み直してから、削除を取り消しても増えない
    const [loaded] = camera.backups.filter(({ takenAt }) => takenAt === 77);
    await camera.removeBackup(loaded);
    const undo = notices.current?.action;
    await camera.loadBackup(file());
    void undo?.run();
    await vi.waitFor(() => expect(camera.backups).toHaveLength(count));
  });

  it("削除の知らせが消えたあとも、次の編集までは戻せる", async () => {
    await recipes.add("消すもの", DEFAULTS, [], () => (name) => name);
    const [recipe] = mine();
    await recipes.remove(recipe);
    notices.close();
    expect(mine()).toHaveLength(0);
    expect(notices.restore()).toBe(true);
    await vi.waitFor(() => expect(mine()).toHaveLength(1));
    await recipes.remove(mine()[0]);
    recipes.set({ ...recipes.settings, color: 3 });
    expect(notices.restore()).toBe(false);
    recipes.undo();
  });

  it("続けて2件削除しても、新しい順に1件ずつ取り消せる", async () => {
    await recipes.add("ONE", { ...DEFAULTS, color: 1 }, [], () => () => "");
    await recipes.add("TWO", { ...DEFAULTS, color: 2 }, [], () => () => "");
    for (const name of ["ONE", "TWO"]) {
      const recipe = mine().find((item) => item.name === name);
      if (recipe) await recipes.remove(recipe);
    }
    expect(mine()).toHaveLength(0);
    expect(notices.restore()).toBe(true);
    await vi.waitFor(() => expect(mine().map(({ name }) => name)).toEqual(["TWO"]));
    expect(notices.restore()).toBe(true);
    await vi.waitFor(() => expect(mine()).toHaveLength(2));
    expect(notices.restore()).toBe(false);
  });

  it("お気に入りを保存できなければ、星も元に戻す", async () => {
    const put = vi.spyOn(db, "revise").mockRejectedValueOnce(new Error("full"));
    const standard = recipes.all.find(({ id }) => id === "built-in:standard");
    if (standard) await recipes.favorite(standard);
    expect(recipes.all.find(({ id }) => id === "built-in:standard")?.favorite).toBe(false);
    expect(notices.current?.text()).toEqual(i18n.t.failures.favoriteNotSaved);
    put.mockRestore();
  });

  it("保存していない変更を残せなければ、1度だけ知らせる", async () => {
    const write = vi.spyOn(SharedEdits.prototype, "write").mockReturnValue(true);
    await recipes.start();
    notices.close();
    write.mockReturnValue(false);
    recipes.set({ ...DEFAULTS, color: 4 });
    expect(notices.current?.text()).toEqual(i18n.t.failures.editsNotKept);
    notices.close();
    recipes.set({ ...DEFAULTS, color: 3 });
    expect(notices.current).toBeNull();
    write.mockRestore();
    recipes.undo();
    recipes.undo();
  });

  it("別のタブで削除されたレシピを保存すると、削除されていたと伝える", async () => {
    await recipes.duplicate();
    const [own] = mine();
    if (own) await db.remove("recipes", own.id);
    recipes.set({ ...recipes.settings, shadow: 2 });
    await recipes.save();
    expect(notices.current?.text()).toBe(i18n.t.recipe.savedAgain(mine()[0]?.name ?? ""));
  });

  it("練習用カメラのバックアップは、実際のカメラには読み込めない", { timeout: 20_000 }, async () => {
    const plain = { model: "X-T5", firmware: "4.32", takenAt: 78, slots: sampleSlots() };
    const file = (simulated: boolean) => new File([writeBackupFile(plain, simulated)], "backup.json");
    plug({ firmware: "4.32" });
    await camera.connect(false);
    const count = camera.backups.length;
    expect((await camera.loadBackup(file(true)))()).toEqual(i18n.t.failures.simulatedBackup("backup.json"));
    expect(camera.backups).toHaveLength(count);
    await camera.loadBackup(file(false));
    expect(camera.backups).toHaveLength(count + 1);
    await camera.disconnect();
  });

  it("今の設定のままにしても、取り消せば元に戻す案内が戻る", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", unplugAfterWrites: 4 });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    await camera.put(2, "HALF", half, "テスト");
    await camera.ignorePending(2);
    expect(await db.all("pending")).toHaveLength(0);
    notices.act();
    await vi.waitFor(async () => expect(await db.all("pending")).toHaveLength(1));
    const second = plug({ firmware: "4.32", slots: first.slots });
    await camera.connect(false);
    await camera.restore(2, camera.pending[0]?.backupId ?? "");
    expect(second.slots).toEqual(before);
    await camera.disconnect();
  });

  it("バックアップに戻すとダイナミックレンジを失う登録が、戻す前に分かる", { timeout: 20_000 }, async () => {
    const slots = sampleSlots();
    slots[1].values.priority = 2;
    plug({ firmware: "4.32", slots });
    await camera.connect(false);
    const [backup] = camera.backups;
    if (!backup) throw new Error("バックアップがない");
    const off = { ...backup, slots: sampleSlots() };
    expect(camera.losesDr(off, 2)).toBe(true);
    expect(camera.losesDr(off, 3)).toBe(false);
    expect(camera.losesDr({ ...backup, slots }, 2)).toBe(false);
    await camera.disconnect();
  });

  it("元に戻す途中でほかの枠が変わったら、その枠は変わる直前の内容に戻せる", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32", unplugAfterWrites: 4 });
    await camera.connect(false);
    await camera.put(2, "HALF", half, "テスト");
    const second = plug({ firmware: "4.32", slots: first.slots });
    await camera.connect(false);
    await camera.put(3, "NEWER", { ...DEFAULTS, color: 2 }, "テスト");
    expect(camera.result?.kind).toBe("written");
    const newer = structuredClone(second.slots[2]);
    await camera.disconnect();
    plug({ firmware: "4.32", slots: second.slots, spill: { slot: 3, prop: "color", word: 0 } });
    await camera.connect(false);
    await camera.restore(2, camera.pending.find(({ slot }) => slot === 2)?.backupId ?? "");
    expect(camera.result).toMatchObject({
      kind: "mismatch",
      during: "restored",
      others: [{ slot: 3, props: ["color"] }],
    });
    const third = plug({ firmware: "4.32", slots: second.slots });
    await camera.connect(false);
    await camera.restore(3, camera.pending.find(({ slot }) => slot === 3)?.backupId ?? "");
    expect(third.slots[2]).toEqual(newer);
    // ほかの枠が変わったあとは、テストからやり直す
    expect(camera.isChecked).toBe(false);
    await camera.check(1);
    expect(camera.isChecked).toBe(true);
    await camera.disconnect();
  });

  it("登録名を元に戻すときは、名前だけを書く", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    const before = structuredClone(device.slots);
    await camera.connect(false);
    await camera.rename(camera.slots[2], "RENAMED");
    expect(device.slots[2].name).toBe("RENAMED");
    const count = device.writes.length;
    if (camera.result?.kind === "renamed") await camera.restore(3, camera.result.backupId);
    expect(device.writes).toHaveLength(count + 1);
    expect(device.slots).toEqual(before);
    expect(camera.result).toMatchObject({ kind: "restored", undone: "name" });
    await camera.disconnect();
  });

  it("書きはじめる前に抜けたら、カメラの設定が変わっていないと分かる", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    const begin = db.begin.bind(db);
    vi.spyOn(db, "begin").mockImplementationOnce(async (...args) => {
      device.unplug();
      return begin(...args);
    });
    await camera.put(2, "TEST", DEFAULTS, "テスト");
    expect(device.writes).toEqual([]);
    expect(camera.untouched).toBe(2);
    expect(camera.pending).toEqual([]);
  });

  it("書けない枠だったときは、書きかけの印を残さない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    await camera.put(7, "NO", DEFAULTS, "テスト");
    expect(camera.result).toMatchObject({ kind: "locked", props: ["dr"] });
    expect(camera.pending).toEqual([]);
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("あとからほかのタブで途中で止まっても、つなげば案内し、戻す先を上書きしない", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.32" });
    const before = structuredClone(first.slots);
    const slots = sampleSlots();
    slots[2].values.color = 30;
    // もう 1 つのタブが、開いたあとに残した記録
    const theirs = { id: "theirs", model: "X-T5", firmware: "4.32", takenAt: 1, slots: before };
    await db.begin({ ...theirs, reason: { kind: "written", slot: 3, name: "X", half: false } }, 3);
    const device = plug({ firmware: "4.32", slots });
    await camera.connect(false);
    expect(camera.pending).toMatchObject([{ slot: 3, backupId: "theirs" }]);
    expect(camera.looksDifferent("theirs", 3)).toBe(false);
    // 途中で止まった枠は、元に戻すまでテストに使えない
    await camera.check(3);
    expect(camera.result).toBeNull();
    await camera.check(4);
    expect(camera.result?.kind).toBe("checked");
    expect(await db.all("pending")).toMatchObject([{ slot: 3, backupId: "theirs" }]);
    await camera.restore(3, "theirs");
    expect(device.slots[2]).toEqual(before[2]);
    expect(await db.all("pending")).toEqual([]);
    await camera.disconnect();
  });

  it("つないだあとにカメラで変えた設定を、登録テストが古い値で上書きしない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    device.slots[1].values.color = 30;
    device.slots[1].name = "CHANGED";
    const now = structuredClone(device.slots);
    await camera.check(2);
    expect(camera.result?.kind).toBe("checked");
    expect(device.slots).toEqual(now);
    await camera.disconnect();
  });

  it("カメラに書けない名前のバックアップは、つないだまま理由を示して断る", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    const slots = structuredClone(device.slots);
    slots[2].name = "ÉTÉ";
    const accented = { id: "accented", model: "X-T5", firmware: "4.32", takenAt: 1, slots };
    await db.begin({ ...accented, reason: { kind: "written", slot: 3, name: "X", half: false } }, 3);
    await camera.connect(false);
    await camera.restore(3, "accented");
    expect(camera.phase).toBe("ready");
    expect(camera.result).toMatchObject({ kind: "unwritable", slot: 3, name: "ÉTÉ" });
    expect(device.writes).toEqual([]);
    expect(camera.pending).toMatchObject([{ slot: 3, backupId: "accented" }]);
    await camera.ignorePending(3);
    await camera.disconnect();
  });

  it("書いていない登録も大きく違えば、別のカメラかもしれないと知らせる", { timeout: 20_000 }, async () => {
    const slots = sampleSlots();
    for (const slot of slots) slot.values.sharpness = 20;
    plug({ firmware: "4.32", slots });
    await camera.connect(false);
    expect(camera.looksDifferent("theirs", 3)).toBe(true);
    await camera.disconnect();
  });

  it("書く前にやめたときは、しるしを残さない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    const begin = db.begin.bind(db);
    vi.spyOn(db, "begin").mockImplementationOnce(async (...args) => {
      device.slots[1].values.color = 30;
      return begin(...args);
    });
    await camera.put(2, "TEST", DEFAULTS, "テスト");
    expect(camera.problem ?? camera.result?.kind).toBe("changed");
    expect(device.writes).toEqual([]);
    expect(await db.all("pending")).toEqual([]);
    await camera.disconnect();
  });

  it("書く前の返事を読み取れなければ、接続を切って知らせる", { timeout: 20_000 }, async () => {
    const options: SimulatorOptions = { firmware: "4.32" };
    const device = plug(options);
    await camera.connect(false);
    options.garbleAfterWrites = 0;
    await camera.put(2, "TEST", DEFAULTS, "テスト");
    expect(camera.problem).toBe("protocol");
    expect(camera.untouched).toBe(2);
    expect(camera.phase).toBe("idle");
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("登録名を読み取れなくても、黙って終わらない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await camera.connect(false);
    vi.spyOn(Camera.prototype, "write").mockRejectedValueOnce(new RangeError("PTP: malformed string"));
    await camera.put(2, "TEST", DEFAULTS, "テスト");
    expect(camera.problem).toBe("protocol");
    expect(camera.untouched).toBe(2);
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("REALA ACEのないファームウェアには、REALA ACEのレシピを登録しない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "3.01" });
    await camera.connect(false);
    await camera.check(2);
    const count = device.writes.length;
    const reala = { ...DEFAULTS, sim: "reala-ace" as const };
    expect(camera.isTooOldFor(reala)).toBe(true);
    expect(camera.isTooOldFor(DEFAULTS)).toBe(false);
    await camera.put(2, "TEST", reala, "テスト");
    expect(device.writes).toHaveLength(count);
    await camera.disconnect();
  });

  it("登録テストでほかの枠が変わったら、テストに成功していなくても元に戻せる", { timeout: 20_000 }, async () => {
    const first = plug({ firmware: "4.50", spill: { slot: 3, prop: "color", word: 20 } });
    const before = structuredClone(first.slots);
    await camera.connect(false);
    const [slot] = camera.slots;
    if (!slot) throw new Error("読めていない");
    await camera.check(slot.number);
    expect(camera.result).toMatchObject({ kind: "mismatch", props: [], others: [{ slot: 3, props: ["color"] }] });
    expect(camera.isChecked).toBe(false);
    // 変わったあとの値を書き直しても差は出ないので、もう一度テストしても成功にしない
    const count = first.writes.length;
    await camera.check(slot.number);
    await camera.check(3);
    await camera.check(2);
    expect(first.writes).toHaveLength(count);
    expect(camera.isChecked).toBe(false);
    expect(await db.all("pending")).toMatchObject([{ slot: 3, cause: "other" }]);
    const second = plug({ firmware: "4.50", slots: first.slots });
    await camera.connect(false);
    await camera.restore(3, camera.pending[0]?.backupId ?? "");
    expect(second.slots).toEqual(before);
    expect(await db.all("pending")).toEqual([]);
    await camera.disconnect();
  });

  it("途中で止まった登録は、直前にほかの登録をどう変えていても、すべての設定を戻す", { timeout: 20_000 }, async () => {
    for (const last of ["renamed", "restored"] as const) {
      for (const store of ["pending", "backups"] as const) {
        for (const { id } of await db.all(store)) await db.remove(store, id);
      }
      plug({ firmware: "4.32" });
      await camera.connect(false);
      await camera.check(1);
      await camera.put(1, "FIRST", DEFAULTS, "テスト");
      const saved = camera.result && "backupId" in camera.result ? camera.result.backupId : "";
      await camera.disconnect();
      const cut = plug({ firmware: "4.32", unplugAfterWrites: 6 });
      const before = structuredClone(cut.slots);
      await camera.connect(false);
      await camera.put(2, "SECOND", { ...DEFAULTS, sim: "classic-neg" }, "テスト");
      expect(camera.result).toMatchObject({ kind: "interrupted", slot: 2 });
      await camera.disconnect();
      const device = plug({ firmware: "4.32", slots: cut.slots });
      await camera.connect(false);
      const first = camera.slots[0];
      if (!first) throw new Error("読めていない");
      await (last === "renamed" ? camera.rename(first, "NEW NAME") : camera.restore(1, saved));
      expect(camera.result).toMatchObject({ kind: last, slot: 1 });
      const [waiting] = camera.pending;
      expect(camera.undoing(2, waiting?.backupId ?? "")).toBe("all");
      await camera.restore(2, waiting?.backupId ?? "");
      expect(camera.result).toMatchObject({ kind: "restored", slot: 2, undone: "all" });
      expect(device.slots[1]).toEqual(before[1]);
      expect(camera.pending).toEqual([]);
      await camera.disconnect();
    }
  });

  it("途中で止まったまま次の書き込みを始めても、戻す先のバックアップは変わらない", async () => {
    const backup = (id: string) => ({ id, model: "X-T5", firmware: "4.32", takenAt: 1, slots: sampleSlots() });
    const reason = { kind: "written", slot: 5, name: "X", half: false } as const;
    await db.begin({ ...backup("最初"), reason }, 5);
    const { pending, backup: stored } = await db.begin({ ...backup("あと"), reason }, 5);
    expect(pending.backupId).toBe("最初");
    expect(stored.reason?.half).toBe(true);
    expect(await db.all("pending")).toMatchObject([{ slot: 5, backupId: "最初" }]);
    await db.remove("pending", "C5");
  });

  it("照合で違いが出たことを、中断と区別して覚える", { timeout: 20_000 }, async () => {
    plug({ firmware: "4.32", ignore: "clarity" });
    await camera.connect(false);
    await camera.put(3, "CLARITY", { ...DEFAULTS, clarity: 3 }, "テスト");
    expect(camera.result).toMatchObject({ kind: "mismatch", props: ["clarity"] });
    expect(await db.all("pending")).toMatchObject([{ slot: 3, cause: "mismatch" }]);
    await camera.ignorePending(3);
    await camera.disconnect();
  });

  it("バックアップから戻すときも、元に戻せない値のある枠は上書きしない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    const slots = structuredClone(device.slots);
    slots[6].values.dr = 200;
    await db.put("backups", { id: "older", model: "X-T5", firmware: "4.32", takenAt: 2, slots });
    await camera.connect(false);
    await camera.restore(7, "older");
    expect(camera.result).toEqual({ kind: "locked", slot: 7, props: ["dr"] });
    expect(device.writes).toEqual([]);
    expect(await db.all("pending")).toEqual([]);
    // 直前の登録を取り消したのか、選んだバックアップに変えたのかを区別する
    await camera.restore(1, "older");
    expect(camera.result).toMatchObject({ kind: "restored", slot: 1, undone: null });
    await camera.disconnect();
  });

  it("ほかの機種のバックアップは、書きもどさない", { timeout: 20_000 }, async () => {
    const device = plug({ firmware: "4.32" });
    await db.put("backups", { id: "x-h2", model: "X-H2", firmware: "5.20", takenAt: 2, slots: sampleSlots() });
    await camera.connect(false);
    expect(camera.isChecked).toBe(true);
    await camera.restore(2, "x-h2");
    expect(device.writes).toEqual([]);
    await camera.disconnect();
  });

  it("バックアップは削除でき、取り消せる。書きかけを戻すためのものは消せない", { timeout: 20_000 }, async () => {
    plug({ firmware: "4.32", refuse: "clarity" });
    await camera.connect(false);
    await camera.put(3, "HALF", half, "テスト");
    const needed = camera.backups.find(({ id }) => id === camera.pending[0]?.backupId);
    const other = camera.backups.find(({ id }) => id !== needed?.id);
    if (!needed || !other) throw new Error("バックアップがない");
    const count = camera.backups.length;
    await camera.removeBackup(needed);
    expect(camera.backups).toHaveLength(count);
    await camera.removeBackup(other);
    expect(await db.all("backups")).toHaveLength(count - 1);
    notices.act();
    await vi.waitFor(async () => expect(await db.all("backups")).toHaveLength(count));
    await camera.ignorePending(3);
    await camera.disconnect();
  });
});

describe("カメラの登録名の案", () => {
  const settings = { ...DEFAULTS, sim: "classic-chrome" } as const;
  it.each([
    ["くすんだ色", "MUTED COLOR"],
    ["くすんだ色 2", "MUTED COLOR 2"],
    ["Muted Color 3", "MUTED COLOR 3"],
    ["京都2026", "CLASSIC CHROME"],
    ["X100Vの色", "CLASSIC CHROME"],
    ["が", "CLASSIC CHROME"],
    ["Été “2026”", 'Ete "2026"'],
  ])("%s → %s", (name, expected) => {
    expect(suggestCameraName(name, settings)).toBe(expected);
  });
});
