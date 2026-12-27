import { describe, expect, it } from "vite-plus/test";
import { parseBackupFile, writeBackupFile } from "../src/camera/backup.ts";
import { Camera, CannotRestore, InterruptedWrite } from "../src/camera/camera.ts";
import type { Backup } from "../src/camera/camera.ts";
import {
  DR_AUTO,
  PROP,
  decodeSettings,
  encodeSettings,
  isWritable,
  planWrites,
  toCameraName,
  unrestorable,
} from "../src/camera/properties.ts";
import type { Slot } from "../src/camera/properties.ts";
import { OP, encodeString, word16 } from "../src/camera/ptp.ts";
import { developInCamera, patchProfile } from "../src/camera/raw.ts";
import { CameraSimulator, sampleSlots } from "../src/camera/simulator.ts";
import type { SimulatorOptions } from "../src/camera/simulator.ts";
import { CameraError, checkWrite, openTransport } from "../src/camera/usb.ts";
import { PRESETS } from "../src/recipe/presets.ts";
import { DEFAULTS } from "../src/recipe/settings.ts";
import type { Settings } from "../src/recipe/settings.ts";

const pace = { select: 0, write: 0 };

async function connect(options: SimulatorOptions = {}) {
  const device = new CameraSimulator(options);
  const camera = await Camera.identify(await openTransport(device, { timeout: 60 }), pace);
  return { device, camera };
}

const problemOf = async (action: Promise<unknown>) =>
  action.then(
    () => null,
    (error: unknown) => (error instanceof CameraError ? error.problem : error),
  );

function target(settings: Partial<Settings>, number = 3): Slot {
  return { number, name: "WEST SUN", values: encodeSettings({ ...DEFAULTS, ...settings }) };
}

async function write(camera: Camera, slot: Slot, restoring = false) {
  const backups: Array<Backup> = [];
  const outcome = await camera.write(slot, { restoring, save: async (backup) => void backups.push(backup) });
  return { outcome, backup: backups[0] };
}

describe("値の変換", () => {
  it("すべての付属レシピが、カメラの数に直して読みもどしても変わらない", () => {
    for (const { settings } of PRESETS) {
      const { settings: back, unknown } = decodeSettings(
        { ...encodeSettings(settings), monoWarm: 0, monoMagenta: 0 },
        DEFAULTS,
      );
      expect(unknown).toEqual([]);
      expect(encodeSettings(back)).toEqual(encodeSettings(settings));
    }
  });

  it("公開されている X-T5 の記録と同じ数になる", () => {
    const values = encodeSettings({
      ...DEFAULTS,
      sim: "classic-neg",
      wb: "kelvin",
      kelvin: 5200,
      shiftB: -5,
      dr: "400",
      highlight: -1.5,
      shadow: 0.5,
      noise: -4,
      clarity: -2,
      grain: "strong-small",
    });
    expect(values).toMatchObject({
      sim: 17,
      wb: 0x80_07,
      kelvin: 5200,
      shiftB: 0xff_fb,
      dr: 400,
      highlight: 0xff_f1,
      shadow: 5,
      noise: 0x80_00,
      clarity: 0xff_ec,
      grain: 3,
    });
  });

  it("DR AUTO は送る値に含めない", () => {
    expect(encodeSettings({ ...DEFAULTS, dr: "auto" })).not.toHaveProperty("dr");
    expect(isWritable("dr", DR_AUTO)).toBe(false);
  });

  it("働いていない設定は書かない", () => {
    const mono = planWrites(encodeSettings({ ...DEFAULTS, sim: "acros-r", color: 3 }), {}, false).map(([p]) => p);
    expect(mono).not.toContain("color");
    expect(mono).not.toContain("chrome");
    const locked = planWrites(encodeSettings({ ...DEFAULTS, priority: "strong", shadow: 2 }), {}, false).map(
      ([p]) => p,
    );
    expect(locked).not.toContain("shadow");
    expect(locked).not.toContain("dr");
  });

  it("登録名は、カメラで使える 25 文字までにする", () => {
    expect(toCameraName("西日 West  “Sun”")).toBe('West "Sun"');
    expect(toCameraName("a".repeat(40))).toHaveLength(25);
    expect(toCameraName("西日")).toBe("");
  });
});

describe("送ってよい書きこみ", () => {
  it.each([
    ["表にないプロパティ", OP.setProperty, 0xd1_8e, word16(1)],
    ["範囲の外の値", OP.setProperty, PROP.highlight, word16(50)],
    ["C8", OP.setProperty, PROP.slot, word16(8)],
    ["日本語の登録名", OP.setProperty, PROP.name, encodeString("西日")],
    ["26 文字の登録名", OP.setProperty, PROP.name, encodeString("a".repeat(26))],
    ["ファイルの削除", 0x10_0b, 1, word16(1)],
  ])("%s を止める", (_, op, prop, data) => {
    expect(() => checkWrite(op, [prop], data)).toThrow(CameraError);
  });

  it("対象でない機種には何も書かない", async () => {
    const { device, camera } = await connect({ model: "X-T50" });
    expect(camera.info.supported).toBe(false);
    expect(await problemOf(camera.read())).toBe("forbidden");
    expect(await problemOf(camera.transport.request(OP.setProperty, [PROP.slot], word16(1)))).toBe("forbidden");
    expect(device.writes).toEqual([]);
    expect(device.cursor).toBe(1);
  });
});

describe("接続", () => {
  it("機種とファームウェアを読む", async () => {
    const { camera } = await connect();
    expect(camera.info).toEqual({ model: "X-T5", firmware: "4.32", supported: true });
  });

  it("前の接続が残っていても開きなおす", async () => {
    const { camera } = await connect({ staleSession: true });
    expect(await camera.read()).toHaveLength(7);
  });

  it("接続モードが違えば、そう知らせる", async () => {
    expect(await problemOf(connect({ mode: 5 }))).toBe("wrong-mode");
  });

  it("返事が止まったら待つのをやめ、その接続を使わない", async () => {
    const { camera } = await connect({ silentAfter: 6 });
    expect(await problemOf(camera.read())).toBe("timeout");
    expect(await problemOf(camera.read())).toBe("timeout");
  });

  it("C1〜C7 を読み、カメラが選んでいた登録に戻す", async () => {
    const device = new CameraSimulator();
    device.cursor = 5;
    const camera = await Camera.identify(await openTransport(device), pace);
    const expected = sampleSlots();
    // Dレンジ優先の枠の DR は、本当の値の代わりに 0xFFFF で読める
    expected[5].values.dr = 0xff_ff;
    expect(await camera.read()).toEqual(expected);
    expect(device.cursor).toBe(5);
    expect(device.writes).toEqual([]);
  });
});

describe("書きこみと復元", () => {
  it("書く前に 7 つすべてを保存し、書いたあとに照合する", async () => {
    const { device, camera } = await connect();
    const slot = target({ sim: "classic-neg", dr: "400", shadow: 1.5, chrome: "strong" });
    const order: Array<string> = [];
    const outcome = await camera.write(slot, {
      restoring: false,
      save: async ({ slots }) => {
        order.push(`save ${slots.length} writes ${device.writes.length}`);
      },
    });
    expect(order).toEqual(["save 7 writes 0"]);
    expect(outcome.ok).toBe(true);
    expect(device.slots[2]).toMatchObject({ name: "WEST SUN", values: { sim: 17, dr: 400, shadow: 15, chrome: 3 } });
    expect(new Set(device.writes.map((entry) => entry.slot))).toEqual(new Set([3]));
    expect(device.slots.filter((_, i) => i !== 2)).toEqual(sampleSlots().filter((_, i) => i !== 2));
  });

  it("保存できなければ書かない", async () => {
    const { device, camera } = await connect();
    const save = async () => {
      throw new Error("quota");
    };
    await expect(camera.write(target({}), { restoring: false, save })).rejects.toThrow("quota");
    expect(device.writes).toEqual([]);
  });

  it("付属レシピをどの枠に書いても、バックアップから元どおりに戻る", async () => {
    for (const { settings } of PRESETS) {
      for (let number = 1; number <= 6; number++) {
        const { device, camera } = await connect();
        const { outcome, backup } = await write(camera, target(settings, number));
        expect(outcome.ok).toBe(true);
        const restored = await write(camera, backup.slots[number - 1], true);
        expect(restored.outcome.ok).toBe(true);
        const [now, was] = [device.slots[number - 1], sampleSlots()[number - 1]];
        // Dレンジ優先の裏にある DR は読めないので、戻せない
        if (number === 6) was.values.dr = now.values.dr;
        // 使っていない色温度の 0 は書けない値なので、照合から外す
        if (was.values.kelvin === 0) was.values.kelvin = now.values.kelvin;
        expect(now).toEqual(was);
      }
    }
  });

  it("DR が AUTO の枠は、戻せないので書きかえない", async () => {
    const { device, camera } = await connect();
    const failed = write(camera, target({}, 7));
    await expect(failed).rejects.toBeInstanceOf(CannotRestore);
    await expect(failed).rejects.toMatchObject({ props: ["dr"] });
    expect(device.writes).toEqual([]);
  });

  it("Dレンジ優先の枠は、DR が AUTO と同じ数で読めても書けて、元に戻せる", async () => {
    const { device, camera } = await connect();
    const [slot] = (await camera.read()).slice(5);
    expect(slot.values).toMatchObject({ priority: 2, dr: 0xff_ff });
    expect(unrestorable(slot.values)).toEqual([]);
    const { outcome, backup } = await write(camera, target({ dr: "400" }, 6));
    expect(outcome.ok).toBe(true);
    const restored = await write(camera, backup.slots[5], true);
    expect(restored.outcome.ok).toBe(true);
    // 読めなかった DR だけは、入れたレシピの値になる
    expect(device.slots[5].values).toEqual({ ...sampleSlots()[5].values, dr: 400 });
  });

  it("すべてが読みとれない値の枠には、書かない", async () => {
    const { device, camera } = await connect({ blank: 5 });
    const slots = await camera.read();
    expect(Object.values(slots[4].values).every((word) => word === 0xff_ff)).toBe(true);
    await expect(write(camera, target({}, 5))).rejects.toBeInstanceOf(CannotRestore);
    // 同じ値の書きもどしも、確かめたことにはならないので始めない
    await expect(write(camera, slots[4])).rejects.toBeInstanceOf(CannotRestore);
    expect(device.writes).toEqual([]);
  });

  it("復元では、戻せない値がある書きかけの枠でも止めず、違いを知らせる", async () => {
    const { camera } = await connect();
    const { outcome } = await write(camera, { ...sampleSlots()[6], number: 3 }, true);
    expect(outcome).toMatchObject({ ok: false, differences: [{ slot: 3, prop: "dr" }] });
    const again = await write(camera, { ...sampleSlots()[0], number: 7 }, true);
    expect(again.outcome.ok).toBe(true);
  });

  it("モノクロームカラーは読んで控えるだけで、書かない", async () => {
    const { device, camera } = await connect();
    const slots = await camera.read();
    expect(decodeSettings(slots[3].values, DEFAULTS).settings).toMatchObject({ monoWarm: 2, monoMagenta: 0 });
    const { outcome } = await write(camera, target({ sim: "acros", monoWarm: 5, monoMagenta: -3 }, 4));
    expect(outcome.ok).toBe(true);
    expect(device.slots[3].values).toMatchObject({ sim: 12, monoWarm: 20, monoMagenta: 0 });
    expect(() => checkWrite(OP.setProperty, [0xd1_93], word16(0))).toThrow(CameraError);
  });

  it("書きはじめたあとに読みとれない返事が来ても、途中で止まったと知らせる", async () => {
    const { camera } = await connect({ garbleAfterWrites: 3 });
    await expect(write(camera, target({}))).rejects.toMatchObject({ slot: 3, reason: { problem: "protocol" } });
  });

  it("登録名は最後に変える", async () => {
    const { device, camera } = await connect({ refuse: "clarity" });
    await expect(write(camera, target({}))).rejects.toBeInstanceOf(InterruptedWrite);
    expect(device.slots[2].name).toBe("PORTRAIT");
  });

  it("途中で抜けたら、どの枠が書きかけかを知らせる。つなぎなおせば戻せる", async () => {
    const device = new CameraSimulator({ unplugAfterWrites: 5 });
    const camera = await Camera.identify(await openTransport(device), pace);
    const backups: Array<Backup> = [];
    const failed = camera.write(target({ sim: "velvia" }), {
      restoring: false,
      save: async (backup) => void backups.push(backup),
    });
    await expect(failed).rejects.toBeInstanceOf(InterruptedWrite);
    await expect(failed).rejects.toMatchObject({ slot: 3, reason: { problem: "disconnected" } });
    const again = await connect({ slots: device.slots });
    expect(again.device.slots[2]).not.toEqual(sampleSlots()[2]);
    const { outcome } = await write(again.camera, backups[0].slots[2], true);
    expect(outcome.ok).toBe(true);
    expect(again.device.slots).toEqual(sampleSlots());
  });

  it("カメラが断った設定があれば、そこで止まる", async () => {
    const { camera } = await connect({ refuse: "clarity" });
    await expect(write(camera, target({}))).rejects.toMatchObject({ slot: 3, reason: { problem: "refused" } });
  });

  it("受けつけたと返しながら変わっていない設定を、照合で見つける", async () => {
    const { camera } = await connect({ ignore: "sharpness" });
    const { outcome } = await write(camera, target({ sharpness: 3 }));
    expect(outcome).toMatchObject({ ok: false, differences: [{ slot: 3, prop: "sharpness" }] });
  });
});

describe("バックアップのファイル", () => {
  it("書きだして読みこむと同じ中身になる", () => {
    const backup: Backup = { model: "X-T5", firmware: "4.32", takenAt: 1_798_000_000_000, slots: sampleSlots() };
    expect(parseBackupFile(writeBackupFile(backup))).toEqual(backup);
  });

  it.each(["", "[]", '{"format":"test-strip/recipes"}'])("ほかのファイルは受けつけない: %s", (text) => {
    expect(() => parseBackupFile(text)).toThrow();
  });
});

describe("カメラでの RAW 現像", () => {
  it("RAF を送り、レシピを当てた JPEG を受けとる。登録は変わらない", async () => {
    const jpeg = Uint8Array.from({ length: 5000 }, (_, i) => (i === 0 ? 0xff : i === 1 ? 0xd8 : i % 251));
    const { device, camera } = await connect({ jpeg });
    const stages: Array<string> = [];
    // 512 で割りきれる長さは、空のパケットまで送って初めて終わる
    const raf = new Uint8Array(1024 * 1024 - 12);
    const result = await developInCamera(camera, raf, { ...DEFAULTS, sim: "acros" }, (stage) => stages.push(stage));
    expect(result).toEqual({ jpeg, skipped: [] });
    expect(stages).toEqual(["sending", "developing", "receiving"]);
    expect(device.slots).toEqual(sampleSlots());
  });

  it("撮影時より広い DR は指定しない", () => {
    const base = new Uint8Array(625);
    const view = new DataView(base.buffer);
    view.setUint16(0, 29, true);
    view.setInt32(509 + 24, 200, true);
    view.setInt32(509 + 32, 1, true);
    const range = (dr: "100" | "400") => {
      const { profile, skipped } = patchProfile(base, { ...DEFAULTS, dr });
      return [new DataView(profile.buffer).getInt32(509 + 24, true), skipped];
    };
    expect(range("400")).toEqual([200, ["dr"]]);
    expect(range("100")).toEqual([100, []]);
  });

  it("レシピのホワイトバランスとスキンを使わせ、反映できない設定を返す", () => {
    const base = new Uint8Array(625);
    const view = new DataView(base.buffer);
    view.setUint16(0, 29, true);
    view.setInt32(509 + 11 * 4, 1, true);
    view.setInt32(509 + 6 * 4, 100, true);
    view.setInt32(509 + 8 * 4, 1, true);
    const settings: Settings = { ...DEFAULTS, sim: "acros", wb: "daylight", skin: "strong", monoWarm: 4 };
    const { profile, skipped } = patchProfile(base, settings);
    const field = (index: number) => new DataView(profile.buffer).getInt32(509 + index * 4, true);
    expect([field(11), field(12), field(24)]).toEqual([2, 4, 3]);
    expect(skipped).toEqual(["monoWarm"]);
    expect(patchProfile(base, { ...DEFAULTS, priority: "auto" }).skipped).toEqual(["priority"]);
  });
});
