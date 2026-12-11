const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { stubFolderPicker } = require("./opfs-folder.cjs");

// ダッシュボードの「保存の設定」と、スタログの画面から開く許可用の小さなウィンドウ（save-permission.html）。
// Chrome の選択画面と許可の確認は操作できないため、
// 仮想フォルダー（OPFS）と、許可の状態を切り替える代役で確かめる。
const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const server = http.createServer((request, response) => {
  const filename = path.join(root, new URL(request.url, "http://localhost").pathname.replace(/^\/+/, "") || "dashboard.html");
  if (!filename.startsWith(root) || !fs.existsSync(filename)) return response.writeHead(404).end("not found");
  response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream" });
  fs.createReadStream(filename).pipe(response);
});

// sessionStorage の "permission" が "prompt" の間は未許可にする。確認の回数と答えも記録する。
function stubPermission() {
  FileSystemHandle.prototype.queryPermission = async () => sessionStorage.getItem("permission") || "granted";
  FileSystemHandle.prototype.requestPermission = async function () {
    sessionStorage.setItem("asked", String(Number(sessionStorage.getItem("asked") || 0) + 1));
    const answer = sessionStorage.getItem("answer") || "granted";
    if (answer === "granted") sessionStorage.setItem("permission", "granted");
    return answer;
  };
}

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}/dashboard.html`;
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(stubFolderPicker);
    await page.addInitScript(stubPermission);
    await page.goto(base);

    const settings = page.locator("#save-settings-dialog");
    const folder = settings.locator("[data-save-folder]");
    const permission = settings.locator("[data-save-permission]");
    const pick = settings.locator("[data-save-pick]");
    const allow = settings.locator("[data-save-allow]");
    const next = settings.locator("[data-save-next]");
    const open = async () => {
      await page.click("#open-settings-menu");
      await page.click("#open-save-settings-dialog");
      await settings.waitFor();
    };

    await open();
    assert.equal(await folder.innerText(), "未指定");
    assert.equal(await permission.innerText(), "未許可");
    assert(await allow.isDisabled(), "許可はフォルダーを指定してから");
    assert.match(await next.innerText(), /まず「フォルダーを選ぶ」/);

    // フォルダーを選ぶと、そのまま許可済みになる（1回の操作）。
    await pick.click();
    await page.waitForFunction(() => document.querySelector("[data-save-folder]").textContent === "指定先");
    assert.equal(await permission.innerText(), "許可済み");
    assert(await allow.isDisabled());
    assert.equal(await pick.innerText(), "選び直す");
    if (process.env.SAVE_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.SAVE_SETTINGS_SCREENSHOT.replace(/\.png$/, "-granted.png") });

    // 次に開いたときに許可が切れていれば、ボタン1つで出し直せる。
    await page.evaluate(() => sessionStorage.setItem("permission", "prompt"));
    await page.goto(base);
    await open();
    assert.equal(await folder.innerText(), "指定先", "指定したフォルダーは覚えている");
    assert.equal(await permission.innerText(), "未許可");
    assert.match(await next.innerText(), /アクセスのたびに許可する/);
    if (process.env.SAVE_SETTINGS_SCREENSHOT) await page.screenshot({ path: process.env.SAVE_SETTINGS_SCREENSHOT });
    await page.evaluate(() => sessionStorage.setItem("answer", "denied"));
    await allow.click();
    await page.waitForFunction(() => /許可されませんでした/.test(document.querySelector("[data-save-next]").textContent));
    assert.equal(await permission.innerText(), "未許可");
    await page.evaluate(() => sessionStorage.removeItem("answer"));
    await allow.click();
    await page.waitForFunction(() => document.querySelector("[data-save-permission]").textContent === "許可済み");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("asked")), "2");

    // ここで指定したフォルダーは、書き出しの画面にも出る。
    await page.click('[data-close-dialog="save-settings-dialog"]');
    assert(!await settings.isVisible());
    await page.click("#open-settings-menu");
    await page.click("#open-data-dialog");
    await page.waitForFunction(() => document.querySelector("#backup-destination [data-folder-label]").textContent === "保存先を指定：指定先");

    // フォルダーを選べないブラウザーでは、操作できないことを示す。
    const unsupported = await browser.newPage();
    unsupported.on("pageerror", (error) => errors.push(error.message));
    await unsupported.addInitScript(() => { delete window.showDirectoryPicker; });
    await unsupported.goto(base);
    await unsupported.click("#open-settings-menu");
    await unsupported.click("#open-save-settings-dialog");
    await unsupported.locator("#save-settings-dialog").waitFor();
    assert(await unsupported.locator("[data-save-pick]").isDisabled());
    assert.match(await unsupported.locator("[data-save-next]").innerText(), /対応していません/);

    // 以前の版の background.js が開く ?settings=save でも、「保存の設定」が開く。
    const legacy = await context.newPage();
    legacy.on("pageerror", (error) => errors.push(error.message));
    await legacy.goto(`${base}?settings=save`);
    await legacy.locator("#save-settings-dialog").waitFor();
    assert.equal(await legacy.locator("[data-save-folder]").innerText(), "指定先");
    await legacy.close();

    // スタログの画面から開く許可用のウィンドウ。指定したフォルダーは、ダッシュボードと共通。
    const popupUrl = base.replace("dashboard.html", "save-permission.html");
    const popup = await context.newPage();
    popup.on("pageerror", (error) => errors.push(error.message));
    await popup.addInitScript(stubFolderPicker);
    await popup.addInitScript(stubPermission);
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.querySelector("[data-folder]").textContent === "指定先");
    assert.equal(await popup.locator("[data-permission]").innerText(), "許可済み");
    assert.match(await popup.locator("[data-next]").innerText(), /保存が終わると、このウィンドウは自動で閉じます/);
    assert(await popup.locator("[data-allow]").isDisabled());
    // 許可が切れていれば、ボタン1つで出し直せる。ウィンドウに戻ると表示も合わせる。
    await popup.evaluate(() => { sessionStorage.setItem("permission", "prompt"); window.dispatchEvent(new Event("focus")); });
    await popup.waitForFunction(() => document.querySelector("[data-permission]").textContent === "未許可");
    assert.match(await popup.locator("[data-next]").innerText(), /アクセスのたびに許可する/);
    await popup.locator("[data-allow]").click();
    await popup.waitForFunction(() => document.querySelector("[data-permission]").textContent === "許可済み");
    // 何も指定していないときは、フォルダーを選ぶところから。選ぶと、そのまま許可済みになる。
    const fresh = await browser.newPage();
    fresh.on("pageerror", (error) => errors.push(error.message));
    await fresh.addInitScript(stubFolderPicker);
    await fresh.addInitScript(stubPermission);
    await fresh.goto(popupUrl);
    await fresh.waitForFunction(() => document.querySelector("[data-next]").textContent !== "");
    assert.equal(await fresh.locator("[data-folder]").innerText(), "未指定");
    assert(await fresh.locator("[data-allow]").isDisabled());
    assert.match(await fresh.locator("[data-next]").innerText(), /フォルダーを選んでください/);
    await fresh.locator("[data-pick]").click();
    await fresh.waitForFunction(() => document.querySelector("[data-folder]").textContent === "指定先");
    assert.equal(await fresh.locator("[data-permission]").innerText(), "許可済み");
    assert.equal(await fresh.locator("[data-pick]").innerText(), "選び直す");

    assert.deepEqual(errors, []);
    console.log("save settings browser smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; server.close(); });
