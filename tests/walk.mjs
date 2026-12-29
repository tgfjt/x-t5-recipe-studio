// 開発サーバーを開いた Chromium で、画面を実際に操作して確かめる
// 使い方: node tests/walk.mjs [項目名 ...]   RAF=ファイルのパス を付けると RAF も読む。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { chromium } from "playwright";
import { makeRaf } from "./raf.mjs";

const URL_ = process.env.URL ?? "http://127.0.0.1:5199/";
const SHOTS = process.env.SHOTS ?? "shots";
const LANES = Number(process.env.LANES ?? 3);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
await mkdir(SHOTS, { recursive: true });

function ok(condition, message) {
  if (!condition) throw new Error(message);
}
/** RAF に記録された WB シフト（R、B）。FUJIFILM のメーカー用の欄の 0x100a に、20 倍した値がある */
function shiftOf(raf) {
  let at = raf.indexOf("FUJIFILM", 100, "latin1");
  while (at !== -1 && raf.readUInt32LE(at + 8) !== 12) at = raf.indexOf("FUJIFILM", at + 1, "latin1");
  const count = at === -1 ? 0 : raf.readUInt16LE(at + 12);
  for (let i = 0; i < count; i++) {
    const entry = at + 14 + i * 12;
    if (raf.readUInt16LE(entry) !== 0x10_0a) continue;
    const values = at + raf.readUInt32LE(entry + 8);
    return [raf.readInt32LE(values) / 20, raf.readInt32LE(values + 4) / 20];
  }
  return [0, 0];
}
const pause = (page, ms) => page.waitForTimeout(ms);
const stageReady = (page) => page.locator('.stage canvas[aria-busy="false"]').waitFor({ timeout: 30_000 });
/** 設定の行に出ている値 */
const value = (page, key) =>
  key === "sim"
    ? page.locator(".film .value").innerText()
    : page
        .locator(`.row:has(#label-${key})`)
        .evaluate(
          (row) =>
            (row.querySelector("output, .value, .number") ?? row.querySelector("select option:checked")).textContent,
        );
const range = (page, key) => page.locator(`.row:has(#label-${key}) input[type=range]`);
const compareAll = (page, key) => page.locator(`[data-key="${key}"]`).click();
const name = (page) => page.locator(".panel input.name").inputValue();
const blur = (page) => page.evaluate(() => document.activeElement.blur());

async function open(browser, options = {}) {
  const { lang = "ja-JP", visited = true, width = 1440, height = 900, init, hash = "", view = "2", ...rest } = options;
  const context = await browser.newContext({
    viewport: { width, height },
    locale: lang,
    acceptDownloads: true,
    permissions: ["clipboard-read", "clipboard-write"],
    ...rest,
  });
  const page = await context.newPage();
  page.errors = [];
  page.on("pageerror", (error) => page.errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") page.errors.push(message.text());
  });
  if (visited) await context.addInitScript(() => localStorage.setItem("test-strip.visited", "1"));
  if (init) await context.addInitScript(init);
  await page.goto(URL_ + hash);
  if (!options.broken) await show(page, view);
  return page;
}
/** 画面を切り替えて、写真が出るまで待つ。1 はレシピ、2 は編集、3 は写真 */
async function show(page, view) {
  await page.locator('main canvas[data-state="ready"]').first().waitFor({ timeout: 30_000 });
  await page.keyboard.press(view);
  if (view === "2") await stageReady(page);
}
async function reload(page, view = "2") {
  await page.reload();
  await show(page, view);
}

/** 選んだ端末の代わりに練習用カメラを返す。実機をつないだときと同じ道を通る */
async function plug(page, options = {}) {
  await page.evaluate(async (settings) => {
    const { CameraSimulator } = await import("/src/camera/simulator.ts");
    const slots = globalThis.lastDevice?.slots;
    const device = new CameraSimulator({ delay: 0, firmware: "4.32", ...(slots ? { slots } : null), ...settings });
    globalThis.lastDevice = device;
    Object.defineProperty(navigator, "usb", {
      configurable: true,
      value: { requestDevice: async () => device, addEventListener: () => {} },
    });
  }, options);
}
const cameraTab = (page) => page.locator("main > header .camera");

async function inspect(page, label) {
  await page.evaluate(axe);
  const found = await page.evaluate(async () => {
    const { violations } = await globalThis.axe.run(document, {
      runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"],
    });
    return violations.map(
      ({ id, nodes }) =>
        `${id}: ${nodes
          .map(({ target }) => target.join(" "))
          .slice(0, 4)
          .join(" | ")}`,
    );
  });
  ok(found.length === 0, `${label}: ${found.join("\n    ")}`);
}

/** 組み立てる RAF の、上段 3 つと下段 3 つの面に届く光。最初と最後の 2 つは灰色 */
const PATCHES = [
  [0.2, 0.2, 0.2],
  [0.5, 0.15, 0.1],
  [0.1, 0.4, 0.1],
  [0.1, 0.15, 0.45],
  [0.1, 0.1, 0.1],
  [0.4, 0.4, 0.4],
];
/** 色の分かっている RAF を組み立てる。カメラの JPEG にも同じ面を描く */
async function patchRaf(page, options = {}) {
  const [width, height] = [900, 600];
  const jpeg = await page.evaluate(
    async ([w, h, patches]) => {
      const canvas = new OffscreenCanvas(w, h);
      const context = canvas.getContext("2d");
      patches.forEach((light, i) => {
        context.fillStyle = `rgb(${light.map((value) => Math.round(255 * value ** (1 / 2.2))).join(" ")})`;
        context.fillRect((w / 3) * (i % 3), i < 3 ? 0 : h / 2, w / 3, h / 2);
      });
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 });
      return [...new Uint8Array(await blob.arrayBuffer())];
    },
    [width, height, PATCHES],
  );
  const paint = (x, y) => PATCHES[Math.floor(x * 3) + (y < 0.5 ? 0 : 3)];
  return makeRaf({ model: "X-T5", width, height, paint, jpeg: Buffer.from(jpeg), auto: [1.8, 2.1], ...options });
}

/** 確かめていない項目を、合格として数えない */
const skip = (page) => Object.assign(page, { skipped: true });

const steps = {
  async はじめて開く(browser) {
    const page = await open(browser, { visited: false, view: "1" });
    await page.getByText("各レシピを適用した結果です").waitFor();
    ok((await page.locator(".recipes .recipe").count()) === 15, "レシピが15件並ばない");
    await pause(page, 2500);
    await page.screenshot({ path: `${SHOTS}/first.png` });
    const card = page.locator(".recipes .recipe").nth(1);
    const chosen = await card.locator(".name").innerText();
    await card.click();
    await stageReady(page);
    ok((await name(page)) === chosen, "選んだレシピと違うものが開いた");
    ok(!(await page.evaluate(() => document.activeElement.matches(":focus-visible"))), "マウスで選んでも枠が出る");
    await compareAll(page, "sim");
    ok((await page.locator(".tiles button").count()) === 14, "フィルムシミュレーションが14種類並ばない");
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/sims.png` });
    await page.locator(".tiles button", { hasText: "Velvia" }).click();
    ok((await value(page, "sim")).startsWith("Velvia"), "選んだものにならない");
    ok((await page.locator(".tiles").count()) === 0, "選んでも比較が閉じない");
    await page.keyboard.press("Control+z");
    ok(!(await value(page, "sim")).startsWith("Velvia"), "取り消せない");
    await page.keyboard.press("Control+Shift+z");
    await reload(page, "1");
    ok((await page.locator(".hint").count()) === 0, "2回目も案内が出る");
    await show(page, "2");
    ok((await value(page, "sim")).startsWith("Velvia"), "編集中の内容が消えた");
    return page;
  },

  async 編集と保存(browser) {
    const page = await open(browser);
    await range(page, "highlight").focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    ok((await value(page, "highlight")) === "+1", `スライダーが効かない: ${await value(page, "highlight")}`);
    ok((await name(page)) === "標準", "スライダーの矢印でレシピが変わった");
    await page.keyboard.press("Control+z");
    ok((await value(page, "highlight")) === "0", "続けて動かした分が、1回で取り消せない");
    await page.keyboard.press("Control+Shift+z");
    await page.locator("#label-chrome ~ .segments label", { hasText: "強" }).click();
    ok(await page.locator("#label-chrome ~ .segments input").nth(2).isChecked(), "強を選べない");
    await page.locator("#label-priority ~ select").selectOption("weak");
    ok((await value(page, "highlight")) === "—", "Dレンジ優先でハイライトが止まらない");
    ok(await range(page, "highlight").isDisabled(), "Dレンジ優先でもハイライトを動かせる");
    await page.getByText("Dレンジ優先がOFFのときに設定できます").waitFor();
    await page.screenshot({ path: `${SHOTS}/priority.png` });
    await page.locator("#label-priority ~ select").selectOption("off");
    const pad = await page.locator(".row:has(#label-shift) .area").boundingBox();
    await page.mouse.click(pad.x + pad.width * 0.75, pad.y + pad.height * 0.75);
    ok(/R [+][45] {2}B −[45]/.test(await value(page, "shift")), `WBシフト: ${await value(page, "shift")}`);
    const shiftR = page.getByRole("slider", { name: "WBシフト R" });
    await shiftR.focus();
    await page.keyboard.press("Home");
    ok((await value(page, "shift")).startsWith("R −9"), "WBシフトをキーで動かせない");
    // 矢印の向きと点の動く向きがそろい、フォーカスもその軸へ移る
    await page.keyboard.press("ArrowUp");
    ok(await page.evaluate(() => document.activeElement.ariaLabel === "WBシフト B"), "上の矢印で縦の軸に移らない");
    ok((await value(page, "shift")).startsWith("R −9"), "上の矢印で横の値が動く");
    await page.keyboard.press("ArrowDown");
    // キーボードだけで、値を並べて選ぶ
    await page.locator('[data-key="shadow"]').focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.matches(".tiles [aria-current=true]"));
    await pause(page, 700);
    await page.screenshot({ path: `${SHOTS}/shadow.png` });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    ok((await value(page, "shadow")) === "+1", `キーボードで選べない: ${await value(page, "shadow")}`);
    await page.locator("input.name").fill("雨の路地");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "タグを追加" }).click();
    await page.keyboard.type("雨、夜");
    await page.keyboard.press("Enter");
    ok((await page.locator(".panel .tags").innerText()).includes("夜"), "タグが付かない");
    await page.keyboard.press("Control+s");
    await page.getByText("「雨の路地」を新しいレシピとして保存しました").waitFor();
    const strip = page.locator("nav .photo + .name");
    ok((await strip.first().innerText()) === "雨の路地", "レシピの列に並ばない");
    await reload(page);
    ok((await name(page)) === "雨の路地", "開き直すと名前が消える");
    await page.locator("input.name").fill("雨の坂道");
    await page.keyboard.press("Control+s");
    await page.getByText("「雨の坂道」を保存しました").waitFor();
    await page.locator("input.name").fill("雨の路地");
    await page.keyboard.press("Control+s");
    await page.getByText("「雨の路地」を保存しました").waitFor();
    const menu = page.getByRole("button", { name: "レシピの操作" });
    await menu.click();
    await page.screenshot({ path: `${SHOTS}/menu.png` });
    await page.getByRole("button", { name: "複製" }).click();
    await strip.filter({ hasText: "雨の路地 2" }).waitFor();
    // メニューの中の矢印は、写真を切り替えない
    const photoBefore = await page.locator(".tools .open").innerText();
    await menu.click();
    await page.keyboard.press("ArrowDown");
    ok((await page.locator(".tools .open").innerText()) === photoBefore, "メニューの矢印で写真が変わった");
    await page.getByRole("button", { name: "削除", exact: true }).click();
    await page.getByText("「雨の路地 2」を削除しました").waitFor();
    ok((await name(page)) !== "雨の路地 2", "削除したレシピが編集の画面に残る");
    await page.locator(".notice .act").click();
    await strip.filter({ hasText: "雨の路地 2" }).waitFor();
    // 保存していない変更は、別のレシピへ移っても、ページを開き直しても残る
    await range(page, "color").focus();
    await page.keyboard.press("ArrowRight");
    await strip.filter({ hasText: "標準" }).click();
    ok((await value(page, "color")) !== "+1", "別のレシピに、前の変更が残る");
    // 取り消しは、いま開いているレシピの変更だけを戻す
    ok(await page.getByRole("button", { name: "取り消す", exact: true }).isDisabled(), "開いただけで取り消せる");
    await reload(page, "2");
    await strip.filter({ hasText: "雨の路地 2（変更あり）" }).click();
    ok((await value(page, "color")) === "+1", "保存していない変更に戻れない");
    // 名前を入力している間も、保存できると分かる
    await page.keyboard.press("Control+s");
    await page.getByText("「雨の路地 2」を保存しました").waitFor();
    const save = page.getByRole("button", { name: "保存", exact: true });
    ok(await save.isDisabled(), "保存したあとも保存できる");
    await page.locator(".panel input.name").fill("夜の路地");
    ok(await save.isEnabled(), "名前の入力中に保存できない");
    await save.click();
    await page.getByText("「夜の路地」を保存しました").waitFor();
    // 色温度は 10 K 刻みで、数でも入れられる
    await page.locator("[aria-labelledby=label-wb]").selectOption("kelvin");
    await page.locator(".number input").fill("5230");
    await page.keyboard.press("Enter");
    await range(page, "kelvin").focus();
    await page.keyboard.press("ArrowRight");
    ok((await page.locator(".number input").inputValue()) === "5240", "色温度を 10 K ずつ変えられない");
    await page.locator(".number input").fill("99999");
    await page.keyboard.press("Enter");
    ok((await page.locator(".number input").inputValue()) === "10000", "範囲の外の色温度が入る");
    return page;
  },

  async 新規作成(browser) {
    const page = await open(browser, { view: "1" });
    await page.getByRole("button", { name: "新規作成" }).click();
    await stageReady(page);
    ok((await name(page)) === "名称未設定", "名前が空で始まらない");
    await compareAll(page, "sim");
    await page.locator(".tiles button", { hasText: "クラシッククローム" }).click();
    await show(page, "1");
    await page.locator(".recipes .recipe", { hasText: "名称未設定（未保存）" }).click();
    await page.keyboard.press("Control+s");
    await page.getByText("「名称未設定」を保存しました").waitFor();
    await show(page, "1");
    ok((await page.locator(".recipes .recipe").count()) === 16, "一覧に増えない");
    return page;
  },

  async 変更の表示(browser) {
    const page = await open(browser);
    const drawn = () => page.locator(".histogram path").first().getAttribute("d");
    await page.locator(".histogram path").first().waitFor();
    const before = await drawn();
    await page.locator("nav li button").nth(4).click();
    await page.waitForFunction((old) => document.querySelector(".histogram path")?.getAttribute("d") !== old, before);
    await range(page, "shadow").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("nav [aria-current=true] .name", { hasText: "（変更あり）" }).waitFor();
    await blur(page);
    await page.keyboard.press("c");
    await page.locator(".side", { hasText: "（変更あり）" }).waitFor();
    await page.screenshot({ path: `${SHOTS}/edited.png` });
    const divider = page.getByRole("slider", { name: "境界線の位置" });
    await divider.focus();
    await page.keyboard.press("ArrowLeft");
    await blur(page);
    await page.keyboard.press("ArrowRight");
    ok((await divider.getAttribute("aria-valuenow")) === "48", "レシピを変えると境界線の読み上げがずれる");
    return page;
  },

  async 読めない編集(browser) {
    const page = await open(browser);
    await range(page, "shadow").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("nav li button").nth(1).click();
    await page.evaluate(() => {
      const broken = { source: "built-in:none", base: null, name: null, tags: null, settings: { sim: "未知の値" } };
      localStorage.setItem("test-strip.edit.built-in:none", JSON.stringify(broken));
    });
    await reload(page);
    await page.locator("nav .name", { hasText: "標準（変更あり）" }).waitFor();
    await range(page, "shadow").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("nav li button").nth(2).click();
    await reload(page);
    ok((await page.locator("nav .name", { hasText: "（変更あり）" }).count()) === 2, "あとの編集が残らない");
    return page;
  },

  async モノクロームカラー(browser) {
    const page = await open(browser);
    await page.locator("nav li button", { hasText: "コントラストの強いモノクロ" }).click();
    await page.getByText("モノクロ、ACROS、セピア以外のフィルムシミュレーションで設定できます").waitFor();
    await compareAll(page, "tint");
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/tint.png` });
    await page.locator(".tiles button").nth(13).click();
    ok((await value(page, "tint")) === "WC\u00a0+4  MG\u00a00", await value(page, "tint"));
    await page.locator("#label-filter ~ .segments label", { hasText: "Ye" }).click();
    ok((await value(page, "sim")) === "ACROS", await value(page, "sim"));
    await compareAll(page, "filter");
    ok((await page.locator(".tiles button").count()) === 4, "フィルターが4つ並ばない");
    await page.keyboard.press("Escape");
    // カメラに書かない値は、登録したあとに、カメラで設定する値として残る
    await cameraTab(page).click();
    await page.getByRole("button", { name: "練習用カメラで試す" }).click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByRole("button", { name: "C2に登録" }).click({ timeout: 20_000 });
    await page.getByText("カメラでC2のモノクロームカラーをWC +4  MG 0に設定してください").waitFor({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/tint-left.png` });
    return page;
  },

  async 値の比較(browser) {
    for (const [lang, width, height] of [
      ["ja-JP", 1440, 900],
      ["en-US", 960, 640],
    ]) {
      const page = await open(browser, { lang, width, height });
      const keys = await page
        .locator(".panel [data-key]")
        .evaluateAll((items) => items.map((item) => item.dataset.key));
      ok(keys.length >= 13, `比較できる設定が少ない: ${keys}`);
      for (const key of keys) {
        await compareAll(page, key);
        await pause(page, 500);
        ok((await page.locator(".tiles button").count()) >= 3, `${key}の値が並ばない`);
        ok((await page.locator('.tiles [aria-current="true"]').count()) === 1, `${key}の今の値が示されない`);
        const bad = await page.locator(".tiles").evaluate((tiles) => {
          const room = tiles.closest(".stage").getBoundingClientRect();
          return [...tiles.querySelectorAll("button")]
            .filter((item) => {
              const box = item.getBoundingClientRect();
              const caption = item.querySelector(".caption");
              const isOut = box.right > room.right + 1 || box.bottom > room.bottom + 1 || box.top < room.top - 1;
              // 狭い画面では、長い名前の終わりを省き、ポインターを置いたときに全部を出す
              return isOut || (innerWidth > 1000 && caption.scrollWidth > caption.clientWidth + 1);
            })
            .map((item) => item.textContent);
        });
        ok(bad.length === 0, `${lang} ${key}がはみ出す: ${bad}`);
        await page.screenshot({ path: `${SHOTS}/values-${lang}-${key}.png` });
        await page.keyboard.press("Escape");
        await pause(page, 60);
      }
      if (lang === "en-US") return page;
      await page.context().close();
    }
  },

  async レシピ一覧(browser) {
    const page = await open(browser, { view: "1" });
    await page.keyboard.press("/");
    await page.locator('input[type="search"]:focus').waitFor();
    await page.keyboard.type("モノクロ");
    const cards = page.locator(".recipes .recipe");
    ok((await cards.count()) >= 3, "検索で見つからない");
    await page.keyboard.press("Escape");
    ok((await cards.count()) === 15, "Escで検索の語を消しても、絞り込みが残る");
    ok(await page.evaluate(() => document.activeElement.type === "search"), "Escで検索の欄から外れる");
    for (const word of ["アクロス", "べるびあ", "ビビット", "クラシックネガ", "b&w"]) {
      await page.locator("input[type=search]").fill(word);
      ok((await cards.count()) >= 1, `${word}で見つからない`);
    }
    await page.locator("input[type=search]").fill("classic");
    ok((await cards.count()) >= 1, "英語の名前で見つからない");
    await page.locator("input[type=search]").fill("ありえないことば");
    await page.getByText("条件に合うレシピがありません").last().waitFor();
    ok(
      (await page.locator("[role=status]", { hasText: "条件に合うレシピがありません" }).count()) === 1,
      "読み上げで伝わらない",
    );
    await page.screenshot({ path: `${SHOTS}/library-empty.png` });
    await page.getByRole("button", { name: "条件をすべて解除" }).click();
    ok((await cards.count()) === 15, "条件が外れない");
    // 下の矢印は、写真を変えずに一覧を送る
    await blur(page);
    const shown = await page.locator(".tools .open").innerText();
    await page.keyboard.press("ArrowDown");
    ok((await page.locator(".recipes .scroll").evaluate((list) => list.scrollTop)) > 0, "下の矢印で一覧が動かない");
    ok((await page.locator(".tools .open").innerText()) === shown, "一覧の矢印で写真が変わる");
    await page.locator(".recipes .star").nth(3).click();
    await page.getByRole("button", { name: "お気に入り", exact: true }).first().click();
    ok((await cards.count()) === 1, "お気に入りで絞れない");
    await page.locator(".recipes .star.on").click();
    await page.getByText("お気に入りはまだありません").last().waitFor();
    await page.getByRole("button", { name: "自分のレシピ" }).click();
    await page.getByText("自分のレシピはまだありません").last().waitFor();
    await page.getByRole("button", { name: "すべて", exact: true }).click();
    const files = async (item) => {
      await page.getByRole("button", { name: "レシピの読み込みと書き出し" }).click();
      await page.getByRole("button", { name: item }).click();
    };
    const [file] = await Promise.all([page.waitForEvent("download"), files("表示中の15件をファイルに書き出す")]);
    const path = await file.path();
    const data = JSON.parse(await readFile(path, "utf8"));
    ok(data.recipes.length === 15, "書き出しの件数が違う");
    const load = async (buffer, fileName = "recipes.json") => {
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), files("ファイルからレシピを読み込む")]);
      await chooser.setFiles({ name: fileName, mimeType: "application/json", buffer });
    };
    await load(await readFile(path));
    await page.getByText("ファイルのレシピ15件は、すでに一覧にあります").waitFor();
    ok((await cards.count()) === 15, "同じ内容のレシピが増えた");
    data.recipes[0].settings.shadow = 2;
    await load(Buffer.from(JSON.stringify(data)));
    await page.getByText("すでに一覧にある14件は追加されていません").waitFor();
    ok((await cards.count()) === 16, "読み込んだ分が並ばない");
    await page.locator(".notice .act").click();
    await page.waitForFunction(() => document.querySelectorAll(".recipes .recipe").length === 15);
    await load(Buffer.from("memo"), "memo.txt");
    const problem = page.locator(".notice.problem");
    await problem.getByText("「memo.txt」を読み込めません").waitFor();
    await problem.getByText("このアプリで書き出したレシピのファイル（.json）を選択してください").waitFor();
    // バックアップのファイルを選んでも、バックアップとして読み込む
    const values = await page.evaluate(async () => (await import("/src/camera/simulator.ts")).sampleSlots());
    const backup = { format: "x-t5-recipe-studio/camera-backup", version: 1, model: "X-T5", firmware: "4.32" };
    await load(Buffer.from(JSON.stringify({ ...backup, takenAt: 1, slots: values })));
    await page.getByText("バックアップを読み込みました").waitFor();
    data.recipes[2].settings.color = 40;
    await load(Buffer.from(JSON.stringify(data)));
    await page.getByText("X-\u2060T5で設定できない値です").waitFor();
    ok((await cards.count()) === 15, "不正なファイルの一部が入った");
    await page.getByRole("combobox", { name: "タグ" }).selectOption("夜");
    ok((await cards.count()) === 1, "タグで絞れない");
    await page.getByRole("combobox", { name: "タグ" }).selectOption("");
    // 付属レシピに付けたタグは、保存しなくても検索に出て、レシピは増えない
    await cards.filter({ hasText: "深い緑" }).click();
    await page.getByRole("button", { name: "タグを追加" }).click();
    await page.keyboard.type("旅行");
    await page.keyboard.press("Enter");
    await reload(page, "1");
    await page.getByRole("combobox", { name: "タグ" }).selectOption("旅行");
    ok((await cards.count()) === 1, "付属レシピに付けたタグで絞れない");
    // タグは × だけで消え、取り消せる
    await cards.first().click();
    const tag = page.locator(".tag", { hasText: "旅行" });
    await tag.click({ position: { x: 8, y: 10 } });
    ok((await tag.count()) === 1, "タグの文字を押しただけで消える");
    await page.getByRole("button", { name: "タグ「旅行」を外す" }).click();
    await page.getByText("タグ「旅行」を外しました").waitFor();
    ok((await tag.count()) === 0, "タグが消えない");
    await page.keyboard.press("Control+z");
    await tag.waitFor();
    // 上限の8個目をEnterで追加しても、ほかのタグは消えない
    const tags = page.locator(".tag");
    const kept = await tags.count();
    for (let i = kept; i < 8; i++) {
      await page.getByRole("button", { name: "タグを追加" }).click();
      await page.keyboard.type(`追加${i}`);
      await page.keyboard.press("Enter");
    }
    await pause(page, 300);
    ok((await tags.count()) === 8, "8個目のタグを追加すると、ほかのタグが消える");
    await page.screenshot({ path: `${SHOTS}/tags-full.png` });
    // 続けて削除しても、1つずつ元に戻せる
    for (const name of ["追加7", "追加6"]) await page.getByRole("button", { name: `タグ「${name}」を外す` }).click();
    ok((await tags.count()) === 6, "続けて削除できない");
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+z");
    await pause(page, 300);
    ok((await tags.count()) === 8, "続けて削除したタグを、1つずつ元に戻せない");
    await page.keyboard.press("1");
    await page.getByRole("combobox", { name: "タグ" }).selectOption("");
    ok((await cards.count()) === 15, "タグを付けると、レシピが増える");
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/library.png` });
    return page;
  },

  async 戻る操作(browser) {
    const page = await open(browser, { view: "1" });
    const view = async (text) =>
      page.locator("nav.segments button[aria-current=true]", { hasText: text }).waitFor({ timeout: 20_000 });
    const list = page.locator(".recipes .scroll");
    await list.evaluate((node) => (node.scrollTop = 600));
    await pause(page, 200);
    const top = await list.evaluate((node) => node.scrollTop);
    await page.locator(".recipes .recipe").nth(9).click();
    await view("編集");
    await page.goBack();
    await view("レシピ");
    ok((await list.evaluate((node) => node.scrollTop)) === top, "一覧の位置が戻らない");
    await page.goForward();
    await view("編集");
    // 別のレシピへ移ってから戻ると、そのレシピが見える
    for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("1");
    await view("レシピ");
    await pause(page, 200);
    const isSeen = await page.locator('.recipes .recipe[aria-current="true"]').evaluate((node) => {
      const { top: from, bottom } = node.getBoundingClientRect();
      return from >= 0 && bottom <= innerHeight;
    });
    ok(isSeen, "選んでいるレシピが見えない");
    await page.keyboard.press("3");
    await page.reload();
    await view("写真");
    // 前の作業の失敗は、次の作業に残らない
    await page.evaluate(() => (location.hash = "#r=zzzz"));
    await page.getByText("リンクのレシピを開けませんでした").waitFor();
    await page.keyboard.press("2");
    await page.getByText("リンクのレシピを開けませんでした").waitFor({ state: "detached" });
    return page;
  },

  async リンク(browser) {
    const page = await open(browser);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    const [recipe, sim] = [await name(page), await value(page, "sim")];
    await page.getByRole("button", { name: "レシピの操作" }).click();
    await page.getByRole("button", { name: "リンクをコピー" }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    ok(link.includes("#r="), "リンクがない");
    const other = await open(browser, { hash: link.slice(link.indexOf("#")) });
    ok((await name(other)) === recipe && (await value(other, "sim")) === sim, "リンクで開けない");
    ok(!other.url().includes("#"), "リンクが残る");
    await other.context().close();
    const broken = await open(browser, { hash: "#r=zzzz", view: "1" });
    await broken.getByText("リンクのレシピを開けませんでした").waitFor();
    ok(!broken.url().includes("#"), "壊れたリンクが残る");
    await broken.context().close();
    return page;
  },

  async カメラで現像(browser) {
    const page = await open(browser);
    const folder = await mkdtemp(join(tmpdir(), "raf-"));
    await writeFile(join(folder, "xt5.RAF"), await patchRaf(page));
    await page.locator(".tools .open").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator("#photo-picker .plain").click(),
    ]);
    await chooser.setFiles(join(folder, "xt5.RAF"));
    await page.locator(".tools .open", { hasText: "xt5" }).waitFor({ timeout: 40_000 });
    await stageReady(page);
    // 画面の練習用カメラでは現像できない。押せない理由が出る
    await cameraTab(page).click();
    await page.getByRole("button", { name: "練習用カメラで試す" }).click();
    await page.getByText("練習用カメラでは使えません").waitFor({ timeout: 15_000 });
    ok(await page.getByRole("button", { name: "カメラで現像", exact: true }).isDisabled(), "練習用カメラで現像できる");
    await page.getByRole("button", { name: "接続を解除" }).click();
    await cameraTab(page).click();
    // 実機の代わりのカメラは、ひと目で分かる赤い画像を返す
    await page.evaluate(async () => {
      const { CameraSimulator } = await import("/src/camera/simulator.ts");
      const canvas = new OffscreenCanvas(600, 400);
      const context = canvas.getContext("2d");
      context.fillStyle = "#f00";
      context.fillRect(0, 0, 600, 400);
      const jpeg = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer());
      const device = new CameraSimulator({ firmware: "4.32", jpeg });
      const usb = { requestDevice: async () => device, addEventListener: () => {} };
      Object.defineProperty(navigator, "usb", { configurable: true, value: usb });
    });
    const at = async (x) => {
      const png = (await page.locator(".stage canvas").screenshot()).toString("base64");
      return page.evaluate(
        async ([data, where]) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext("2d");
          context.drawImage(image, 0, 0);
          const { data: pixel } = context.getImageData(Math.round(image.width * where), image.height / 2, 1, 1);
          return [pixel[0], pixel[1], pixel[2]];
        },
        [png, x],
      );
    };
    const isRed = ([r, g, b]) => r > 230 && g < 30 && b < 30;
    await cameraTab(page).click();
    await page.getByRole("button", { name: "X-\u2060T5を選択" }).click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    await page.getByRole("button", { name: "カメラで現像", exact: true }).click();
    const label = page.locator(".side", { hasText: "カメラで現像（標準）" });
    await label.waitFor({ timeout: 30_000 });
    await pause(page, 1000);
    ok(isRed(await at(0.3)), "カメラで現像した画像が左に出ない");
    ok(!isRed(await at(0.7)), "近似プレビューが右に出ない");
    await page.screenshot({ path: `${SHOTS}/developed.png` });
    // 別のレシピにしたら、違うレシピどうしの比較は終わる。カメラのJPEGは元のまま
    await page.locator("section.edit nav button").nth(3).click();
    await label.waitFor({ state: "detached" });
    await page.keyboard.press("c");
    await page.locator(".side", { hasText: "カメラのJPEG" }).waitFor();
    await pause(page, 1000);
    ok(!isRed(await at(0.3)), "カメラのJPEGが、カメラで現像した画像に置きかわった");
    await rm(folder, { recursive: true });
    return page;
  },

  async 大きな写真(browser) {
    const page = await open(browser);
    const jpeg = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(7728, 5152);
      const context = canvas.getContext("2d");
      context.fillStyle = "#6a7a58";
      context.fillRect(0, 0, 7728, 5152);
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer())];
    });
    await page.locator(".tools .open").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.locator("#photo-picker .plain").click(),
    ]);
    await chooser.setFiles({ name: "大きな写真.jpg", mimeType: "image/jpeg", buffer: Buffer.from(jpeg) });
    await page.locator(".tools .open", { hasText: "大きな写真" }).waitFor({ timeout: 30_000 });
    await stageReady(page);
    const percent = async () => Number.parseInt(await page.locator(".zoom .percent").innerText(), 10);
    const [fit, width] = [await percent(), (await page.locator(".stage").boundingBox()).width];
    ok(fit / 100 <= width / 7728 + 0.01, `拡大率が、元の写真の画素を基準にしていない: ${fit}%`);
    ok(!(await page.locator(".reduced").isVisible()), "拡大していないのに、縮小した写真だと出る");
    await page.keyboard.press("9");
    await page.locator(".zoom .percent", { hasText: "100%" }).waitFor();
    await page.getByText("長辺4096pxの縮小版のため、細部は元の写真と違います").waitFor();
    return page;
  },

  async 写真を読む(browser) {
    const page = await open(browser);
    const png = await page.evaluate(async () => {
      const canvas = new OffscreenCanvas(900, 1350);
      const context = canvas.getContext("2d");
      const paint = context.createLinearGradient(0, 0, 900, 1350);
      for (const [at, color] of [
        [0, "#e8d8c0"],
        [0.5, "#5a7a48"],
        [1, "#1a2030"],
      ])
        paint.addColorStop(at, color);
      context.fillStyle = paint;
      context.fillRect(0, 0, 900, 1350);
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer())];
    });
    const load = async (files) => {
      if (!(await page.locator(".photos").isVisible())) await page.locator(".tools .open").click();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator("#photo-picker .plain, .photos .primary").click(),
      ]);
      await chooser.setFiles(files);
    };
    await load({ name: "縦の写真.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png) });
    await page.locator(".tools .open", { hasText: "縦の写真" }).waitFor();
    await page.locator(".about", { hasText: "画像ファイルからの近似プレビュー" }).waitFor();
    await page.keyboard.press("t");
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/portrait.png` });
    await page.keyboard.press("Escape");
    await page.keyboard.press("c");
    await pause(page, 600);
    ok(await page.locator(".side", { hasText: "読み込んだ画像" }).isVisible(), "元の画像と比較できない");
    await page.screenshot({ path: `${SHOTS}/portrait-compare.png` });
    await reload(page);
    ok((await page.locator(".tools .open").innerText()).includes("縦の写真"), "開き直すと写真が消える");
    // 一覧の下のほうで読み込んでも、読み込んだ写真が見える
    await show(page, "3");
    await page.locator(".photos .scroll").evaluate((list) => (list.scrollTop = list.scrollHeight));
    await load({ name: "次の写真.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png) });
    await page.waitForFunction(() => {
      const [photo, list] = ['.photos [aria-label="次の写真"]', ".photos .scroll"].map((item) =>
        document.querySelector(item)?.getBoundingClientRect(),
      );
      return photo && photo.bottom > list.top && photo.top < list.bottom;
    });
    await page.locator(".photos .remove").first().click();
    await show(page, "2");
    await load({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await page.locator(".notice.problem", { hasText: "「notes.txt」を読み込めません" }).waitFor();
    await page.locator(".notice.problem", { hasText: "写真の一覧に追加されていません" }).waitFor();
    await load({ name: "切れた.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png.slice(0, 300)) });
    await page.locator(".notice.problem", { hasText: "「切れた.jpg」を読み込めません" }).waitFor();
    await show(page, "3");
    await pause(page, 1500);
    await page.screenshot({ path: `${SHOTS}/photos.png` });
    await page.locator(".photos .remove").first().click();
    ok((await page.locator(".photos .scroll .photo").count()) === 20, "一覧から外せない");
    await page.locator(".notice .act").click();
    ok((await page.locator(".photos .scroll .photo").count()) === 21, "外したあと戻せない");
    // 知らせに触れている間は待ち、戻せば写真のファイルも残っている。外したあとに読み込んだ写真も消えない
    await page.locator(".photos .remove").first().click();
    await page.locator(".notice").hover();
    await pause(page, 10_500);
    await page.locator(".notice .act").click();
    await pause(page, 500);
    await reload(page);
    ok((await page.locator(".tools .open").innerText()).includes("縦の写真"), "戻した写真のファイルが消えた");
    await show(page, "3");
    await page.locator(".photos .remove").first().click();
    await page.waitForFunction(async () => {
      const { db } = await import("/src/store/db.ts");
      return (await db.all("photos")).some(({ removedAt }) => removedAt !== undefined);
    });
    await reload(page, "3");
    ok((await page.locator(".photos .scroll .photo").count()) === 20, "外した写真が、開き直すと戻る");

    // 標準（PROVIA）のままなら、読み込んだ画像と同じ色になる
    const colors = ["#282828", "#808080", "#d8d8d8", "#ececec", "#e0b090", "#a8d0f0", "#507038", "#f8e8c8"];
    const patches = await page.evaluate(async (fills) => {
      const canvas = new OffscreenCanvas(1600, 1000);
      const context = canvas.getContext("2d");
      fills.forEach((fill, i) => {
        context.fillStyle = fill;
        context.fillRect((i % 4) * 400, i < 4 ? 0 : 500, 400, 500);
      });
      return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer())];
    }, colors);
    await load({ name: "色.png", mimeType: "image/png", buffer: Buffer.from(patches) });
    await show(page, "2");
    await page.locator(".tools .open", { hasText: "色" }).waitFor();
    await page.locator("nav li button", { hasText: "標準" }).first().click();
    await pause(page, 1500);
    await page.screenshot({ path: `${SHOTS}/patches.png` });
    const drawn = await page.evaluate(
      async ({ shot, count }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        // 写真のまわりは #f4f4f4 なので、そうでない所の端が写真の端になる
        let [left, right, top, bottom] = [image.width, 0, image.height, 0];
        for (let y = 0; y < image.height; y++)
          for (let x = 0; x < image.width; x++) {
            const at = (y * image.width + x) * 4;
            if (Math.abs(data[at] - 0xf4) + Math.abs(data[at + 2] - 0xf4) > 6) {
              [left, right] = [Math.min(left, x), Math.max(right, x)];
              [top, bottom] = [Math.min(top, y), Math.max(bottom, y)];
            }
          }
        return Array.from({ length: count }, (_, i) => {
          const x = Math.round(left + ((right - left) * ((i % 4) + 0.5)) / 4);
          const y = Math.round(top + (bottom - top) * (i < 4 ? 0.25 : 0.75));
          return Array.from(data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3));
        });
      },
      { shot: (await page.locator(".stage canvas").screenshot()).toString("base64"), count: colors.length },
    );
    colors.forEach((color, i) => {
      const want = [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
      const off = Math.max(...want.map((value, j) => Math.abs(value - drawn[i][j])));
      ok(off <= 4, `${color} が rgb(${drawn[i]}) になる`);
    });
    return page;
  },

  async 外した写真(browser) {
    const page = await open(browser, { view: "3" });
    const mine = page.locator(".photos li:has(.remove)");
    const load = async () => {
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "写真を読み込む" }).click(),
      ]);
      await chooser.setFiles("public/icon-512.png");
      await mine.waitFor();
    };
    const records = () =>
      page.evaluate(async () => {
        const { db } = await import("/src/store/db.ts");
        return (await db.all("photos")).map(({ removedAt }) => removedAt !== undefined);
      });
    const saved = async (count) => {
      for (let i = 0; i < 50 && (await records()).length < count; i++) await pause(page, 100);
    };
    // 保存が終わる前に外した写真は、開き直しても戻らない
    await page.evaluate(async () => {
      const { db } = await import("/src/store/db.ts");
      const put = db.put.bind(db);
      db.put = async (...args) => {
        db.put = put;
        await new Promise((done) => setTimeout(done, 1500));
        return put(...args);
      };
    });
    await load();
    await page.locator(".photos .remove").click();
    await saved(1);
    await pause(page, 300);
    ok((await records()).every(Boolean), "保存が終わる前に外した写真が残る");
    await reload(page, "3");
    ok((await mine.count()) === 0, "外した写真が、開き直すと出る");
    await load();
    await saved(2);
    // 読み込んでから長くたった写真を外し、取り消せる間に、別のタブを開く
    await page.locator(".photos .remove").focus();
    await page.keyboard.press("Enter");
    await mine.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.matches(".photos .photo"));
    const context = page.context();
    await context.addInitScript(() => {
      const { now } = Date;
      Date.now = () => now() + 11 * 60_000;
    });
    const other = await context.newPage();
    await other.goto(URL_);
    await show(other, "3");
    await pause(other, 1500);
    ok((await other.locator(".photos .remove").count()) === 0, "外した写真が、別のタブに出る");
    await page.getByRole("button", { name: "取り消す" }).click();
    await mine.waitFor();
    await reload(page, "3");
    await page.locator(".photos .pick-photo").first().click();
    await stageReady(page);
    await pause(page, 500);
    ok((await page.getByText("この写真のファイルが見つかりません").count()) === 0, "取り消した写真のファイルが消えた");
    // 外した記録を残せなかった写真は、一覧に戻して知らせる
    await page.keyboard.press("3");
    await mine.waitFor();
    await page.evaluate(async () => {
      const { db } = await import("/src/store/db.ts");
      const put = db.put.bind(db);
      db.put = async () => {
        db.put = put;
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await page.locator(".photos .remove").click();
    await page.getByText("写真を一覧から外せませんでした").waitFor();
    ok((await mine.count()) === 1, "外せなかった写真が、一覧から消える");
    await reload(page, "3");
    ok((await mine.count()) === 1, "外せなかった写真が、開き直すと消える");
    return page;
  },

  async RAFの色(browser) {
    // 組み立てた RAF を、写真を開くときと同じ道で読み、色・明るさの比・ホワイトバランスを確かめる
    const page = await open(browser);
    const read = async (raf) =>
      page.evaluate(async (data) => {
        const { loadFile } = await import("/src/photo/load.ts");
        const { fromHalf } = await import("/src/photo/pixels.ts");
        const photo = await loadFile(new Blob([Uint8Array.fromBase64(data)]));
        const { width, height, data: from } = photo.pixels;
        const colors = [0, 1, 2, 3, 4, 5].map((i) => {
          const [x, y] = [Math.floor((width * ((i % 3) + 0.5)) / 3), Math.floor(height * (i < 3 ? 0.25 : 0.75))];
          return [0, 1, 2].map((c) => fromHalf(from[(y * width + x) * 4 + c]));
        });
        return { colors, kelvin: photo.kelvin, damaged: photo.damaged, model: photo.model };
      }, raf.toString("base64"));
    // 明るさは全体でそろえ直すので、最初の灰色の G を基準にした比で比べる
    const check = ({ colors }, label) =>
      PATCHES.forEach((light, i) => {
        const seen = colors[i].map((color) => (color / colors[0][1]) * PATCHES[0][1]);
        const isSame = seen.every((color, c) => Math.abs(color - light[c]) < 0.03 * light[c] + 0.002);
        ok(isSame, `${label}: 面${i + 1}の色が違う: ${seen.map((color) => color.toFixed(3))}（正しくは ${light}）`);
      });
    const auto = await read(await patchRaf(page));
    ok(auto.model === "X-T5" && !auto.damaged, `正しい RAF を読めない: ${auto.model} ${auto.damaged}`);
    check(auto, "AUTO で撮影");
    // ホワイトバランスを固定して撮った RAF も、AUTO の色で読む
    check(await read(await patchRaf(page, { shot: [1.1, 3.2] })), "ホワイトバランスを固定して撮影");
    // 記録の途中が壊れたファイルは、読めても知らせる
    const broken = await patchRaf(page);
    broken.fill(0x01, Math.round(broken.length * 0.6), Math.round(broken.length * 0.7));
    ok((await read(broken)).damaged, "途中が壊れた RAF を、正しいものとして扱う");
    return page;
  },

  async JPEGの色(browser) {
    // 色の分かっている写真を、あるフィルムシミュレーションで JPEG に仕上げてから読み、PROVIA で描いたときの差を測る
    const page = await open(browser);
    const seen = await page.evaluate(async () => {
      const { Developer } = await import("/src/engine/developer.ts");
      const { loadFilm } = await import("/src/engine/film.ts");
      const { lookOf } = await import("/src/engine/look.ts");
      const { loadFile } = await import("/src/photo/load.ts");
      const { toHalf } = await import("/src/photo/pixels.ts");
      const { DEFAULTS } = await import("/src/recipe/settings.ts");
      const [width, height] = [320, 240];
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [width, height];
      const developer = new Developer(canvas, await loadFilm());
      const whole = { x: 0, y: 0, width, height };
      const draw = (photo, sim) => {
        developer.draw(photo, [{ clip: whole, photo: whole, look: lookOf({ ...DEFAULTS, sim }, 5300) }]);
        const copy = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
        copy.drawImage(canvas, 0, 0);
        return copy;
      };
      const data = new Uint16Array(width * height * 4);
      for (let i = 0; i < width * height; i++) {
        const [x, y] = [(i % width) / width, Math.floor(i / width) / height];
        const light = 0.03 + 0.6 * y ** 2;
        const angle = x * 2 * Math.PI;
        const color = [0, 2, 4].map((turn) => toHalf(light * (1 + 0.45 * Math.cos(angle - (turn * Math.PI) / 3))));
        data.set([...color, toHalf(1)], i * 4);
      }
      const photo = developer.add({ kind: "camera", width, height, data });
      const goal = draw(photo, "provia").getImageData(0, 0, width, height).data;
      const result = [];
      for (const [sim, mode] of [
        ["classic-chrome", 0x6_00],
        ["velvia", 0x2_00],
        ["classic-neg", 0x8_00],
        ["eterna", 0x7_00],
      ]) {
        const blob = await draw(photo, sim).canvas.convertToBlob({ type: "image/jpeg", quality: 0.98 });
        const jpeg = new Uint8Array(await blob.arrayBuffer());
        // カメラと同じ形の記録（MakerNote）を、JPEG の先頭に足す
        const note = Array.from("FUJIFILM", (letter) => letter.charCodeAt(0));
        note.push(12, 0, 0, 0, 1, 0, 0x01, 0x14, 3, 0, 1, 0, 0, 0, mode & 255, mode >> 8, 0, 0);
        const marked = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, note.length + 2, ...note, ...jpeg.subarray(2)]);
        const gapOf = async (file) => {
          const loaded = await loadFile(new Blob([file], { type: "image/jpeg" }));
          const again = developer.add(loaded.pixels);
          const drawn = draw(again, "provia").getImageData(0, 0, width, height).data;
          developer.remove(again);
          return drawn.reduce((sum, value, i) => sum + Math.abs(value - goal[i]), 0) / (width * height * 3);
        };
        result.push({ sim, known: await gapOf(marked), unknown: await gapOf(jpeg) });
      }
      return result;
    });
    if (process.env.VERBOSE) console.log(seen);
    const wrong = seen.filter(({ known, unknown }) => known > 3 || known > unknown / 2);
    ok(wrong.length === 0, `JPEG に付いた色を取り除けない: ${JSON.stringify(wrong)}`);
    return page;
  },

  async RAFを読む(browser) {
    const page = await open(browser);
    if (!process.env.RAF) {
      return skip(page);
    }
    const load = async (path) => {
      await page.locator(".tools .open").click();
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.locator("#photo-picker .plain").click(),
      ]);
      await chooser.setFiles(path);
    };
    await load(process.env.RAF);
    await page.locator(".tools .open", { hasText: basename(process.env.RAF, ".RAF") }).waitFor({ timeout: 40_000 });
    await stageReady(page);
    await pause(page, 1500);
    await page.keyboard.press("c");
    await pause(page, 800);
    ok(await page.locator(".side", { hasText: "カメラのJPEG" }).isVisible(), "カメラのJPEGと比較できない");
    await page.screenshot({ path: `${SHOTS}/raf.png` });
    // 同じフィルムシミュレーションにそろえて、カメラの JPEG との色の差を測る
    const label = await page.locator(".side", { hasText: "カメラのJPEG" }).innerText();
    await compareAll(page, "sim");
    await page.locator(".tiles button", { hasText: label.match(/（(.+)）/)[1] }).click();
    // 撮影時のWBシフトもそろえる
    for (const [at, steps] of shiftOf(await readFile(process.env.RAF)).entries()) {
      await range(page, "shift").nth(at).focus();
      for (let i = 0; i < Math.abs(steps); i++)
        await page.keyboard.press(
          (at === 0 ? ["ArrowLeft", "ArrowRight"] : ["ArrowDown", "ArrowUp"])[Number(steps > 0)],
        );
    }
    console.log(`  ${await value(page, "shift")}`);
    await stageReady(page);
    await page.keyboard.press("c");
    await page.locator(".divider").waitFor();
    const whole = async (key) => {
      await page.locator(".divider").focus();
      await page.keyboard.press(key);
      await pause(page, 600);
      return (await page.locator(".stage canvas").screenshot()).toString("base64");
    };
    const far = await page.evaluate(
      async (shots) => {
        const [w, h] = [48, 32];
        const [a, b] = await Promise.all(
          shots.map(async (shot) => {
            const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
            const context = new OffscreenCanvas(w, h).getContext("2d");
            context.imageSmoothingQuality = "high";
            context.drawImage(image, 0, 0, w, h);
            return context.getImageData(0, 0, w, h).data;
          }),
        );
        return [0, 1, 2].map(
          (c) => a.reduce((sum, value, i) => sum + (i % 4 === c ? Math.abs(value - b[i]) : 0), 0) / (w * h),
        );
      },
      [await whole("End"), await whole("Home")],
    );
    console.log(`  カメラのJPEGとの差の平均（0〜255）: ${far.map((value) => value.toFixed(1)).join(" ")}`);
    ok(Math.max(...far) < 12, `カメラのJPEGと色が離れすぎている: ${far}`);
    // ホワイトバランスを固定して撮った RAF でも、AUTO のプレビューは変わらない
    const fixed = await readFile(process.env.RAF);
    const start = fixed.readUInt32BE(0x64);
    const entry = fixed.indexOf(Buffer.from([0x0e, 0xf0, 4, 0, 3, 0, 0, 0]), start);
    const levels = start + fixed.readUInt32LE(entry + 8);
    fixed.writeUInt32LE(Math.round(fixed.readUInt32LE(levels + 4) * 0.55), levels + 4);
    fixed.writeUInt32LE(Math.round(fixed.readUInt32LE(levels + 8) * 1.6), levels + 8);
    const place = await mkdtemp(join(tmpdir(), "raf-"));
    await writeFile(join(place, "fixed.RAF"), fixed);
    const average = async () => {
      await show(page, "2");
      await pause(page, 1200);
      const shot = (await page.locator(".stage canvas").screenshot()).toString("base64");
      return page.evaluate(async (data) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
        const context = new OffscreenCanvas(1, 1).getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, shot);
    };
    await blur(page);
    await page.keyboard.press("c");
    const before = await average();
    await load(join(place, "fixed.RAF"));
    await page.locator(".tools .open", { hasText: "fixed" }).waitFor({ timeout: 40_000 });
    await stageReady(page);
    const after = await average();
    const shift = Math.max(...before.map((color, i) => Math.abs(color - after[i])));
    ok(shift <= 6, `撮影時のホワイトバランスで色が変わる: ${before} → ${after}`);
    await rm(place, { recursive: true });
    // 記録の途中が壊れたファイルは、読めても知らせる
    const bytes = await readFile(process.env.RAF);
    bytes.fill(0x5a, Math.round(bytes.length * 0.55), Math.round(bytes.length * 0.57));
    const folder = await mkdtemp(join(tmpdir(), "raf-"));
    await writeFile(join(folder, "damaged.RAF"), bytes);
    await load(join(folder, "damaged.RAF"));
    await page.getByText("壊れている可能性があります").waitFor({ timeout: 40_000 });
    await rm(folder, { recursive: true });
    // LibRaw が壊れた場所を記録に出すのは正しい動き
    page.errors = page.errors.filter((message) => !message.includes("data corrupted at"));
    return page;
  },

  async 設定の向き(browser) {
    // 実際に描いた画素で、値を上げたときに明るさや色がどちらへ動くかを確かめる
    const page = await open(browser);
    const seen = await page.evaluate(async () => {
      const { Developer } = await import("/src/engine/developer.ts");
      const { loadFilm } = await import("/src/engine/film.ts");
      const { lookOf } = await import("/src/engine/look.ts");
      const { DEFAULTS } = await import("/src/recipe/settings.ts");
      const side = 160;
      const picture = new OffscreenCanvas(side * 4, side * 2);
      const context = picture.getContext("2d");
      const names = ["light", "middle", "dark", "red", "blue", "stripes", "fine", "skin"];
      const place = (name) => {
        const i = names.indexOf(name);
        return [(i % 4) * side, Math.floor(i / 4) * side];
      };
      const fills = {
        light: "#d2d2d2",
        middle: "#808080",
        dark: "#323232",
        red: "#b83a30",
        blue: "#4878b8",
        skin: "#d8a888",
      };
      for (const [name, fill] of Object.entries(fills)) {
        context.fillStyle = fill;
        context.fillRect(...place(name), side, side);
      }
      for (const [name, width] of [
        ["stripes", 20],
        ["fine", 2],
      ]) {
        const [x, y] = place(name);
        for (let at = 0; at < side; at += width) {
          context.fillStyle = (at / width) % 2 ? "#606060" : "#a0a0a0";
          context.fillRect(x + at, y, width, side);
        }
      }
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [picture.width, picture.height];
      const developer = new Developer(canvas, await loadFilm());
      const image = picture.transferToImageBitmap();
      const photo = developer.add({ kind: "finished", width: image.width, height: image.height, image });
      const whole = { x: 0, y: 0, width: image.width, height: image.height };
      const copy = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true });
      const measure = (change) => {
        developer.draw(photo, [{ clip: whole, photo: whole, look: lookOf({ ...DEFAULTS, ...change }, 5300) }]);
        copy.drawImage(canvas, 0, 0);
        return Object.fromEntries(
          names.map((name) => {
            const [x, y] = place(name);
            const { data } = copy.getImageData(x + 30, y + 30, side - 60, side - 60);
            const sum = [0, 0, 0];
            const lumas = [];
            for (let i = 0; i < data.length; i += 4) {
              for (const j of [0, 1, 2]) sum[j] += data[i + j];
              lumas.push(0.21 * data[i] + 0.72 * data[i + 1] + 0.07 * data[i + 2]);
            }
            const [r, g, b] = sum.map((total) => total / lumas.length);
            const luma = lumas.reduce((a, c) => a + c, 0) / lumas.length;
            const spread = Math.sqrt(lumas.reduce((a, c) => a + (c - luma) ** 2, 0) / lumas.length);
            return [name, { luma, spread, warm: r - b, vivid: Math.max(r, g, b) - Math.min(r, g, b), blue: b - g }];
          }),
        );
      };
      const mono = { sim: "acros" };
      // [名前, 下げた設定, 上げた設定, 見る場所, 見る量, 動く向き]
      return [
        ["ハイライト", { highlight: -2 }, { highlight: 4 }, "light", "luma", 1],
        ["シャドウ", { shadow: -2 }, { shadow: 4 }, "dark", "luma", -1],
        ["カラー", { color: -4 }, { color: 4 }, "red", "vivid", 1],
        ["カラークローム・エフェクト", {}, { chrome: "strong" }, "red", "luma", -1],
        ["カラークローム ブルー", {}, { chromeBlue: "strong" }, "blue", "luma", -1],
        ["WBシフト R", { shiftR: -9 }, { shiftR: 9 }, "middle", "warm", 1],
        ["WBシフト B", { shiftB: -9 }, { shiftB: 9 }, "middle", "warm", -1],
        ["色温度", { wb: "kelvin", kelvin: 3000 }, { wb: "kelvin", kelvin: 9000 }, "middle", "warm", 1],
        ["ダイナミックレンジ", { dr: "100" }, { dr: "400" }, "light", "luma", -1],
        ["Dレンジ優先", {}, { priority: "strong" }, "dark", "luma", 1],
        ["明瞭度", { clarity: -5 }, { clarity: 5 }, "stripes", "spread", 1],
        ["シャープネス", { sharpness: -4 }, { sharpness: 4 }, "fine", "spread", 1],
        ["グレイン・エフェクト", {}, { grain: "strong-large" }, "middle", "spread", 1],
        ["グレインの大きさ", { grain: "strong-small" }, { grain: "strong-large" }, "middle", "spread", 1],
        ["Velvia", {}, { sim: "velvia" }, "red", "vivid", 1],
        ["ACROS", {}, mono, "red", "vivid", -1],
        ["モノクロームカラー WC", { ...mono, monoWarm: -9 }, { ...mono, monoWarm: 9 }, "middle", "warm", 1],
      ].map(([label, low, high, where, what, direction]) => {
        const [from, to] = [low, high].map((change) => measure(change)[where][what]);
        return { label, from, to, moved: (to - from) * direction };
      });
    });
    const wrong = seen.filter(({ moved }) => !(moved > 1));
    ok(wrong.length === 0, `向きが違うか、変わらない: ${JSON.stringify(wrong)}`);
    return page;
  },

  async 階調(browser) {
    // 暗い所から白飛びの上まで続く帯を描き、どの設定でも明るさが戻ったり、急に飛んだりしないかを確かめる
    const page = await open(browser);
    const seen = await page.evaluate(async () => {
      const { Developer } = await import("/src/engine/developer.ts");
      const { loadFilm } = await import("/src/engine/film.ts");
      const { lookOf } = await import("/src/engine/look.ts");
      const { toHalf } = await import("/src/photo/pixels.ts");
      const { DEFAULTS } = await import("/src/recipe/settings.ts");
      const [width, height] = [1024, 8];
      const canvas = document.createElement("canvas");
      [canvas.width, canvas.height] = [width, height];
      const developer = new Developer(canvas, await loadFilm());
      const whole = { x: 0, y: 0, width, height };
      const copy = new OffscreenCanvas(width, height).getContext("2d", { willReadFrequently: true });
      const result = [];
      for (const [label, tint] of [
        ["灰色", [1, 1, 1]],
        ["橙色", [1, 0.55, 0.3]],
        ["青", [0.4, 0.6, 1]],
      ]) {
        const data = new Uint16Array(width * height * 4);
        for (let i = 0; i < width * height; i++) {
          const light = ((i % width) / (width - 1)) ** 2.2 * 4;
          data.set([...tint.map((part) => toHalf(part * light)), toHalf(1)], i * 4);
        }
        const photo = developer.add({ kind: "camera", width, height, data });
        for (const change of [{}, { dr: "200" }, { dr: "400" }, { priority: "strong" }, { highlight: 4, shadow: 4 }]) {
          developer.draw(photo, [{ clip: whole, photo: whole, look: lookOf({ ...DEFAULTS, ...change }, 5300) }]);
          copy.drawImage(canvas, 0, 0);
          const { data: drawn } = copy.getImageData(0, 0, width, height);
          const lumas = Array.from({ length: width }, (_, x) => {
            let sum = 0;
            for (let y = 0; y < height; y++) {
              const at = (y * width + x) * 4;
              sum += 0.21 * drawn[at] + 0.72 * drawn[at + 1] + 0.07 * drawn[at + 2];
            }
            return sum / height;
          });
          const steps = lumas.slice(1).map((luma, i) => luma - lumas[i]);
          result.push({
            label: `${label} ${JSON.stringify(change)}`,
            back: -Math.min(...steps),
            jump: Math.max(...steps),
            range: lumas.at(-1) - lumas[0],
          });
        }
        developer.remove(photo);
      }
      return result;
    });
    if (process.env.VERBOSE) console.log(seen);
    const wrong = seen.filter(({ back, jump, range }) => back > 1.5 || jump > 3 || range < 150);
    ok(wrong.length === 0, `階調が途切れる: ${JSON.stringify(wrong)}`);
    return page;
  },

  async 比較と拡大(browser) {
    const page = await open(browser);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("c");
    const divider = page.getByRole("slider", { name: "境界線の位置" });
    // 境界線が中央で止まるのを待つ
    await page.waitForFunction(() => {
      const [line, stage] = [document.querySelector("[role=slider]"), document.querySelector(".stage")];
      const [a, b] = [line, stage].map((item) => item?.getBoundingClientRect());
      return a && b && Math.abs(a.x + a.width / 2 - b.x - b.width / 2) < 1;
    });
    const box = await divider.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 200, box.y + 200, { steps: 5 });
    await page.mouse.up();
    const place = await divider.getAttribute("aria-valuenow");
    ok(Number(place) > 60, "境界線が動かない");
    // スリープなどで描画の機能が失われて戻っても、比較の境界線は同じ位置に残る
    await page.evaluate(async () => {
      const lose = document.querySelector(".stage canvas").getContext("webgl2").getExtension("WEBGL_lose_context");
      lose.loseContext();
      await new Promise((done) => setTimeout(done, 300));
      lose.restoreContext();
    });
    await pause(page, 1000);
    await stageReady(page);
    ok((await divider.getAttribute("aria-valuenow")) === place, "描画が戻ると、境界線が動く");
    await divider.focus();
    await page.keyboard.press("End");
    ok((await divider.getAttribute("aria-valuenow")) === "100", "キーで境界線が動かない");
    await page.keyboard.press("Home");
    await page.screenshot({ path: `${SHOTS}/compare.png` });
    await page.keyboard.press("c");
    await blur(page);
    const percent = async () => Number.parseInt(await page.locator(".zoom .percent").innerText(), 10);
    const fit = await percent();
    await page.keyboard.press("9");
    await page.locator(".zoom .percent", { hasText: "100%" }).waitFor();
    await page.keyboard.press("0");
    await page.locator(".zoom .percent", { hasText: `${fit}%` }).waitFor();
    // 1段ずつ拡大しても、100%をとばさない。遅い環境では動きの途中で止まって見えるので、次の倍率を待つ
    for (let step = 1, wanted = fit; wanted < 100; step++) {
      wanted = Math.min(100, fit * 1.5 ** step);
      await page.keyboard.press("+");
      const reached = await page
        .waitForFunction(
          (value) => Math.abs(Number.parseInt(document.querySelector(".zoom .percent").textContent, 10) - value) <= 2,
          wanted,
          { timeout: 10_000 },
        )
        .catch(() => null);
      await pause(page, 300);
      ok(reached && (await percent()) <= 100, `拡大が${Math.round(wanted)}%で止まらない: ${await percent()}%`);
    }
    await page.keyboard.press("0");
    await page.locator(".zoom .percent", { hasText: `${fit}%` }).waitFor();
    const canvas = await page.locator(".stage canvas").boundingBox();
    await page.mouse.click(canvas.x + 400, canvas.y + 300);
    await page.waitForFunction(
      (old) => Number.parseInt(document.querySelector(".zoom .percent").textContent, 10) > old * 1.8,
      fit,
      { timeout: 10_000 },
    );
    await page.mouse.move(canvas.x + 400, canvas.y + 300);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 200, canvas.y + 200, { steps: 4 });
    await page.mouse.up();
    ok((await percent()) > fit, "動かしただけで縮んだ");
    await page.keyboard.press("0");
    // レシピを押した直後も、スペースで元の写真が見え、矢印でフォーカスが一緒に移る
    const shot = async () => (await page.locator(".stage canvas").screenshot()).toString("base64");
    await page.locator("nav li button").nth(12).click();
    await pause(page, 900);
    const applied = await shot();
    await page.keyboard.down("Space");
    await pause(page, 300);
    ok((await shot()) !== applied, "スペースで元の写真が出ない");
    await page.keyboard.up("Space");
    await page.keyboard.press("ArrowRight");
    ok(
      await page.evaluate(() => document.activeElement === document.querySelector("nav li [aria-current=true]")),
      "矢印でレシピを変えると、フォーカスが前のレシピに残る",
    );
    // 選択ボタンやメニューを使った直後でも、同じように見える
    for (const used of [".row .segments label", ".row select"]) {
      const target = page.locator(used).last();
      if (used.endsWith("select")) await target.evaluate((select) => select.focus());
      else await target.click();
      await pause(page, 600);
      const changed = await shot();
      await page.keyboard.down("Space");
      await pause(page, 600);
      ok((await shot()) !== changed, `${used} を使った直後に、スペースで元の写真が出ない`);
      await page.keyboard.up("Space");
      await pause(page, 600);
      ok((await shot()) === changed, `${used}: スペースを離しても、レシピに戻らない`);
    }
    await blur(page);
    await page.keyboard.press("f");
    await pause(page, 500);
    ok(!(await page.locator(".panel").isVisible()), "写真だけにならない");
    await page.screenshot({ path: `${SHOTS}/only.png` });
    await page.keyboard.press("Escape");
    ok(await page.locator(".panel").isVisible(), "写真だけから戻れない");
    return page;
  },

  async 写真一覧(browser) {
    const page = await open(browser, { view: "3" });
    await page.locator("nav li button").nth(1).click();
    await page.getByText("すべての写真に「夕方の暖かい光」が適用されています").waitFor();
    ok((await page.locator(".photos .scroll .photo").count()) >= 20, "写真が並ばない");
    const rows = await page.locator(".photos .scroll li").evaluateAll((items) => {
      const tops = new Map();
      for (const item of items) {
        const { top, height } = item.getBoundingClientRect();
        tops.set(top, [...(tops.get(top) ?? []), Math.round(height)]);
      }
      return [...tops.values()].filter((heights) => Math.max(...heights) - Math.min(...heights) > 2);
    });
    ok(rows.length === 0, `同じ行の写真の高さがそろわない: ${JSON.stringify(rows)}`);
    const photo = page.getByRole("button", { name: "カラフルな家並み" });
    await photo.click();
    await stageReady(page);
    ok((await page.locator(".tools .open").innerText()).includes("カラフルな家並み"), "選んだ写真が開かない");
    await page.keyboard.press("ArrowDown");
    ok(!(await page.locator(".tools .open").innerText()).includes("カラフルな家並み"), "矢印で写真が変わらない");
    return page;
  },

  async 模擬カメラ(browser) {
    const page = await open(browser);
    await cameraTab(page).click();
    await page.screenshot({ path: `${SHOTS}/camera-idle.png` });
    await page.getByRole("button", { name: "練習用カメラで試す" }).click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    // 元に戻せない登録では、テストも始められない
    await page.locator(".slots li > button").nth(6).click();
    await page.getByText("C7には、このアプリでは書き込めない値があります").waitFor();
    ok((await page.getByRole("button", { name: "登録テストを実行" }).count()) === 0, "元に戻せない登録でテストできる");
    await page.screenshot({ path: `${SHOTS}/camera-untestable.png` });
    await page.locator(".slots li > button").nth(2).click();
    ok(await page.locator(".side", { hasText: "今のC3" }).isVisible(), "今の登録と比較できない");
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByText("登録テストに成功しました").waitFor({ timeout: 20_000 });
    await blur(page);
    await page.keyboard.press("ArrowRight");
    await page.locator("#name-hint").waitFor();
    const input = page.locator(".put input");
    await input.fill("雨");
    ok(await page.getByRole("button", { name: "C3に登録" }).isDisabled(), "日本語の登録名を止めない");
    await page.getByText("「雨」は使えません").waitFor();
    await input.fill("WEST SUN");
    await page.getByRole("button", { name: "C3に登録" }).click();
    await page.locator(".status").waitFor();
    ok((await page.getByText("練習用カメラに接続してください").count()) === 0, "接続しているのに、接続を促す");
    await page.screenshot({ path: `${SHOTS}/camera-writing.png` });
    const closes = () => page.evaluate(() => dispatchEvent(new Event("beforeunload", { cancelable: true })));
    ok(!(await closes()), "登録中に、確認なしでページを閉じられる");
    // ほかの画面へ移っても、登録中だと分かる
    await page.keyboard.press("1");
    await page.locator(".banner", { hasText: /C3に「夕方の暖かい光」を登録中です。(?!\s*USB)/ }).waitFor();
    await page.screenshot({ path: `${SHOTS}/status-writing.png` });
    await page.getByRole("button", { name: "詳細を表示" }).click();
    await page.getByText("C3に「夕方の暖かい光」を登録しました").waitFor({ timeout: 20_000 });
    ok(await closes(), "登録が終わっても、閉じる前に確認が出る");
    await page.screenshot({ path: `${SHOTS}/camera-written.png` });
    ok((await page.locator(".slots .name").nth(2).innerText()) === "WEST SUN", "登録名が変わらない");
    await page.getByRole("button", { name: "C3を変更前の設定に戻す" }).click();
    await page.getByText("C3を変更前の設定に戻しました").waitFor({ timeout: 20_000 });
    ok((await page.locator(".slots .name").nth(2).innerText()) === "PORTRAIT", "登録名が戻らない");
    ok((await page.getByText("登録するカスタム登録を選択してください").count()) === 0, "終わったのに登録先を選ばせる");
    await page.locator(".slots li > button").nth(2).click();
    await page.getByRole("button", { name: "C3の設定を新しいレシピとして保存" }).click();
    await page.getByText("「PORTRAIT」を新しいレシピとして保存しました").waitFor();
    // 登録名だけの変更は、レシピの名前ではなく、今の登録名から始める
    await page.getByRole("button", { name: "C3の登録名だけを変更" }).click();
    const renaming = page.getByLabel("C3の新しい登録名");
    ok((await renaming.inputValue()) === "PORTRAIT", "今の登録名から始まらない");
    ok((await page.getByRole("button", { name: "C3に登録" }).count()) === 0, "登録名の変更中に、上書きのボタンが出る");
    await page.screenshot({ path: `${SHOTS}/camera-rename.png` });
    await page.keyboard.press("Escape");
    await page.locator(".rename:focus").press("Enter");
    await renaming.fill("PORTRAIT B");
    await page.getByRole("button", { name: "登録名を変更", exact: true }).click();
    await page.getByText("C3の登録名を変更しました").waitFor({ timeout: 20_000 });
    ok((await page.locator(".slots .name").nth(2).innerText()) === "PORTRAIT B", "登録名だけを変えられない");
    await page.getByRole("button", { name: "C3を変更前の登録名に戻す" }).click();
    await page.getByText("C3を変更前の登録名に戻しました").waitFor({ timeout: 20_000 });
    // ダイナミックレンジがAUTOなら、その場で変えて登録に進める
    await page.keyboard.press("2");
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.locator(".row:has(#label-dr) select").selectOption("auto");
    await cameraTab(page).click();
    await page.locator(".slots li > button").nth(2).click();
    ok(await page.getByRole("button", { name: "C3に登録" }).isDisabled(), "AUTOのまま登録できる");
    await page.screenshot({ path: `${SHOTS}/camera-dr.png` });
    await page.getByRole("button", { name: "ダイナミックレンジを200%に変更" }).click();
    ok(await page.getByRole("button", { name: "C3に登録" }).isEnabled(), "値を変えても登録できない");
    // カメラの画面を開いたままでも、レシピを選べば設定が、新規作成なら名前の欄が出る
    await page.keyboard.press("1");
    await page.locator(".recipes .recipe").nth(3).click();
    await page.locator(".panel input.name").waitFor();
    await cameraTab(page).click();
    await page.locator(".slots li > button").nth(6).click();
    // 上書きすると元に戻せない登録は、選んだ時点で理由が分かり、押せない
    ok(await page.getByRole("button", { name: "C7に登録" }).isDisabled(), "元に戻せない登録に書ける");
    await page.getByText("ダイナミックレンジがAUTOのため").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-locked.png` });
    await page.locator(".backups h3 button").click();
    await page.screenshot({ path: `${SHOTS}/camera-backups.png` });
    ok((await page.locator(".backups li").count()) >= 2, "バックアップが並ばない");
    // 前の知らせが上に残っていても、下のバックアップから戻したときの知らせが見える所に出る
    await page.locator(".slots li > button").nth(2).click();
    await page.locator(".backups .which").first().click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(".backups li").first().getByRole("button", { name: "ファイルに書き出す" }).click(),
    ]);
    const saved = JSON.parse(await readFile(await file.path(), "utf8"));
    saved.slots[2].name = "ÉTÉ";
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "ファイルから読み込む" }).click(),
    ]);
    await chooser.setFiles({
      name: "b.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(saved)),
    });
    // バックアップを選ぶ所でほかのファイルを選んだら、バックアップを選ぶように案内する
    const [wrong] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "ファイルから読み込む" }).click(),
    ]);
    await wrong.setFiles({ name: "memo.json", mimeType: "application/json", buffer: Buffer.from("{}") });
    await page.getByText("このアプリで書き出したバックアップを選択してください").waitFor();
    const loaded = page.locator(".backups li", { hasText: "ファイルから読み込んだバックアップ" });
    await loaded.getByRole("combobox", { name: "設定を戻すカスタム登録" }).selectOption("3");
    await loaded.getByRole("button", { name: "C3をこの設定に戻す" }).click();
    const notRestored = page.getByText("C3をバックアップの設定に戻せません");
    await notRestored.waitFor();
    await pause(page, 700);
    ok(
      await notRestored.evaluate((item) => {
        const [text, panel] = [item, item.closest(".dock")].map((node) => node.getBoundingClientRect());
        return text.top >= panel.top && text.bottom <= Math.min(panel.bottom, innerHeight);
      }),
      "戻せない知らせが見えない",
    );
    // バックアップから戻した知らせは、見出しから見える。ボタンは、その復元を取り消すものだと分かる
    const saves = page.locator(".backups li", { hasText: "登録する前" }).last();
    await saves.locator(".which").click();
    await saves.getByRole("combobox", { name: "設定を戻すカスタム登録" }).selectOption("2");
    // 戻す前に、今の設定とバックアップの設定を、写真で比べられる
    await page.locator(".side", { hasText: "今のC2" }).waitFor();
    await page.locator(".side", { hasText: "バックアップのC2" }).waitFor();
    await pause(page, 700);
    await page.screenshot({ path: `${SHOTS}/camera-backup-pair.png` });
    await saves.getByRole("button", { name: "C2をこの設定に戻す" }).click();
    // 一覧の下のほうで押しても、書き込み中の案内が見える
    await page.locator(".panel .status:focus", { hasText: "C2の設定を戻しています" }).waitFor();
    ok(
      await page.locator(".panel .status h3").evaluate((item) => {
        const { left, top, height } = item.getBoundingClientRect();
        return item.contains(document.elementFromPoint(left + 20, top + height / 2));
      }),
      "書き込み中の案内が見えない",
    );
    await page.screenshot({ path: `${SHOTS}/camera-restoring.png` });
    const restored = page.locator(".message h3", { hasText: "C2をバックアップの設定に戻しました" });
    await restored.waitFor({ timeout: 20_000 });
    await pause(page, 700);
    ok(
      await restored.evaluate((item) => {
        const { left, top, height } = item.getBoundingClientRect();
        return item.contains(document.elementFromPoint(left + 40, top + height / 2));
      }),
      "戻した知らせの見出しが隠れる",
    );
    await page.screenshot({ path: `${SHOTS}/camera-restored.png` });
    // 画面を閉じている間に終わっても、結果が分かる
    await page.getByRole("button", { name: "C2を戻す操作を取り消す" }).click();
    await page.locator(".panel header .icon").click();
    await page.locator(".banner", { hasText: "C2の設定を戻しています" }).waitFor();
    await page.locator(".banner", { hasText: "C2を戻す操作を取り消しました" }).waitFor({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/status-done.png` });
    await page.locator(".banner").getByRole("button", { name: "詳細を表示" }).click();
    await page.locator(".message h3", { hasText: "C2を戻す操作を取り消しました" }).waitFor();
    // 結果は、下の一覧をどこまで送っても見える
    const done = page.locator(".message h3", { hasText: "C2を戻す操作を取り消しました" });
    await page.locator(".backups h3 button").click();
    await page.locator(".panel .body").evaluate((body) => (body.scrollTop = body.scrollHeight));
    ok(
      await done.evaluate((item) => {
        const { left, top, height } = item.getBoundingClientRect();
        return item.contains(document.elementFromPoint(left + 40, top + height / 2));
      }),
      "一覧を送ると、結果が見えなくなる",
    );
    await page.locator(".message .dismiss").click();
    await done.waitFor({ state: "detached" });
    // C2の設定を見ている間でも、元の写真と比べられ、もう一度押せば戻る
    await page.locator(".slots li > button").nth(1).click();
    await page.getByRole("button", { name: "元の写真と比較" }).click();
    await page.locator(".side", { hasText: "元の写真" }).waitFor();
    await page.getByRole("button", { name: "元の写真と比較" }).click();
    await page.locator(".side", { hasText: "今のC2" }).waitFor();
    await page.getByRole("button", { name: "接続を解除" }).click();
    await page.locator(".backups .which").first().click();
    await page.getByText("この設定に戻すには、「練習用カメラで試す」を押して").waitFor();
    return page;
  },

  async カメラの異常(browser) {
    const page = await open(browser);
    await cameraTab(page).click();
    await page.evaluate(() =>
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: {
          requestDevice: async () => {
            throw new DOMException("no", "NotFoundError");
          },
          addEventListener() {},
        },
      }),
    );
    const connect = page.locator(".panel .body > .primary, .panel .message .primary");
    await connect.click();
    await page.getByText("カメラが選択されていません").waitFor();
    for (const [options, text] of [
      [{ model: "X-H2" }, "X-H2には対応していません"],
      [{ mode: 5 }, "カメラの接続モードが違います"],
    ]) {
      await plug(page, options);
      await connect.click();
      await page.getByText(text).waitFor({ timeout: 15_000 });
      await page.locator('.message[role="alert"]', { hasText: text }).waitFor();
      ok(
        (await page.getByRole("button", { name: "変更前の設定に戻す" }).count()) === 0,
        "書けない相手に復元の操作が出る",
      );
      if (options.model) await page.locator(".about").getByRole("button", { name: "接続を解除" }).click();
    }
    await page.evaluate(() => (globalThis.lastDevice = undefined));
    await plug(page);
    await connect.click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByText("登録テストに成功しました").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "接続を解除" }).click();
    const before = await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots));
    await plug(page, { unplugAfterWrites: 5 });
    await connect.click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "C2に登録" }).click();
    await page.getByText("C2への登録が中断されました").waitFor({ timeout: 20_000 });
    await page.getByText("接続したあと、変更前の設定に戻してください").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-interrupted.png` });
    // 接続し直せなくても、書きかけの登録があるのに「変わっていない」とは言わない
    const broken = await page.evaluate(() => globalThis.lastDevice.slots);
    await page.evaluate(() => {
      const requestDevice = async () => {
        throw new DOMException("no", "NotFoundError");
      };
      Object.defineProperty(navigator, "usb", {
        configurable: true,
        value: { requestDevice, addEventListener() {} },
      });
    });
    await connect.first().click();
    await page.getByText("カメラが選択されていません").waitFor();
    await page.getByText("C2への登録が中断されました").waitFor();
    await page.getByText("この操作では、カスタム登録に何も書き込まれていません。").waitFor();
    ok(!(await page.locator(".panel").innerText()).includes("変わっていません"), "中断したのに、変わっていないと出る");
    await page.screenshot({ path: `${SHOTS}/camera-cancelled-pending.png` });
    await plug(page, { slots: broken });
    // 開き直しても、カメラの画面を開かなくても、中断したままだと分かる
    const slots = await page.evaluate(() => globalThis.lastDevice.slots);
    await reload(page, "1");
    await page.getByText("C2への登録が中断されました").waitFor();
    await page.screenshot({ path: `${SHOTS}/status-pending.png` });
    await page.getByRole("button", { name: "詳細を表示" }).click();
    await plug(page, { model: "X-H2", slots });
    await connect.click();
    await page.getByText("X-H2には対応していません").waitFor();
    ok(
      (await page.getByRole("button", { name: "変更前の設定に戻す" }).count()) === 0,
      "対象外の機種に復元の操作が出る",
    );
    await page.locator(".about").getByRole("button", { name: "接続を解除" }).click();
    ok((await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots))) !== before, "模擬の中断になっていない");
    // 別のX-T5をつないだら、戻すと失われる値を、押す前に伝える
    const others = slots.map((slot) => ({ ...slot, values: { ...slot.values, dr: 0xff_ff, sharpness: 20 } }));
    await plug(page, { slots: others });
    await connect.click();
    await page.getByText("別のカメラの可能性があります").waitFor({ timeout: 15_000 });
    await page.getByText("このアプリでは今の値に戻せなくなります: ダイナミックレンジ").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-other.png` });
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { slots });
    await connect.click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/camera-pending.png` });
    await page.getByRole("button", { name: "C2を変更前の設定に戻す" }).click();
    await page.getByText("C2を変更前の設定に戻しました").waitFor({ timeout: 20_000 });
    ok((await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots))) === before, "書く前に戻っていない");
    // アプリが書かない設定だけが変わったら、何が変わり、何に直せばよいかを伝える
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { spill: { slot: 5, prop: "imageQuality", word: 2 } });
    await connect.click();
    await page.locator(".slots li > button").nth(4).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "C5に登録" }).click();
    await page.getByText("C5の画質モードが変わりました").waitFor({ timeout: 20_000 });
    await page.getByText("カメラで変更前の値（画質モード FINE+RAW）に設定してください。").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-quality.png` });
    await page.getByText("書き込んだ内容も取り消す場合は、「C5を変更前の設定に戻す」を").waitFor();
    // 画面を閉じている間の失敗も、どの画面にいても分かる
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { delay: 5 });
    await connect.click();
    await page.locator(".slots li > button").nth(4).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "C5に登録" }).click();
    await page.locator(".panel header .icon").click();
    await page.keyboard.press("1");
    await page.evaluate(() => globalThis.lastDevice.unplug());
    await page.locator(".banner", { hasText: "カメラとの接続が切れました" }).waitFor({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/status-failed.png` });
    await page.getByRole("button", { name: "詳細を表示" }).click();
    await page
      .getByText("この操作では、C5への書き込みは始まっていません。ほかのカスタム登録にも、何も書き込まれていません。")
      .waitFor();
    await plug(page);
    await connect.click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    // 登録していない枠まで変わったら、1 つの知らせの中で、変わった枠を戻せる
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { spill: { slot: 3, prop: "color", word: 20 } });
    await connect.click();
    await page.locator(".slots li > button").nth(3).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "C4に登録" }).click();
    await page.getByText("C4への書き込みで、C3のカラーも変わりました").waitFor({ timeout: 20_000 });
    await page.getByText("C4の設定は、書き込んだ内容と一致しています").waitFor();
    ok((await page.locator(".dock .message").count()) === 1, "同じ出来事の知らせが 2 つ出る");
    await page.screenshot({ path: `${SHOTS}/camera-spill.png` });
    ok(
      (await page.locator(".dock .message .primary").innerText()) === "C3を変更前の設定に戻す",
      "変わってしまった登録先ではなく、正しく書けた登録先を戻すように勧める",
    );
    await page.getByRole("button", { name: "C3を今の設定のままにする" }).click();
    // 変わったあとの値を書き直すテストは成功してしまうので、つなぎ直すまで始められない
    await page.locator(".put", { hasText: "今は登録できません" }).waitFor();
    ok(
      (await page.getByRole("button", { name: /^(登録テストを実行|C4に登録)$/ }).count()) === 0,
      "ほかの登録先を変えるカメラに書ける",
    );
    await page.screenshot({ path: `${SHOTS}/camera-strayed.png` });
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { spill: { slot: 3, prop: "color", word: -20 & 0xff_ff } });
    await connect.click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByText("C2の登録テストに失敗しました").waitFor({ timeout: 20_000 });
    await page.getByText("C2への書き込みで、C3のカラーが変わりました。").waitFor();
    ok(
      (await page.getByRole("button", { name: "C2を変更前の設定に戻す" }).count()) === 0,
      "変わっていないC2を戻させる",
    );
    await page.screenshot({ path: `${SHOTS}/camera-strayed-test.png` });
    await page.getByRole("button", { name: "C3を今の設定のままにする" }).click();
    // テストで断られたのは、レシピではなくカメラの今の設定。レシピを選び直させない
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { refuse: "sim" });
    await connect.click();
    await page.locator(".slots li > button").nth(0).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByText("それでも受け付けられない場合は、別のカスタム登録でテスト").waitFor({ timeout: 20_000 });
    ok((await page.getByText("もう一度登録してください").count()) === 0, "テストなのに、レシピを変えるように案内する");
    await page.screenshot({ path: `${SHOTS}/camera-refused-test.png` });
    // 元に戻すまでは、接続し直しても、同じ登録先でテストを始められない
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { ignore: "sim" });
    await connect.click();
    await page.locator(".put", { hasText: "C1の前回の変更が正しく終わっていません" }).waitFor();
    ok((await page.getByRole("button", { name: "登録テストを実行" }).count()) === 0, "中断したままテストできる");
    await page.getByRole("button", { name: "C1を今の設定のままにする" }).click();
    // 戻す操作で違いが残ったら、もう一度戻すか、カメラで直すかを案内する
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    await page.getByText("登録テストに成功しました").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "C1に登録" }).click();
    await page.getByText("C1に正しく書き込まれなかった設定があります").waitFor({ timeout: 20_000 });
    await page.evaluate(() => (globalThis.lastDevice.slots[0].values.sim = 1));
    await page.getByRole("button", { name: "C1を変更前の設定に戻す" }).click();
    await page.getByText("C1の設定の一部が戻りませんでした").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "変更前の設定をレシピとして保存" }).waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-not-restored.png` });
    await page.getByRole("button", { name: "C1を今の設定のままにする" }).click();
    // フィルムシミュレーションがないファームウェアには、書く前に登録を止める
    await page.getByRole("button", { name: "接続を解除" }).click();
    await plug(page, { firmware: "3.01" });
    await connect.click();
    await page.locator(".slots li > button").nth(5).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "登録テストを実行" }).click();
    const tested = page.getByText("登録テストに成功しました");
    await tested.waitFor({ timeout: 20_000 });
    await pause(page, 500);
    ok(
      await tested.evaluate((item) => {
        const [text, panel] = [item, item.closest(".body")].map((node) => node.getBoundingClientRect());
        return text.top >= panel.top && text.bottom <= Math.min(panel.bottom, innerHeight);
      }),
      "登録テストの成功が見えない",
    );
    await page.screenshot({ path: `${SHOTS}/camera-tested.png` });
    await page.locator("nav li button", { hasText: "深い緑" }).click();
    await page.getByText("REALA ACEの登録には、カメラのファームウェア4.00以降が必要です").waitFor();
    ok(await page.getByRole("button", { name: "C6に登録" }).isDisabled(), "ないフィルムシミュレーションを登録できる");
    await page.screenshot({ path: `${SHOTS}/camera-old.png` });
    return page;
  },

  async 使えない環境(browser) {
    const lonely = await open(browser, { init: () => delete Navigator.prototype.usb });
    await cameraTab(lonely).click();
    await lonely.getByText("このブラウザではカメラに接続できません").waitFor();
    await lonely.context().close();
    const page = await open(browser, {
      broken: true,
      init: () => {
        const original = OffscreenCanvas.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = () => null;
        OffscreenCanvas.prototype.getContext = original;
      },
    });
    // 写真をブラウザに保存できなくても、ページを閉じるまでは使える
    for (const init of [
      () => (StorageManager.prototype.getDirectory = () => Promise.reject(new DOMException("no", "SecurityError"))),
      () =>
        (IDBObjectStore.prototype.put = () => {
          throw new DOMException("no", "QuotaExceededError");
        }),
    ]) {
      const full = await open(browser, { init });
      await full.locator(".tools .open").click();
      const [chooser] = await Promise.all([
        full.waitForEvent("filechooser"),
        full.locator("#photo-picker .plain").click(),
      ]);
      await chooser.setFiles("public/icon-512.png");
      await full.getByText("をブラウザに保存できませんでした").waitFor();
      await full.locator(".tools .open", { hasText: "icon-512" }).waitFor();
      await blur(full);
      for (const key of ["ArrowDown", "ArrowUp"]) {
        for (let i = 0; i < 4; i++) {
          await full.keyboard.press(key);
          await stageReady(full);
        }
      }
      ok((await full.locator(".tools .open").innerText()).includes("icon-512"), "読み込んだ写真へ戻れない");
      ok((await full.getByText("この写真のファイルが見つかりません").count()) === 0, "保存できなかった写真が開けない");
      await full.context().close();
    }
    await page.getByText("写真を表示できません").waitFor();
    await page.screenshot({ path: `${SHOTS}/no-webgl.png` });
    page.errors = [];
    return page;
  },

  async 英語(browser) {
    const page = await open(browser, { lang: "en-US", visited: false, view: "1" });
    ok((await page.title()).includes("create and manage"), "英語で始まらない");
    await pause(page, 1500);
    await page.screenshot({ path: `${SHOTS}/en-recipes.png` });
    await show(page, "2");
    await page.screenshot({ path: `${SHOTS}/en-edit.png` });
    await show(page, "3");
    await pause(page, 1500);
    await page.screenshot({ path: `${SHOTS}/en-photos.png` });
    await cameraTab(page).click();
    await page.screenshot({ path: `${SHOTS}/en-camera.png` });
    const left = await page.evaluate(() =>
      document.body.innerText.replaceAll("日本語", "").match(/[ぁ-んァ-ヶ一-龠]+/g),
    );
    ok(!left, `英語の画面に日本語が残る: ${left}`);
    await page.getByRole("combobox", { name: "Language" }).selectOption("ja");
    await reload(page);
    ok((await page.title()).includes("作成と管理"), "選んだ言語を覚えていない");
    ok((await page.evaluate(() => document.documentElement.lang)) === "ja", "lang が変わらない");
    // 付属のタグは、保存したレシピでも今の言語になる。絞り込みも続く
    await page.locator("nav li button", { hasText: "夜の深い青" }).click();
    await page.getByRole("button", { name: "レシピの操作" }).click();
    await page.getByRole("button", { name: "複製" }).click();
    await page.getByText("として複製しました").waitFor();
    // 出ている知らせも、選んだ言語になる
    await page.getByRole("combobox", { name: "言語" }).selectOption("en");
    const shown = await page.locator(".notice").innerText();
    ok(/[a-z]/i.test(shown) && !shown.includes("複製"), `知らせの言語が変わらない: ${shown}`);
    await page.getByRole("combobox", { name: "Language" }).selectOption("ja");
    await show(page, "1");
    const tags = page.locator(".recipes .tools select");
    await tags.selectOption("夜");
    const cards = await page.locator(".recipes .recipe").count();
    ok(cards > 1, "保存したレシピのタグで絞り込めない");
    await page.getByRole("combobox", { name: "言語" }).selectOption("en");
    ok((await tags.inputValue()) === "night", `タグの絞り込みが続かない: ${await tags.inputValue()}`);
    ok((await page.locator(".recipes .recipe").count()) === cards, "言語を変えると件数が変わる");
    ok(!(await tags.innerText()).match(/[ぁ-んァ-ヶ一-龠]/), "日本語のタグが残る");
    return page;
  },

  async 読み上げの検査(browser) {
    for (const lang of ["ja-JP", "en-US"]) {
      const page = await open(browser, { lang });
      await inspect(page, `${lang} 編集`);
      await compareAll(page, "sim");
      await pause(page, 900);
      await inspect(page, `${lang} 値の比較`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("c");
      await pause(page, 500);
      await inspect(page, `${lang} 比較`);
      await page.locator(".tools .open").click();
      await inspect(page, `${lang} 写真を選ぶ`);
      await page.keyboard.press("Escape");
      await show(page, "1");
      await inspect(page, `${lang} レシピ`);
      await show(page, "3");
      await inspect(page, `${lang} 写真`);
      await cameraTab(page).click();
      await inspect(page, `${lang} カメラ`);
      await page.locator(".rehearse").click();
      await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
      await page.locator(".slots li > button").nth(0).click();
      await inspect(page, `${lang} カメラの登録`);
      await page.keyboard.press("?");
      const licenses = await page.request.get(await page.locator("dialog a").evaluate((link) => link.href));
      ok((await licenses.text()).includes("SIL OPEN FONT LICENSE"), "ライセンスの文が開けない");
      await inspect(page, `${lang} キーボード操作`);
      if (lang === "en-US") return page;
      await page.context().close();
    }
  },

  async 動きを減らす(browser) {
    // 100% に拡大する間に出た倍率を数える。動かない設定では、途中の倍率が出ない
    for (const reducedMotion of ["reduce", "no-preference"]) {
      const page = await open(browser, { reducedMotion });
      await page.evaluate(() => {
        const percent = document.querySelector(".zoom .percent");
        globalThis.seen = [];
        new MutationObserver(() => globalThis.seen.push(percent.textContent.trim())).observe(percent, {
          characterData: true,
          childList: true,
          subtree: true,
        });
      });
      await page.keyboard.press("9");
      await page.locator(".zoom .percent", { hasText: "100%" }).waitFor();
      const steps = new Set(await page.evaluate(() => globalThis.seen)).size;
      ok(reducedMotion === "reduce" ? steps === 1 : steps > 1, `${reducedMotion}: 拡大の途中が ${steps} 段ある`);
      if (reducedMotion === "no-preference") return page;
      await page.context().close();
    }
  },

  async 狭い画面(browser) {
    // 1280pxの画面を200%に拡大したときと、低いウインドウ
    for (const size of [
      { width: 640, height: 400 },
      { width: 900, height: 700 },
    ]) {
      const page = await open(browser);
      await page.setViewportSize(size);
      const inSight = (selector) =>
        page.waitForFunction((target) => {
          const box = document.querySelector(target)?.getBoundingClientRect();
          return box && box.top >= 0 && box.top < innerHeight - 20;
        }, selector);
      await page
        .locator("canvas.photo, .stage canvas")
        .first()
        .hover({ position: { x: 200, y: 100 } });
      await page.mouse.wheel(0, 400);
      await page.waitForFunction(() => scrollY > 0);
      // 開いた比較と、閉じたあとの設定の行が見える
      const compare = page.locator('[data-key="color"]');
      await compare.click();
      await inSight(".tools .end");
      await page.locator(".tools .end").click();
      await inSight('[data-key="color"]');
      await page.evaluate(() => scrollTo(0, 0));
      await cameraTab(page).click();
      await inSight(".panel h2");
      ok(await page.locator(".panel h2:focus").count(), "カメラの画面へフォーカスが移らない");
      await page.screenshot({ path: `${SHOTS}/narrow-camera-${size.width}.png` });
      await page.locator(".panel header .icon").click();
      await inSight("main > header .camera");
      ok(page.errors.length === 0, `画面のエラー: ${page.errors.join(" / ")}`);
      await page.context().close();
    }
    const page = await open(browser, { view: "2" });
    await page.emulateMedia({ forcedColors: "active" });
    const color = (selector) =>
      page
        .locator(selector)
        .first()
        .evaluate((item) => getComputedStyle(item).color);
    ok(
      (await color('footer [aria-disabled="true"]')) !== (await color("main > header .camera")),
      "押せないと分からない",
    );
    await page.screenshot({ path: `${SHOTS}/forced-colors.png` });
    return page;
  },

  async 幅と高さ(browser) {
    for (const lang of ["ja-JP", "en-US"]) {
      const page = await open(browser, { lang });
      for (const [width, height] of [
        [720, 450],
        [960, 640],
        [1024, 700],
        [1280, 720],
        [1920, 1080],
      ]) {
        await page.setViewportSize({ width, height });
        for (const view of ["1", "2", "3"]) {
          await show(page, view);
          for (const mode of view === "2" ? ["設定", "色温度", "モノクロ", "カメラ"] : ["一覧"]) {
            if (mode === "色温度") {
              await page.locator("nav li button", { hasText: /夜の深い青|Deep Night Blue/ }).click();
              await page.locator(".number input").waitFor();
            }
            if (mode === "モノクロ") await page.locator("nav li button").nth(12).click();
            if (mode === "カメラ") await cameraTab(page).click();
            await pause(page, 400);
            // 操作が、入れ物からはみ出したり重なったりしない
            const over = await page.evaluate(() => {
              const found = [];
              for (const row of document.querySelectorAll(
                "main > header, .tools, .row, .panel header, .panel footer",
              )) {
                const edge = row.getBoundingClientRect();
                const items = [
                  ...row.querySelectorAll(
                    "button, select, output, h1, h2, .label, .area, input[type=range], .segments",
                  ),
                ]
                  .filter((item) => item.offsetWidth > 1 && !item.closest("[popover], .visually-hidden"))
                  .filter((item) => !item.parentElement.closest(".segments") && !item.closest(".area > *"))
                  .map((item) => [item, item.getBoundingClientRect()]);
                for (const [i, [item, box]] of items.entries()) {
                  if (box.right > edge.right + 1 || box.left < edge.left - 1)
                    found.push(`外: ${item.textContent.trim() || item.ariaLabel}`);
                  for (const [other, next] of items.slice(i + 1)) {
                    const isInside = item.contains(other) || other.contains(item);
                    const isHit =
                      box.right > next.left + 1 &&
                      next.right > box.left + 1 &&
                      box.bottom > next.top + 1 &&
                      next.bottom > box.top + 1;
                    if (!isInside && isHit)
                      found.push(`重なり: ${item.textContent.trim()} と ${other.textContent.trim()}`);
                  }
                }
              }
              return found;
            });
            const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            ok(wide <= 0, `${lang} ${width}px ${view} ${mode}: 横に${wide}pxはみ出す`);
            ok(over.length === 0, `${lang} ${width}px ${view} ${mode}: ${over.join(" / ")}`);
            await page.screenshot({ path: `${SHOTS}/size-${lang}-${width}-${view}-${mode}.png` });
            if (mode === "カメラ") await cameraTab(page).click();
          }
        }
      }
      if (lang === "en-US") return page;
      await page.context().close();
    }
  },

  async フォーカス(browser) {
    const page = await open(browser);
    const at = (selector, what) =>
      page
        .waitForFunction((want) => document.activeElement?.matches(want), selector, { timeout: 20_000 })
        .catch(async () =>
          ok(false, `${what}: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 200))}`),
        );
    // 選んでいるレシピの上では、スペースで元の写真が出る
    await page.locator('.edit nav [aria-current="true"]').focus();
    await page.keyboard.press("ArrowRight");
    await page.locator('.edit nav [aria-current="true"]').focus();
    await page.keyboard.down("Space");
    await page.locator(".side", { hasText: "元の写真" }).waitFor();
    await page.keyboard.up("Space");
    // 保存や取り消しで押したボタンが使えなくなっても、キーボードの位置は残る
    await range(page, "color").focus();
    await page.keyboard.press("ArrowRight");
    await page.locator("footer .plain").focus();
    await page.keyboard.press("Enter");
    await page.getByText("保存しました").first().waitFor();
    await at("footer .plain", "保存したあと");
    await range(page, "color").focus();
    await page.keyboard.press("ArrowRight");
    const undo = page.locator("footer .icon").first();
    await undo.focus();
    for (let i = 0; i < 5 && !(await undo.isDisabled()); i++) await page.keyboard.press("Enter");
    ok(await undo.isDisabled(), "取り消しきったあとも、取り消せる表示のまま");
    await at("footer .icon", "取り消したあと");
    for (const last of ["Enter", "Escape"]) {
      for (const key of ["sim", "grain"]) {
        await page.locator(`[data-key="${key}"]`).focus();
        await page.keyboard.press("Enter");
        await at(".tiles [aria-current=true]", `${key} を開いたあと`);
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press(last);
        await at(`[data-key="${key}"]`, `${key} を ${last} で閉じたあと`);
      }
    }
    // ⌘S は欄に残り、取り消したあとは、もとのボタンに戻って結果を伝える
    await page.locator(".panel input.name").fill("新しい名前");
    await page.keyboard.press("Control+s");
    await page.getByText("「新しい名前」を保存しました").waitFor();
    await at("input.name", "名前の欄で保存したあと");
    await page.locator(".more").focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "削除", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.locator(".notice .act kbd").waitFor();
    await page.locator(".notice .act").focus();
    await page.keyboard.press("Enter");
    await page.getByText("取り消しました", { exact: true }).waitFor();
    ok((await name(page)) === "新しい名前", "削除が取り消されていない");
    ok(await page.evaluate(() => document.activeElement !== document.body), "取り消したあと、フォーカスがなくなる");
    await page.keyboard.press("1");
    await page.getByRole("searchbox").fill("ない言葉");
    await page.getByRole("button", { name: "条件をすべて解除" }).focus();
    await page.keyboard.press("Enter");
    await at(".recipes li button", "条件を解除したあと");
    await page.mouse.click(700, 400);
    await page.locator("section.edit").waitFor();
    await at("section.edit [aria-current=true]", "一覧からレシピを開いたあと");
    // カメラの画面を、キーボードだけで進む
    await cameraTab(page).focus();
    await page.keyboard.press("Enter");
    await page.locator(".rehearse").focus();
    await page.keyboard.press("Enter");
    await at(".slots button", "接続したあと");
    await page.keyboard.press("Enter");
    await page.locator(".put .primary").focus();
    await page.keyboard.press("Enter");
    await page.getByText("登録テストに成功しました").waitFor({ timeout: 20_000 });
    await at(".put .primary", "テストのあと");
    await page.keyboard.press("Enter");
    await page.getByText(/C1に「.+」を登録しました/).waitFor({ timeout: 20_000 });
    await at(".message", "登録したあと");
    return page;
  },

  async 低い画面の知らせ(browser) {
    for (const [width, height, lang] of [
      [1024, 544, "ja-JP"],
      [1280, 680, "ja-JP"],
      [960, 700, "en-US"],
    ]) {
      const page = await open(browser, { width, height, lang });
      const button = (ja, en) => page.getByRole("button", { name: lang === "ja-JP" ? ja : en });
      await cameraTab(page).click();
      await plug(page, { refuse: "clarity" });
      await page.locator(".panel .body > .primary").click();
      await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
      await page.locator(".put .primary").click();
      const restore = button("C2を変更前の設定に戻す", "Restore C2’s previous settings");
      await restore.waitFor({ timeout: 20_000 });
      await pause(page, 300);
      await page.screenshot({ path: `${SHOTS}/low-${width}x${height}.png` });
      const box = await restore.boundingBox();
      ok(box.y > 56 && box.y + box.height <= height, `${width}×${height}: 戻すボタンが見えない ${JSON.stringify(box)}`);
      const inner = await page.locator(".panel .dock").evaluate((dock) => dock.scrollHeight - dock.clientHeight);
      ok(inner <= 1, "知らせが別の枠でスクロールする");
      if (width !== 960) {
        await page.context().close();
        continue;
      }
      return page;
    }
  },

  async 二つのタブ(browser) {
    const page = await open(browser);
    const other = await page.context().newPage();
    const nudge = async (tab, key) => {
      await range(tab, key).focus();
      await tab.keyboard.press("ArrowRight");
    };
    const comeBack = (tab) => tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("button", { name: "レシピの操作" }).click();
    await page.getByRole("button", { name: "複製" }).click();
    await page.getByText("として複製しました").waitFor();
    await other.goto(URL_);
    await show(other, "2");
    // 同じレシピの変更は、どちらのタブにも反映される
    await nudge(page, "shadow");
    await other.getByText("別のタブでの変更を反映しました").waitFor();
    await other.screenshot({ path: `${SHOTS}/tabs-followed.png` });
    await nudge(other, "highlight");
    await page.waitForFunction(() => document.querySelector(".row:has(#label-highlight) input").value === "0.5");
    ok((await value(page, "shadow")) === "+0.5", "別のタブで変えたら、このタブの変更が消えた");
    await other.keyboard.press("Control+s");
    await other.getByText("を保存しました").waitFor();
    // 保存も反映され、変更ありのまま残らない
    await page.locator('footer .plain[aria-disabled="true"]').waitFor();
    ok((await value(page, "shadow")) === "+0.5" && (await value(page, "highlight")) === "+0.5", "保存した値と違う");
    // 片方で保存したあとの続きも、同じレシピに保存される
    await nudge(page, "color");
    await other.waitForFunction(() => document.querySelector(".row:has(#label-color) input").value === "1");
    await page.keyboard.press("Control+s");
    await page.getByText("を保存しました").waitFor();
    await other.locator('footer .plain[aria-disabled="true"]').waitFor();
    ok((await value(other, "color")) === "+1", "別のタブで保存したら、値が戻った");
    const saved = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const request = indexedDB.open("test-strip");
          request.onsuccess = () => {
            const all = request.result.transaction("recipes").objectStore("recipes").getAll();
            all.onsuccess = () => resolve(all.result.map(({ settings }) => [settings.highlight, settings.shadow]));
          };
        }),
    );
    ok(JSON.stringify(saved.toSorted()) === "[[0.5,0.5]]", `片方の変更が消えた: ${JSON.stringify(saved)}`);
    // 保存していない編集は、もう片方で別のレシピを操作しても残り、両方を閉じて開き直しても残る
    await show(page, "2");
    await show(other, "2");
    const strip = (tab, text) => tab.locator("section.edit nav button", { hasText: text });
    await strip(page, "深い緑").click();
    await nudge(page, "color");
    await strip(other, "やわらかい肌色").click();
    await nudge(other, "color");
    await strip(other, "鮮やかな色").click();
    await strip(other, "深い緑（変更あり）").waitFor();
    // 同じレシピを両方のタブで変えて、保存せずに閉じる
    await strip(page, "青白い色").click();
    await strip(other, "青白い色").click();
    await nudge(page, "highlight");
    await nudge(other, "shadow");
    const both = [await value(other, "highlight"), await value(other, "shadow")];
    const third = await page.context().newPage();
    await page.goto(`${URL_}samples/CREDITS.md`);
    await other.goto(`${URL_}samples/CREDITS.md`);
    await third.goto(URL_);
    await show(third, "2");
    await strip(third, "深い緑（変更あり）").waitFor();
    await strip(third, "やわらかい肌色（変更あり）").waitFor();
    await strip(third, "青白い色").click();
    const kept = [await value(third, "highlight"), await value(third, "shadow")];
    ok(JSON.stringify(kept) === JSON.stringify(both), `同じレシピの変更が消えた: ${both} → ${kept}`);
    // 確定していない名前も、閉じるときに残す
    await third.locator(".panel input.name").fill("書きかけの名前");
    await reload(third);
    ok((await name(third)) === "書きかけの名前", "入力の途中だった名前が消えた");
    await third.getByTitle("標準", { exact: true }).click();
    await third.getByRole("button", { name: "タグを追加" }).click();
    await third.keyboard.type("書きかけのタグ");
    await reload(third);
    await third.locator(".tag", { hasText: "書きかけのタグ" }).waitFor({ timeout: 5000 });
    await third.close();
    await page.goto(URL_);
    await other.goto(URL_);
    // 片方で外した写真は、もう片方の一覧からも消える
    const mine = (tab) => tab.getByRole("button", { name: /一覧から外す: ぼくの写真/ });
    const png = await page.screenshot();
    await show(page, "3");
    const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".photos .primary").click()]);
    await chooser.setFiles({ name: "ぼくの写真.png", mimeType: "image/png", buffer: png });
    await show(page, "3");
    await mine(page).first().waitFor();
    // 保存まで終わってから、もう片方で読みなおす
    await page.locator(".adding").waitFor({ state: "detached", timeout: 20_000 });
    await comeBack(other);
    await show(other, "3");
    await mine(other).first().waitFor();
    await mine(other).first().click();
    await other.locator(".notice .act").waitFor({ state: "detached", timeout: 20_000 });
    await comeBack(page);
    await mine(page).first().waitFor({ state: "detached", timeout: 5000 });
    return page;
  },
};

const wanted = process.argv.slice(2);
const queue = Object.entries(steps).filter(
  ([title]) => wanted.length === 0 || wanted.some((word) => title.includes(word)),
);
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
let failed = 0;
await Promise.all(
  Array.from({ length: LANES }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [title, run] = next;
      const start = performance.now();
      const before = new Set(browser.contexts());
      try {
        const page = await run(browser);
        ok(page.errors.length === 0, `画面のエラー: ${page.errors.join(" / ")}`);
        console.log(
          `${page.skipped ? "－ RAF= がないので飛ばした:" : "✓"} ${title} (${((performance.now() - start) / 1000).toFixed(1)}秒)`,
        );
        await page.context().close();
      } catch (error) {
        failed++;
        console.log(`✗ ${title}: ${error.message.slice(0, 1200)}`);
        for (const context of browser.contexts()) {
          for (const open of before.has(context) ? [] : context.pages()) {
            if (open.errors?.length) console.log(`  ${open.errors.join("\n  ")}`);
          }
        }
        if (LANES === 1) for (const context of browser.contexts()) if (!before.has(context)) await context.close();
      }
    }
  }),
);
await browser.close();
process.exitCode = failed > 0 ? 1 : 0;
