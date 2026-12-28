import "fake-indexeddb/auto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { CameraSimulator, sampleSlots } from "../src/camera/simulator.ts";
import type { SimulatorOptions } from "../src/camera/simulator.ts";
import type { Slot } from "../src/camera/properties.ts";
import { DEFAULTS } from "../src/recipe/settings.ts";
import type { Settings } from "../src/recipe/settings.ts";
import { camera } from "../src/store/camera.svelte.ts";
import { db } from "../src/store/db.ts";

const { locks } = navigator;

function plug(options: SimulatorOptions): CameraSimulator {
  const device = new CameraSimulator({ firmware: "4.32", ...options });
  vi.stubGlobal("navigator", { locks, usb: { requestDevice: async () => device, addEventListener: () => undefined } });
  return device;
}

/** 同じ種から、いつも同じ並びの乱数を作る（mulberry32） */
function dice(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { below: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p };
}

const NUMBERS = [2, 3] as const;
const SIMS = ["provia", "velvia", "astia", "classic-neg", "acros"] as const;

// カメラの処理を待つ時間を縮める
const later = globalThis.setTimeout;
beforeAll(() => {
  vi.stubGlobal("setTimeout", (run: () => void, ms = 0) => later(run, ms / 40));
});
afterAll(() => {
  vi.stubGlobal("setTimeout", later);
});

/** Dレンジ優先が有効な間、ダイナミックレンジは読めない。それ以外を比べる */
const seen = (slots: ReadonlyArray<Slot>, number: number) => {
  const slot = structuredClone(slots.find((item) => item.number === number));
  if (slot && slot.values.priority !== 0) {
    delete slot.values.dr;
  }
  return slot;
};

async function wander(seed: number, steps: number): Promise<Record<string, number>> {
  const { below, chance } = dice(seed);
  const happened: Record<string, number> = {};
  for (const store of ["pending", "backups"] as const) {
    for (const { id } of await db.all(store)) await db.remove(store, id);
  }
  let slots = sampleSlots();
  let device = plug({ slots });
  await camera.connect(false);
  await camera.check(2);
  /** 登録ごとの「変更前の設定」。元に戻す操作では変わらない */
  const before = new Map<number, Slot | undefined>();
  const trail: Array<string> = [];

  for (let step = 0; step < steps; step++) {
    if (camera.phase !== "ready") {
      ({ slots } = device);
      device = plug({ slots, ...(chance(0.7) && { unplugAfterWrites: 1 + below(40) }) });
      await camera.connect(false);
      trail.push("接続");
      continue;
    }
    if (chance(0.15)) {
      await camera.disconnect();
      trail.push("接続を解除");
      continue;
    }
    const number = NUMBERS[below(NUMBERS.length)] ?? 2;
    const slot = camera.slots.find((item) => item.number === number);
    const all = structuredClone(device.slots);
    const { result } = camera;
    const waiting = camera.pending.find((item) => item.slot === number);
    let action: string;
    let returns: Slot | undefined;
    if (waiting && chance(0.85)) {
      action = "変更前に戻す（中断のあと）";
      returns = before.get(number);
      await camera.restore(number, waiting.backupId);
    } else if (waiting && chance(0.5)) {
      action = "戻さずに続ける";
      await camera.ignorePending(number);
    } else if (result?.slot === number && ["written", "renamed"].includes(result.kind) && "backupId" in result) {
      action = "変更前に戻す（直後）";
      returns = before.get(number);
      await camera.restore(number, result.backupId);
    } else if (result?.slot === number && result.kind === "restored" && !result.undone && chance(0.7)) {
      action = "復元を取り消す";
      returns = before.get(number);
      await camera.restore(number, result.backupId);
    } else {
      if (!waiting) before.set(number, seen(device.slots, number));
      const pick = below(4);
      if (pick === 0 && slot) {
        action = "登録名の変更";
        await camera.rename(slot, `NAME ${step}`);
      } else if (pick === 1) {
        action = "一覧から復元";
        const backup = camera.backups[below(camera.backups.length)];
        if (!waiting) returns = seen(backup?.slots ?? [], number);
        await camera.restore(number, backup?.id ?? "");
      } else {
        action = "登録";
        const settings: Settings = {
          ...DEFAULTS,
          sim: SIMS[below(SIMS.length)] ?? "provia",
          shadow: below(5) - 2,
          clarity: below(5) - 2,
          priority: chance(0.2) ? "weak" : "off",
        };
        await camera.put(number, `PUT ${step}`, settings, "テスト");
      }
    }
    const now = camera.result;
    trail.push(`C${number} ${action} → ${now?.kind ?? camera.problem ?? "何もしない"}`);
    const log = `種 ${seed}\n${trail.join("\n")}`;
    happened[`${action}/${now?.kind}`] = (happened[`${action}/${now?.kind}`] ?? 0) + 1;
    if (returns && now?.kind === "restored") {
      expect(seen(device.slots, number), log).toEqual(returns);
      expect(camera.isUnfinished(number), log).toBe(false);
    }
    // 操作していない登録は、いつも元のまま
    expect(
      device.slots.filter((item) => item.number !== number),
      log,
    ).toEqual(all.filter((item) => item.number !== number));
    // 書きかけの登録には、戻す先のバックアップが必ずある
    for (const item of camera.pending) {
      expect(seen(camera.backups.find(({ id }) => id === item.backupId)?.slots ?? [], item.slot), log).toEqual(
        before.get(item.slot),
      );
    }
  }
  await camera.disconnect();
  return happened;
}

describe("登録、復元、切断を無作為に繰り返す", () => {
  it("「変更前の設定に戻しました」と出たら、必ず変更前の設定に戻っている", { timeout: 100_000 }, async () => {
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= 16; seed++) {
      for (const [key, count] of Object.entries(await wander(seed, 45))) {
        total[key] = (total[key] ?? 0) + count;
      }
    }
    // 直後に戻す操作と、復元を取り消す操作が、中断も成功も含むこと
    for (const action of ["変更前に戻す（中断のあと）", "変更前に戻す（直後）", "復元を取り消す"]) {
      expect(total[`${action}/restored`], JSON.stringify(total)).toBeGreaterThan(0);
      expect(total[`${action}/interrupted`], JSON.stringify(total)).toBeGreaterThan(0);
    }
  });
});
