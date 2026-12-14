const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 実際の Chromium に拡張機能を読み込み、「保存先を指定」への保存を、スタログの画面と
// ダッシュボードの両方で確かめる。スタログの画面の分は、background.js が拡張機能のフォルダーに書き込む。
// portal.iwasaki.ac.jp はローカルの HTTPS サーバーに向ける。
// 選択画面は操作できないため、ブラウザー内の仮想フォルダー（OPFS）を選んだものとして渡す。
// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダ（dist/studylog-lab）で同じ確認を行う。
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-folder-test-"));
const origin = "https://portal.iwasaki.ac.jp";

try {
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=portal.iwasaki.ac.jp",
    "-keyout", path.join(work, "key.pem"), "-out", path.join(work, "cert.pem")], { stdio: "ignore" });
} catch {
  console.log("folder save extension smoke test: skipped (openssl がないため)");
  fs.rmSync(work, { recursive: true, force: true });
  process.exit(0);
}

// ヘッダーに生のバイト列を入れる（Node はヘッダーの1文字を1バイトとして送る）。
const bytes = (buffer) => Buffer.from(buffer).toString("latin1");
const sjisName = bytes([0x8e, 0x91, 0x97, 0xbf, 0x2e, 0x70, 0x64, 0x66]); // 資料.pdf
const files = {
  encoded: { "Content-Type": "application/pdf", "Content-Disposition": "attachment; filename*=UTF-8''%E8%AC%9B%E7%BE%A9.pdf" },
  utf8: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${bytes(Buffer.from("第1回 まとめ.pdf"))}"` },
  sjis: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${sjisName}"` },
  noname: { "Content-Type": "application/pdf" }
};
const labels = { encoded: "リンク1.pdf", utf8: "リンク2.pdf", sjis: "リンク3.pdf", noname: "名前なしの資料" };
const lesson = `<div id="div-class-contents" directory_id="11">${Object.keys(files).map((key) => `<a href="/lms/file/${key}/" download="${labels[key]}">${labels[key]}</a>`).join("")}</div>`;

const cookies = [];
const server = https.createServer({ key: fs.readFileSync(path.join(work, "key.pem")), cert: fs.readFileSync(path.join(work, "cert.pem")) }, (request, response) => {
  const url = new URL(request.url, origin);
  if (url.pathname === "/setcookie") { response.writeHead(200, { "Set-Cookie": "session=abc; Path=/; Secure; HttpOnly; SameSite=Lax", "Content-Type": "text/html" }); response.end("ok"); return; }
  if (url.pathname === "/lms/class/101/11/") { response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }); response.end(`<!doctype html><meta charset="utf-8"><body>${lesson}</body>`); return; }
  const key = url.pathname.match(/^\/lms\/file\/(\w+)\/$/)?.[1];
  if (key) {
    cookies.push(request.headers.cookie || "");
    if (key === "slow") {
      // 本文の途中で止め、中止を確かめる。
      response.writeHead(200, { "Content-Type": "application/pdf", "Content-Length": "1000000" });
      response.write("x".repeat(1000));
      return;
    }
    if (files[key]) { response.writeHead(200, files[key]); response.end(`body of ${key}`); return; }
  }
  response.writeHead(404); response.end();
});

// 選んだフォルダー（OPFS の "chosen"）の中身。
const listChosen = (page) => page.evaluate(async () => {
  const result = {};
  const walk = async (folder, prefix) => {
    for await (const [name, handle] of folder.entries()) {
      if (handle.kind === "directory") await walk(handle, `${prefix}${name}/`);
      // Agent向けの書き出し（フォルダーを指定すると自動で置かれる）は agent-export-extension-smoke で確かめる。
      else if (name !== "studylog-lab-agent-data.json") result[`${prefix}${name}`] = await (await handle.getFile()).text();
    }
  };
  await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle("chosen", { create: true }), "");
  return result;
});
const stub = "window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('chosen', { create: true });";

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const downloadsDir = path.join(work, "Downloads");
  const profile = path.join(work, "profile");
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.mkdirSync(downloadsDir);
  fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: downloadsDir, prompt_for_download: false, directory_upgrade: true } }));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, "--ignore-certificate-errors",
      `--host-resolver-rules=MAP portal.iwasaki.ac.jp 127.0.0.1:${server.address().port}`]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const portal = await context.newPage();
    const cdp = await context.newCDPSession(portal);
    await cdp.send("Browser.setDownloadBehavior", { behavior: "default" });
    const worlds = new Map();
    cdp.on("Runtime.executionContextCreated", ({ context: world }) => { if (world.origin.startsWith("chrome-extension://")) worlds.set(world.id, world); });
    cdp.on("Runtime.executionContextsCleared", () => worlds.clear());
    await cdp.send("Runtime.enable");
    await portal.goto(`${origin}/setcookie`);
    await portal.goto(`${origin}/lms/class/101/11/`);

    const button = portal.getByRole("button", { name: "この回の配布物を一括保存", exact: true });
    await button.waitFor();
    const inContentScript = async (expression) => (await cdp.send("Runtime.evaluate", { contextId: [...worlds.keys()].at(-1), expression, returnByValue: true, awaitPromise: true })).result.value;
    const dialog = portal.locator("#studylog-bulk-download");
    const ready = (page) => page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    const done = (page) => page.waitForFunction(() => /件を.*保存しました/.test(document.querySelector("#studylog-bulk-download [data-status]")?.textContent || ""));
    const noErrors = async (view) => assert.equal(await view.locator("[data-errors] li").count(), 0, await view.locator("[data-errors]").textContent());

    // フォルダーが未指定なら、「保存先を指定」を選んだ時点で許可用の小さなウィンドウが開く。
    const reader = await context.newPage();
    await reader.goto(worker.url().replace(/\/background\.js$/, "/dashboard.html"));
    await portal.bringToFront();
    await button.click();
    await ready(portal);
    await dialog.locator('[data-step="4"]').click();
    const opened = context.waitForEvent("page");
    await dialog.locator('[value="folder"]').check();
    const permission = await opened;
    await permission.waitForURL(/save-permission\.html$/);
    const closed = permission.waitForEvent("close");
    // 許可用のウィンドウは、スタログのウィンドウの真ん中に開く（420×320）。
    // 画面なしの Chromium はウィンドウの大きさと横の位置を画面に合わせて変えるため、縦の位置だけ確かめる。
    const [main, popup] = await worker.evaluate(async () => {
      const windows = await chrome.windows.getAll();
      return [windows.find((item) => item.type === "normal"), windows.find((item) => item.type === "popup")];
    });
    assert.equal(popup.top, Math.round(main.top + (main.height - 320) / 2), `the permission window is centered: ${JSON.stringify({ main, popup })}`);
    assert.equal(await permission.locator("[data-folder]").innerText(), "未指定");
    assert.equal(await permission.evaluate(() => typeof window.showDirectoryPicker), "function", "the folder picker is available in the permission window");
    // 差し替える前に、本物の選択画面がこの呼び方（操作の直後・オプション）を受け付けることを確かめる。
    // 画面なしの Chromium は選択画面をすぐ閉じるか開いたままにするので、AbortError か結果なしになる。
    await permission.evaluate(() => { window.__real = window.showDirectoryPicker; window.showDirectoryPicker = (options) => { window.__called = true; return window.__real.call(window, options).catch((error) => { window.__outcome = `${error.name}: ${error.message}`; throw error; }); }; });
    await permission.locator("[data-pick]").click();
    await permission.waitForTimeout(1500);
    assert.equal(await permission.evaluate(() => window.__called), true);
    assert.match(await permission.evaluate(() => window.__outcome || "pending"), /^(?:pending|AbortError)/, "the real picker accepts the call");
    // 別のウィンドウを重ねて開き直しても、開くのは1つだけ。
    await permission.reload();
    await permission.evaluate(stub);
    await permission.locator("[data-pick]").click();
    await permission.waitForFunction(() => document.querySelector("[data-folder]").textContent === "chosen");
    assert.equal(await permission.locator("[data-permission]").innerText(), "許可済み");

    // 許可されると、スタログの画面に指定したフォルダーが出る。保存は1回押すだけ。書き込むのは background.js。
    await portal.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-folder-label]").textContent === "保存先を指定：chosen");
    assert(await dialog.locator("[data-save]").isEnabled());
    await dialog.locator("[data-save]").click();
    await done(portal);
    await noErrors(dialog);
    // ウィンドウは許可を保つため保存の画面を閉じるまで残り、閉じると一緒に閉じる。
    assert.equal(context.pages().filter((page) => /save-permission\.html/.test(page.url())).length, 1, "the permission window stays while the dialog is open");
    await portal.keyboard.press("Escape");
    await closed;
    const fromPortal = await listChosen(reader);
    assert.deepEqual(Object.keys(fromPortal).sort(), ["名前なしの資料.pdf", "第1回 まとめ.pdf", "講義.pdf", "資料.pdf"].sort(), "names from UTF-8, Shift_JIS and missing headers");
    assert.equal(fromPortal["資料.pdf"], "body of sjis");
    assert(cookies.length >= 4 && cookies.every((value) => value.includes("session=abc")), "the background sends the signed-in cookie");
    assert.equal(await inContentScript("indexedDB.databases().then((list) => list.filter((db) => db.name === 'studylog-save-folder').length)"), 0, "the portal keeps no folder handle");

    // 指定と許可が済んでいれば、ウィンドウは開かない。
    await button.click();
    await ready(portal);
    await dialog.locator('[data-step="4"]').click();
    const pagesBefore = context.pages().length;
    await dialog.locator('[value="folder"]').check();
    await portal.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-folder-label]").textContent === "保存先を指定：chosen");
    await dialog.locator("[data-save]").click();
    await done(portal);
    assert.equal(context.pages().length, pagesBefore, "no permission window when it is already granted");
    const savedTwice = Object.keys(await listChosen(reader)).sort();

    // 同じ配布物を今までの方式（chrome.downloads）で保存して、名前を比べる。
    await portal.keyboard.press("Escape");
    await button.click();
    await ready(portal);
    await dialog.locator('[data-step="4"]').click();
    await dialog.locator("[data-save]").click();
    await done(portal);
    assert.deepEqual(fs.readdirSync(downloadsDir).sort(), Object.keys(fromPortal).sort(), "both destinations give the files the same names");

    // 途中で中止したら、作りかけのファイルを残さない。
    await portal.bringToFront();
    await portal.keyboard.press("Escape");
    await portal.evaluate(() => { document.querySelector("#div-class-contents").innerHTML = '<a href="/lms/file/slow/" download="大きい資料.pdf">大きい資料.pdf</a>'; });
    await button.click();
    await portal.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "1 / 1件を選択");
    await dialog.locator('[data-step="4"]').click();
    await dialog.locator('[value="folder"]').check();
    await portal.waitForFunction(() => !document.querySelector("#studylog-bulk-download [data-save]").disabled);
    await dialog.locator("[data-save]").click();
    await reader.waitForFunction(async () => {
      const chosen = await (await navigator.storage.getDirectory()).getDirectoryHandle("chosen");
      return chosen.getFileHandle("大きい資料.pdf").then(() => true, () => false);
    }, null, { polling: 200 });
    await dialog.locator("[data-cancel]").click();
    await portal.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("処理を中止"));
    await reader.waitForTimeout(500);
    assert.deepEqual(Object.keys(await listChosen(reader)).sort(), savedTwice, "a canceled save leaves no partial file");
    assert.equal(await dialog.locator("[data-item]:checked").count(), 1);

    // 画面で作る内容（.xlsx のようなバイト列）も、そのまま届く。
    assert.equal(await inContentScript(`StudylogSaveDestination.write({ remote: true, name: "chosen" }, { directory: ["表"], filename: "bytes.bin", content: new Uint8Array([0, 255, 128, 65]) })`), "bytes.bin");
    assert.deepEqual(await reader.evaluate(async () => {
      const folder = await (await (await navigator.storage.getDirectory()).getDirectoryHandle("chosen")).getDirectoryHandle("表");
      return [...new Uint8Array(await (await (await folder.getFileHandle("bytes.bin")).getFile()).arrayBuffer())];
    }), [0, 255, 128, 65]);
    // スタログ以外の場所は取りに行かない。
    assert.match(await inContentScript(`StudylogSaveDestination.write({ remote: true, name: "chosen" }, { url: "https://example.org/x", fallbackName: "x" }).then(() => "saved", (error) => error.message)`), /この画面からは保存できません/);

    // ダッシュボード（拡張機能のページ）からの保存。同じフォルダーを使う。
    await reader.bringToFront();
    await reader.evaluate(async () => {
      const chosen = await (await navigator.storage.getDirectory()).getDirectoryHandle("chosen");
      const names = [];
      for await (const [name] of chosen.entries()) names.push(name);
      for (const name of names) await chosen.removeEntry(name, { recursive: true });
    });
    const before = cookies.length;
    await reader.evaluate(({ html, portalOrigin }) => {
      void StudylogBulkDownload.open(document.body,
        { lessons: [{ classId: "101", directoryId: "11", date: "2026-09-28" }] }, {},
        { origin: portalOrigin, academicYear: 2026, slots: [], context: {}, courseName: () => "数学", fetchMaterials: async () => html });
    }, { html: lesson, portalOrigin: origin });
    await ready(reader);
    const view = reader.locator("#studylog-bulk-download");
    await view.locator('[data-step="4"]').click();
    await view.locator('[value="folder"]').check();
    await view.locator("[data-save]").click();
    await done(reader);
    await noErrors(view);
    assert.deepEqual(Object.keys(await listChosen(reader)).sort(), Object.keys(fromPortal).sort(), "the dashboard saves the same files");
    assert(cookies.length >= before + 4 && cookies.slice(before).every((value) => value.includes("session=abc")), "the dashboard sends the signed-in cookie");
    console.log("folder save extension smoke test: ok");
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
