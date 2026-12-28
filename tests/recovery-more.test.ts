import { describe, it } from "vite-plus/test";
import { wanderAll } from "./wander.ts";

describe("登録、復元、切断を無作為に繰り返す（種 17〜32）", () => {
  it("「変更前の設定に戻しました」と出たら、必ず変更前の設定に戻っている", { timeout: 100_000 }, () =>
    wanderAll(17, 32),
  );
});
