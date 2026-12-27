// 開発サーバーを開いた Chromium で、画面を実際に操作して確かめる
// 使い方: node tests/walk.mjs [項目名 ...]   RAF=ファイルのパス を付けると RAF も読む
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { chromium } from "playwright";

const URL_ = process.env.URL ?? "http://127.0.0.1:5199/";
const SHOTS = process.env.SHOTS ?? "shots";
const LANES = Number(process.env.LANES ?? 3);
const axe = await readFile(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
await mkdir(SHOTS, { recursive: true });

function ok(condition, message) {
  if (!condition) throw new Error(message);
}
const pause = (page, ms) => page.waitForTimeout(ms);
const value = (page, name) => page.locator(".rows .open", { hasText: name }).locator(".value").innerText();
const name = (page) => page.locator(".panel input.name").inputValue();

async function open(browser, options = {}) {
  const { lang = "ja-JP", visited = true, width = 1440, height = 900, init, hash = "", ...rest } = options;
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
  if (!options.broken) {
    await page.locator('.stage canvas[aria-busy="false"]').waitFor({ timeout: 30_000 });
  }
  return page;
}

/** 選んだ端末の代わりに模擬カメラを返す。実機をつないだときと同じ道を通る */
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
const cameraTab = (page) => page.locator(".top .camera");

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

const steps = {
  async はじめて開く(browser) {
    const page = await open(browser, { visited: false });
    await pause(page, 1500);
    ok((await page.locator(".labels button").count()) === 14, "帯が14ない");
    await page.screenshot({ path: `${SHOTS}/first.png` });
    const box = await page.locator(".stage canvas").boundingBox();
    await page.mouse.move(box.x + box.width * 0.55, box.y + 300);
    await pause(page, 700);
    const hovered = await page.locator(".labels .hover").getAttribute("aria-label");
    await page.mouse.click(box.x + box.width * 0.55, box.y + 300);
    ok((await value(page, "フィルムシミュレーション")) === hovered, "指した帯と違うものが選ばれた");
    await pause(page, 900);
    ok((await page.locator(".labels").count()) === 0, "選んでも帯が閉じない");
    await page.keyboard.press("Control+z");
    ok((await value(page, "フィルムシミュレーション")).startsWith("PROVIA"), "取り消せない");
    await page.keyboard.press("Control+Shift+z");
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await page.locator(".welcome").count()) === 0, "2回目も案内が出る");
    ok((await value(page, "フィルムシミュレーション")) === hovered, "編集中の内容が消えた");
    return page;
  },

  async 編集と保存(browser) {
    const page = await open(browser);
    const row = page.locator(".rows .row", { hasText: "ハイライト" });
    await row.hover();
    await row.locator(".step").nth(1).click();
    await row.locator(".step").nth(1).click();
    ok((await value(page, "ハイライト")) === "+1", "増減のボタンが効かない");
    await row.locator(".open").focus();
    await page.keyboard.press("ArrowLeft");
    ok((await value(page, "ハイライト")) === "+0.5", "矢印キーが効かない");
    await page.keyboard.press("ArrowDown");
    ok(await page.evaluate(() => document.activeElement.textContent.includes("シャドウ")), "上下で行が移らない");
    await page.keyboard.press("Enter");
    await pause(page, 600);
    await page.screenshot({ path: `${SHOTS}/shadow.png` });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    ok((await value(page, "シャドウ")) === "+1", `キーボードで帯を選べない: ${await value(page, "シャドウ")}`);
    await page.locator("input.name").fill("雨の路地");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "タグを足す" }).click();
    await page.keyboard.type("雨、夜");
    await page.keyboard.press("Enter");
    ok((await page.locator(".panel .tags").innerText()).includes("夜"), "タグが付かない");
    await page.keyboard.press("Control+s");
    await page.getByText("「雨の路地」を保存しました").waitFor();
    ok((await page.locator(".shelf .name").first().innerText()) === "雨の路地", "棚に並ばない");
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await name(page)) === "雨の路地", "開きなおすと名前が消える");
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
    await page.locator(".shelf .name", { hasText: "雨の路地 2" }).waitFor();
    // メニューの中の矢印は、写真を切りかえない
    const photoBefore = await page.locator(".caption strong").innerText();
    await menu.click();
    await page.keyboard.press("ArrowDown");
    ok((await page.locator(".caption strong").innerText()) === photoBefore, "メニューの矢印で写真が変わった");
    await page.getByRole("button", { name: "削除" }).click();
    await page.getByText("「雨の路地 2」を削除しました").waitFor();
    ok((await name(page)) === "雨の路地 2", "削除すると名前が消える");
    await page.getByRole("button", { name: "元に戻す" }).click();
    await page.locator(".shelf .name", { hasText: "雨の路地 2" }).waitFor();
    return page;
  },

  async 変更の表示(browser) {
    const page = await open(browser);
    const drawn = () => page.locator(".panel svg[role=img] path").first().getAttribute("d");
    const changesFrom = async (before, what) => {
      await page
        .waitForFunction(
          (old) => document.querySelector(".panel svg[role=img] path")?.getAttribute("d") !== old,
          before,
          { timeout: 5000 },
        )
        .catch(() => ok(false, what));
    };
    await page.keyboard.press("2");
    await pause(page, 400);
    let before = await drawn();
    await page.locator(".library .recipe").nth(4).click();
    await changesFrom(before, "レシピ一覧でヒストグラムが変わらない");
    await page.keyboard.press("3");
    before = await drawn();
    await page.keyboard.press("ArrowDown");
    await changesFrom(before, "写真一覧でヒストグラムが変わらない");
    await page.keyboard.press("1");
    const row = page.locator('.rows [data-key="shadow"]');
    await row.focus();
    await page.keyboard.press("ArrowRight");
    ok((await page.locator(".tags .changed").innerText()) === "変更あり", "変更したことが示されない");
    await page.keyboard.press("Enter");
    await page.locator(".labels [role=radio]").first().waitFor();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.dataset.key === "shadow", null, { timeout: 3000 });
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("c");
    await page.locator(".sides .right", { hasText: "（変更あり）" }).waitFor();
    await page.screenshot({ path: `${SHOTS}/edited.png` });
    const divider = page.getByRole("slider");
    await divider.focus();
    await page.keyboard.press("ArrowLeft");
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press("ArrowRight");
    ok((await divider.getAttribute("aria-valuenow")) === "48", "レシピを変えると境目の読みあげがずれる");
    await page.keyboard.press("c");
    await page.getByRole("button", { name: "レシピを帯で比べる" }).click();
    ok((await page.locator(".labels button").count()) === 10, "レシピの帯が出ない");
    return page;
  },

  async モノクロームカラー(browser) {
    const page = await open(browser);
    await page.locator(".shelf li button", { hasText: "黒い森" }).click();
    await page.locator('.rows [data-key="tint"]').click();
    await page.locator(".grid b").waitFor();
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/tint.png` });
    const box = await page.locator(".stage canvas").boundingBox();
    await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
    ok((await value(page, "モノクロームカラー")) === "WC +4  MG 0", await value(page, "モノクロームカラー"));
    return page;
  },

  async 帯の種類(browser) {
    const page = await open(browser);
    const rows = await page
      .locator(".rows .open")
      .evaluateAll((items) => items.map((item) => item.querySelector(".label").textContent));
    for (const row of rows) {
      await page.locator(".rows .open", { hasText: row }).first().click();
      await pause(page, 500);
      const labels = page.locator(".labels button");
      ok((await labels.count()) >= 2, `${row}の帯が出ない`);
      ok((await page.locator('.labels [aria-checked="true"]').count()) === 1, `${row}の今の値が示されない`);
      const over = await labels.evaluateAll((items) =>
        items
          .filter((item) => item.scrollWidth > item.clientWidth + 1 || item.scrollHeight > item.clientHeight + 1)
          .map((item) => item.textContent.trim()),
      );
      ok(over.length === 0, `${row}の文字がはみ出す: ${over}`);
      await page.screenshot({ path: `${SHOTS}/strip-${rows.indexOf(row)}.png` });
      await page.keyboard.press("Escape");
      await pause(page, 60);
    }
    return page;
  },

  async レシピ一覧(browser) {
    const page = await open(browser);
    await page.keyboard.press("/");
    await page.keyboard.type("モノクロ");
    const cards = page.locator(".library .recipe");
    ok((await cards.count()) >= 3, "検索で見つからない");
    await page.locator("input[type=search]").fill("ありえないことば");
    await page.getByText("当てはまるレシピがありません").waitFor();
    await page.screenshot({ path: `${SHOTS}/library-empty.png` });
    await page.getByRole("button", { name: "条件をすべて外す" }).click();
    ok((await cards.count()) === 15, "条件が外れない");
    await page.locator(".library .star").nth(3).click();
    await page.getByRole("button", { name: "お気に入り", exact: true }).first().click();
    ok((await cards.count()) === 1, "お気に入りで絞れない");
    await page.getByRole("button", { name: "自分のレシピ" }).click();
    await page.getByText("自分のレシピはまだありません").waitFor();
    await page.getByRole("button", { name: "すべて", exact: true }).click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "15件を書き出す" }).click(),
    ]);
    const path = await file.path();
    const data = JSON.parse(await readFile(path, "utf8"));
    ok(data.recipes.length === 15, "書き出しの件数が違う");
    const load = async (buffer, fileName = "recipes.json") => {
      const [chooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        page.getByRole("button", { name: "JSONを読みこむ" }).click(),
      ]);
      await chooser.setFiles({ name: fileName, mimeType: "application/json", buffer });
    };
    await load(await readFile(path));
    await page.getByText("15件のレシピを読みこみました").waitFor();
    ok((await cards.count()) === 30, "読みこんだ分が並ばない");
    await load(Buffer.from("{"));
    await page.getByText("JSONとして読みとれないファイルです").waitFor();
    data.recipes[2].settings.color = 40;
    await load(Buffer.from(JSON.stringify(data)));
    await page.getByText("X-\u2060T5にない値なので").waitFor();
    ok((await cards.count()) === 30, "不正なファイルの一部が入った");
    await cards.nth(5).click();
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/library.png` });
    return page;
  },

  async リンク(browser) {
    const page = await open(browser);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    const [recipe, sim] = [await name(page), await value(page, "フィルムシミュレーション")];
    await page.getByRole("button", { name: "レシピの操作" }).click();
    await page.getByRole("button", { name: "リンクをコピー" }).click();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    ok(link.includes("#r="), "リンクがない");
    const other = await open(browser, { hash: link.slice(link.indexOf("#")) });
    ok((await name(other)) === recipe && (await value(other, "フィルムシミュレーション")) === sim, "リンクで開けない");
    ok(!other.url().includes("#"), "リンクが残る");
    await other.context().close();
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
      const [chooser] = await Promise.all([page.waitForEvent("filechooser"), page.locator(".rail .add").click()]);
      await chooser.setFiles(files);
    };
    await load({ name: "縦の写真.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png) });
    await page.locator(".caption", { hasText: "縦の写真" }).waitFor();
    await page.locator(".about", { hasText: "JPEGからの推定" }).waitFor();
    await page.keyboard.press("t");
    await pause(page, 900);
    await page.screenshot({ path: `${SHOTS}/portrait.png` });
    await page.keyboard.press("Escape");
    await page.keyboard.press("c");
    await pause(page, 600);
    ok((await page.locator(".sides").innerText()).includes("読みこんだ画像"), "元の画像と比べられない");
    await page.screenshot({ path: `${SHOTS}/portrait-compare.png` });
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await page.locator(".caption").innerText()).includes("縦の写真"), "開きなおすと写真が消える");
    await load({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
    await page.locator(".notice.problem", { hasText: "読みこめるのは" }).waitFor();
    await load({ name: "切れた.jpg", mimeType: "image/jpeg", buffer: Buffer.from(png.slice(0, 300)) });
    await page.locator(".notice.problem", { hasText: "壊れているか" }).waitFor();
    await page.locator(".rail li").first().hover();
    await page.locator(".rail .remove").first().click();
    ok((await page.locator(".rail .photo").count()) === 20, "一覧から外せない");
    await page.getByRole("button", { name: "元に戻す" }).click();
    ok((await page.locator(".rail .photo").count()) === 21, "外したあと戻せない");
    // 知らせに触れている間は待ち、戻せば写真のファイルも残っている。外したあとに読みこんだ写真も消えない
    await page.locator(".rail li").first().hover();
    await page.locator(".rail .remove").first().click();
    await page.locator(".notice").hover();
    await pause(page, 10_500);
    await page.getByRole("button", { name: "元に戻す" }).click();
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await page.locator(".caption").innerText()).includes("縦の写真"), "戻した写真のファイルが消えた");
    await page.locator(".rail li").first().hover();
    await page.locator(".rail .remove").first().click();
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await page.locator(".rail .photo").count()) === 20, "外した写真が、開きなおすと戻る");

    // 標準（PROVIA）のままなら、読みこんだ画像と同じ色になる
    const colors = ["#282828", "#808080", "#d8d8d8", "#f4f4f4", "#e0b090", "#a8d0f0", "#507038", "#f8e8c8"];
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
    await page.locator(".caption", { hasText: "色" }).waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".shelf li button", { hasText: "標準" }).first().click();
    await pause(page, 1500);
    await page.screenshot({ path: `${SHOTS}/patches.png` });
    const drawn = await page.evaluate(
      async ({ shot, count }) => {
        const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${shot}`)).blob());
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        context.drawImage(image, 0, 0);
        const { data } = context.getImageData(0, 0, image.width, image.height);
        // 写真のまわりは #767676 なので、そうでない所の端が写真の端になる
        let [left, right, top, bottom] = [image.width, 0, image.height, 0];
        for (let y = 0; y < image.height; y++)
          for (let x = 0; x < image.width; x++) {
            const at = (y * image.width + x) * 4;
            if (Math.abs(data[at] - 0x76) + Math.abs(data[at + 2] - 0x76) > 6) {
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
    if (process.env.RAF) {
      await load(process.env.RAF);
      await page.locator(".about", { hasText: "ブラウザでの近似" }).waitFor({ timeout: 40_000 });
      await pause(page, 1500);
      await page.keyboard.press("c");
      await pause(page, 800);
      ok((await page.locator(".sides").innerText()).includes("カメラのJPEG"), "カメラのJPEGと比べられない");
      await page.screenshot({ path: `${SHOTS}/raf.png` });
    }
    return page;
  },

  async 比較と拡大(browser) {
    const page = await open(browser);
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("c");
    const divider = page.getByRole("slider");
    // 境目が中央で止まるのを待つ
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
    ok(Number(await divider.getAttribute("aria-valuenow")) > 60, "境目が動かない");
    await divider.focus();
    await page.keyboard.press("End");
    ok((await divider.getAttribute("aria-valuenow")) === "100", "キーで境目が動かない");
    await page.keyboard.press("Home");
    await page.screenshot({ path: `${SHOTS}/compare.png` });
    await page.keyboard.press("c");
    await page.evaluate(() => document.activeElement.blur());
    const percent = async () => Number.parseInt(await page.locator(".zoom output").innerText(), 10);
    const fit = await percent();
    await page.keyboard.press("9");
    await page.locator(".zoom output", { hasText: "100%" }).waitFor();
    await page.keyboard.press("0");
    await page.locator(".zoom output", { hasText: `${fit}%` }).waitFor();
    const canvas = await page.locator(".stage canvas").boundingBox();
    await page.mouse.click(canvas.x + 400, canvas.y + 300);
    await page.waitForFunction(
      (old) => Number.parseInt(document.querySelector(".zoom output").textContent, 10) > old * 1.8,
      fit,
      { timeout: 10_000 },
    );
    await page.mouse.move(canvas.x + 400, canvas.y + 300);
    await page.mouse.down();
    await page.mouse.move(canvas.x + 200, canvas.y + 200, { steps: 4 });
    await page.mouse.up();
    ok((await percent()) > fit, "動かしただけで縮んだ");
    await page.keyboard.press("0");
    await page.keyboard.down("Space");
    await pause(page, 200);
    await page.keyboard.up("Space");
    await page.keyboard.press("f");
    await pause(page, 500);
    ok(!(await page.locator(".panel").isVisible()), "写真だけにならない");
    await page.screenshot({ path: `${SHOTS}/only.png` });
    await page.keyboard.press("Escape");
    ok(await page.locator(".panel").isVisible(), "写真だけから戻れない");
    return page;
  },

  async 写真一覧(browser) {
    const page = await open(browser);
    await page.keyboard.press("3");
    await page.keyboard.press("t");
    await pause(page, 2500);
    const second = page.locator(".contact button").nth(1);
    const box = await second.boundingBox();
    await page.mouse.click(box.x + box.width * (1.5 / 14), box.y + 60);
    ok((await value(page, "フィルムシミュレーション")).startsWith("Velvia"), "写真の帯で選べない");
    await second.dblclick();
    await page.locator(".stage").waitFor();
    ok((await page.locator(".caption").innerText()).includes("色を塗った家並み"), "選んだ写真が開かない");
    return page;
  },

  async 模擬カメラ(browser) {
    const page = await open(browser);
    await cameraTab(page).click();
    await page.screenshot({ path: `${SHOTS}/camera-idle.png` });
    await page.getByRole("button", { name: "模擬カメラで試す" }).click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    await page.locator(".slots li > button").nth(2).click();
    ok((await page.locator(".sides").innerText()).includes("今のC3"), "今の登録と比べられない");
    await page.getByRole("button", { name: "確かめる" }).click();
    await page.getByText("確かめました").waitFor({ timeout: 20_000 });
    await page.keyboard.press("ArrowRight");
    await page.locator("#name-hint").waitFor();
    const input = page.locator(".put input");
    await input.fill("雨");
    ok(await page.getByRole("button", { name: "C3に入れる" }).isDisabled(), "日本語の登録名を止めない");
    await input.fill("WEST SUN");
    await page.getByRole("button", { name: "C3に入れる" }).click();
    await page.locator(".status").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-writing.png` });
    await page.getByText("C3に入りました").waitFor({ timeout: 20_000 });
    await page.screenshot({ path: `${SHOTS}/camera-written.png` });
    ok((await page.locator(".slots .name").nth(2).innerText()) === "WEST SUN", "登録名が変わらない");
    await page.getByRole("button", { name: "C3を書く前に戻す" }).click();
    await page.getByText("C3を元に戻しました").waitFor({ timeout: 20_000 });
    ok((await page.locator(".slots .name").nth(2).innerText()) === "PORTRAIT", "登録名が戻らない");
    await page.getByRole("button", { name: "レシピとして保存" }).click();
    await page.getByText("「PORTRAIT」をレシピに保存しました").waitFor();
    await page.locator(".slots li > button").nth(6).click();
    await page.getByRole("button", { name: "C7に入れる" }).click();
    await page.getByText("ダイナミックレンジはAUTOです").waitFor({ timeout: 20_000 });
    await page.locator(".backups h3 button").click();
    await page.screenshot({ path: `${SHOTS}/camera-backups.png` });
    ok((await page.locator(".backups li").count()) >= 2, "バックアップが並ばない");
    // 前の知らせが上に残っていても、下のバックアップから戻したときの知らせが見える所に出る
    await page.locator(".slots li > button").nth(2).click();
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(".backups li").first().getByRole("button", { name: "ファイルに保存" }).click(),
    ]);
    const saved = JSON.parse(await readFile(await file.path(), "utf8"));
    saved.slots[2].name = "ÉTÉ";
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("button", { name: "ファイルから読みこむ" }).click(),
    ]);
    await chooser.setFiles({
      name: "b.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(saved)),
    });
    await page
      .locator(".backups li", { hasText: "ファイルから読みこみ" })
      .getByRole("button", { name: "C3をこの内容に戻す" })
      .click();
    const notRestored = page.getByText("C3は元に戻していません");
    await notRestored.waitFor();
    await pause(page, 700);
    ok(
      await notRestored.evaluate((item) => {
        const [text, panel] = [item, item.closest(".body")].map((node) => node.getBoundingClientRect());
        return text.top >= panel.top && text.bottom <= Math.min(panel.bottom, innerHeight);
      }),
      "戻せない知らせが見えない",
    );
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
    const connect = page.locator(".panel .body > .solid");
    await connect.click();
    await page.getByText("カメラは選ばれませんでした").waitFor();
    for (const [options, text] of [
      [{ model: "X-H2" }, "X-H2には書きこみません"],
      [{ mode: 5 }, "カメラの接続モードが違います"],
    ]) {
      await plug(page, options);
      await connect.click();
      await page.getByText(text).waitFor({ timeout: 15_000 });
      ok((await page.getByRole("button", { name: "書く前に戻す" }).count()) === 0, "書けない相手に復元の操作が出る");
      if (options.model) await page.getByRole("button", { name: "接続を終える" }).click();
    }
    await page.evaluate(() => (globalThis.lastDevice = undefined));
    await plug(page);
    await connect.click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.getByRole("button", { name: "確かめる" }).click();
    await page.getByText("確かめました").waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "接続を終える" }).click();
    const before = await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots));
    await plug(page, { unplugAfterWrites: 5 });
    await connect.click();
    await page.locator(".slots li > button").nth(1).click({ timeout: 15_000 });
    await page.keyboard.press("ArrowRight");
    await page.getByRole("button", { name: "C2に入れる" }).click();
    await page.getByText("C2への書きこみが途中で止まりました").waitFor({ timeout: 20_000 });
    await page.getByText("X-\u2060T5をつなぐと元に戻せます").waitFor();
    await page.screenshot({ path: `${SHOTS}/camera-interrupted.png` });
    await plug(page, { model: "X-H2" });
    await connect.click();
    await page.getByText("X-H2には書きこみません").waitFor();
    ok((await page.getByRole("button", { name: "書く前に戻す" }).count()) === 0, "対象外の機種に復元の操作が出る");
    await page.getByRole("button", { name: "接続を終える" }).click();
    ok((await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots))) !== before, "模擬の中断になっていない");
    await plug(page);
    await connect.click();
    await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
    await page.screenshot({ path: `${SHOTS}/camera-pending.png` });
    await page.getByRole("button", { name: "C2を書く前に戻す" }).click();
    await page.getByText("C2を元に戻しました").waitFor({ timeout: 20_000 });
    ok((await page.evaluate(() => JSON.stringify(globalThis.lastDevice.slots))) === before, "書く前に戻っていない");
    return page;
  },

  async 使えない環境(browser) {
    const lonely = await open(browser, { init: () => delete Navigator.prototype.usb });
    await cameraTab(lonely).click();
    await lonely.getByText("このブラウザからはカメラにつなげません").waitFor();
    await lonely.context().close();
    const page = await open(browser, {
      broken: true,
      init: () => {
        const original = OffscreenCanvas.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = () => null;
        OffscreenCanvas.prototype.getContext = original;
      },
    });
    await page.getByText("WebGL 2が使えないため").waitFor();
    await page.screenshot({ path: `${SHOTS}/no-webgl.png` });
    page.errors = [];
    return page;
  },

  async 英語(browser) {
    const page = await open(browser, { lang: "en-US", visited: false });
    ok((await page.title()).startsWith("Test Strip"), "英語で始まらない");
    await pause(page, 1200);
    await page.screenshot({ path: `${SHOTS}/en-first.png` });
    for (const [key, file] of [
      ["2", "en-library"],
      ["3", "en-photos"],
    ]) {
      await page.keyboard.press("Escape");
      await page.keyboard.press(key);
      await pause(page, 1500);
      await page.screenshot({ path: `${SHOTS}/${file}.png` });
    }
    await page.keyboard.press("1");
    await cameraTab(page).click();
    await page.screenshot({ path: `${SHOTS}/en-camera.png` });
    await page.getByRole("button", { name: "日本語" }).click();
    await page.reload();
    await page.locator('.stage canvas[aria-busy="false"]').waitFor();
    ok((await page.title()).startsWith("試し焼き"), "選んだ言語を覚えていない");
    ok((await page.evaluate(() => document.documentElement.lang)) === "ja", "lang が変わらない");
    return page;
  },

  async 読みあげの検査(browser) {
    for (const lang of ["ja-JP", "en-US"]) {
      const page = await open(browser, { lang });
      await inspect(page, `${lang} 写真`);
      await page.keyboard.press("t");
      await pause(page, 500);
      await inspect(page, `${lang} 帯`);
      await page.keyboard.press("Escape");
      await page.keyboard.press("c");
      await inspect(page, `${lang} 比較`);
      await page.keyboard.press("2");
      await pause(page, 500);
      await inspect(page, `${lang} レシピ一覧`);
      await page.keyboard.press("3");
      await pause(page, 500);
      await inspect(page, `${lang} 写真一覧`);
      await page.keyboard.press("1");
      await cameraTab(page).click();
      await inspect(page, `${lang} カメラ`);
      await page.locator(".rehearse").click();
      await page.locator(".slots li").nth(6).waitFor({ timeout: 15_000 });
      await page.locator(".slots li > button").nth(0).click();
      await inspect(page, `${lang} カメラの登録`);
      await page.keyboard.press("?");
      await inspect(page, `${lang} キーボード操作`);
      if (lang === "en-US") return page;
      await page.context().close();
    }
  },

  async 動きを減らす(browser) {
    const page = await open(browser, { reducedMotion: "reduce" });
    await page.keyboard.press("t");
    await page.locator(".labels [role=radio]").first().waitFor();
    // 並んだ次のコマで、もう広がりきっている
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const widths = await page
      .locator(".labels button")
      .evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().width)));
    ok(new Set(widths).size <= 2, `帯が動いて開く: ${widths}`);
    return page;
  },

  async 操作の列の幅(browser) {
    for (const lang of ["ja-JP", "en-US"]) {
      const page = await open(browser, { lang, width: 960, height: 700 });
      const fits = async (what) => {
        await pause(page, 500);
        const over = await page.evaluate(() => {
          const row = document.querySelector(".second");
          const edge = document.querySelector(".scale").getBoundingClientRect();
          const boxes = [...row.querySelectorAll("button, p, output")]
            .filter((item) => item.offsetWidth > 0)
            .map((item) => [item.textContent.trim(), item.getBoundingClientRect()]);
          const flat = boxes.filter(([, box]) => box.right > edge.right + 1 || box.height > 34);
          const hit = boxes.filter(([, box], i) => i > 0 && box.left < boxes[i - 1][1].right - 1);
          return [...flat, ...hit].map(([text, box]) => `${text} ${Math.round(box.left)}-${Math.round(box.right)}`);
        });
        const width = page.viewportSize().width;
        ok(over.length === 0, `${lang} ${width}px ${what}: ${over.join(" / ")}`);
        await page.screenshot({ path: `${SHOTS}/narrow-${lang}-${width}-${what}.png` });
      };
      for (const width of [960, 1024, 1100, 1280]) {
        await page.setViewportSize({ width, height: 700 });
        await fits("写真");
        await page.keyboard.press("9");
        await fits("拡大");
        await page.keyboard.press("0");
        await page.keyboard.press("c");
        await fits("比較");
        await page.keyboard.press("c");
        for (const key of ["sharpness", "shift", "noise"]) {
          await page.locator(`.rows [data-key="${key}"]`).click();
          await fits(key);
          await page.keyboard.press("Escape");
        }
      }
      if (lang === "en-US") return page;
      await page.context().close();
    }
  },

  async フォーカス(browser) {
    const page = await open(browser);
    const focused = () => page.evaluate(() => document.activeElement?.dataset.key ?? document.activeElement?.tagName);
    const settles = async (key, what) => {
      await page
        .waitForFunction((want) => document.activeElement?.dataset.key === want, key, { timeout: 3000 })
        .catch(async () => ok(false, `${what}: ${await focused()}`));
    };
    for (const view of ["1", "3"]) {
      await page.keyboard.press(view);
      for (const last of ["Enter", "Escape"]) {
        await page.keyboard.press("r");
        await page.locator(".labels [role=radio]").first().waitFor();
        await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "radio");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press(last);
        await settles("recipes", `${view} ${last}`);
      }
    }
    await page.keyboard.press("1");
    // 下の列で選んだ直後も、スペースで元を見られ、矢印でフォーカスが一緒に移る
    const shot = async () => (await page.locator(".stage canvas").screenshot()).toString("base64");
    await page.locator(".shelf li button").nth(12).click();
    await pause(page, 900);
    const developed = await shot();
    await page.keyboard.down("Space");
    await pause(page, 300);
    ok((await shot()) !== developed, "レシピを押した直後に、スペースで元が出ない");
    await page.keyboard.up("Space");
    await page.keyboard.press("ArrowRight");
    ok(
      await page.evaluate(() => document.activeElement === document.querySelector(".shelf [aria-current=true]")),
      "矢印で選びかえると、フォーカスが前のレシピに残る",
    );
    // カメラの画面を、キーボードだけで進む
    const at = (selector, what) =>
      page
        .waitForFunction((want) => document.activeElement?.matches(want), selector, { timeout: 20_000 })
        .catch(async () => ok(false, `${what}: ${await focused()}`));
    await cameraTab(page).focus();
    await page.keyboard.press("Enter");
    await page.locator(".rehearse").focus();
    await page.keyboard.press("Enter");
    await at(".slots button", "つないだあと");
    await page.keyboard.press("Enter");
    await page.locator(".put .solid").focus();
    await page.keyboard.press("Enter");
    await page.getByText("確かめました").waitFor({ timeout: 20_000 });
    await at(".put .solid", "確かめたあと");
    await page.keyboard.press("Enter");
    await page.getByText("C1に入りました").waitFor({ timeout: 20_000 });
    await at(".message", "入れたあと");
    await page.context().close();
    const first = await open(browser, { visited: false });
    await first.locator(".labels [role=radio]").first().waitFor();
    const box = await first.locator(".stage canvas").boundingBox();
    await first.mouse.click(box.x + box.width * 0.55, box.y + 200);
    await pause(first, 600);
    ok(!(await first.evaluate(() => document.activeElement.matches(":focus-visible"))), "マウスで選んでも枠が出る");
    return first;
  },

  async 二つのタブ(browser) {
    const page = await open(browser);
    const other = await page.context().newPage();
    const nudge = async (tab, key) => {
      await tab.locator(`.rows [data-key="${key}"]`).focus();
      await tab.keyboard.press("ArrowRight");
    };
    const comeBack = (tab) => tab.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.getByRole("button", { name: "レシピの操作" }).click();
    await page.getByRole("button", { name: "複製" }).click();
    await page.getByText("として複製しました").waitFor();
    await other.goto(URL_);
    await other.locator('.stage canvas[aria-busy="false"]').waitFor({ timeout: 30_000 });
    await nudge(page, "shadow");
    await nudge(other, "highlight");
    await other.keyboard.press("Control+s");
    await other.getByText("を保存しました").waitFor();
    await comeBack(page);
    await pause(page, 300);
    ok((await value(page, "シャドウ")) === "+0.5", "戻ったときに編集が消えた");
    await page.keyboard.press("Control+s");
    await page.getByText("別のレシピ").waitFor();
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
    ok(JSON.stringify(saved.toSorted()) === "[[0,0.5],[0.5,0]]", `片方の保存が消えた: ${JSON.stringify(saved)}`);
    return page;
  },

  async 小さい窓(browser) {
    for (const [width, height] of [
      [1024, 640],
      [1280, 720],
      [1920, 1080],
    ]) {
      const page = await open(browser, { width, height });
      await page.keyboard.press("t");
      await pause(page, 900);
      await page.screenshot({ path: `${SHOTS}/size-${width}.png` });
      const save = await page.locator(".panel .solid").boundingBox();
      ok(save.y + save.height <= height, `${width}×${height} で保存ボタンが画面の外`);
      if (width === 1920) return page;
      await page.context().close();
    }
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
        console.log(`✓ ${title} (${((performance.now() - start) / 1000).toFixed(1)}秒)`);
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
