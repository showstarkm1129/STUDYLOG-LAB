const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { stubFolderBackground, chooseFolder } = require("./opfs-folder.cjs");
const { assertStable } = require("./layout-shift.cjs");

// 一括保存で「保存先を指定」を使う場合の確認（スタログの画面）。
// フォルダーの指定と許可は拡張機能の小さなウィンドウで行い、書き込みは background.js が行う。
// ここではブラウザー内の仮想フォルダー（OPFS）と、同じ処理を使う代役で確かめる。
const root = path.resolve(__dirname, "..");
const origin = "https://portal.iwasaki.ac.jp";
const materials = `<div id="div-class-contents">
  <a href="/lms/file/1/named" download="リンク名.pdf">資料A</a>
  <a href="/lms/file/2/named" download="リンク名.pdf">資料B</a>
  <a href="/lms/file/3/opaque" download="スライド.pptx">資料C</a>
  <a href="/lms/file/4/bad" download="失敗.pdf">失敗</a>
  <a href="/lms/file/5/login" download="ログイン.pdf">ログイン画面</a>
  <a href="/lms/file/6/expired" download="期限切れ.pdf">期限切れ</a>
  <a href="https://example.org/lesson">授業サイト</a></div>`;
const named = "attachment; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf";

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(() => {
      const settings = {};
      window.__messages = [];
      window.chrome = {
        storage: { local: {
          async get(key) { return { [key]: JSON.parse(sessionStorage.getItem(key) || "null") || settings[key] }; },
          async set(values) { for (const [key, value] of Object.entries(values)) sessionStorage.setItem(key, JSON.stringify(value)); }
        } },
        runtime: { async sendMessage(message) {
          if (message.type.startsWith("studylog-bridge:folder-") || message.type === "studylog-bridge:save-settings") return window.__folderMessage(message);
          window.__messages.push(message);
          return { ok: true, id: 1 };
        } }
      };
    });
    await page.addInitScript(stubFolderBackground);
    await page.route(`${origin}/**`, (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><button id="anchor">開く</button>' });
      if (url.pathname.endsWith("/named")) return route.fulfill({ contentType: "application/pdf", headers: { "Content-Disposition": named }, body: `pdf ${url.pathname.split("/")[3]}` });
      if (url.pathname.endsWith("/opaque")) return route.fulfill({ contentType: "application/octet-stream", body: "slides" });
      if (url.pathname.endsWith("/login")) return route.fulfill({ contentType: "text/html", body: '<input type="password">' });
      if (url.pathname.endsWith("/expired")) return route.fulfill({ status: 403 });
      return route.fulfill({ status: 500 });
    });

    const dialog = page.locator("#studylog-bulk-download");
    const open = async () => {
      await page.goto(`${origin}/`);
      for (const name of ["save-destination.css", "bulk-download.css"]) await page.addStyleTag({ path: path.join(root, name) });
      for (const name of ["rules/date-rules.js", "rules/download-rules.js", "save-folder.js", "save-destination.js", "bulk-download.js"]) await page.addScriptTag({ path: path.join(root, name) });
      await page.evaluate((html) => {
        void StudylogBulkDownload.open(document.querySelector("#anchor"),
          { lessons: [{ classId: "101", directoryId: "11", date: "2026-09-28" }] }, {},
          { academicYear: 2026, slots: [], context: {}, courseName: () => "数学", fetchMaterials: async () => html });
      }, materials);
      await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "7 / 7件を選択");
      // 拡張機能に覚えさせたフォルダーは、開き直しても残る。
      if (chosen) await chooseFolder(page);
    };
    let chosen = false;
    const go = (step) => dialog.locator(`[data-step="${step}"]`).click();
    const status = (text) => page.waitForFunction((value) => document.querySelector("[data-status]")?.textContent.includes(value), text);
    // 保存先の中身を「相対パス → 内容」で返す。
    const files = () => page.evaluate(async () => {
      const result = {};
      const walk = async (folder, prefix) => {
        for await (const [name, handle] of folder.entries()) {
          if (handle.kind === "directory") await walk(handle, `${prefix}${name}/`);
          else result[`${prefix}${name}`] = await (await handle.getFile()).text();
        }
      };
      await walk(await navigator.storage.getDirectory(), "");
      return result;
    });

    await open();
    await go(4);
    const downloads = dialog.locator('[value="downloads"]');
    const folder = dialog.locator('[value="folder"]');
    const settings = dialog.locator("[data-pick-folder]");
    assert(await downloads.isChecked(), "Chrome's downloads stay the default");
    assert(await dialog.locator("[data-save]").isEnabled());

    // 「保存先を指定」を選んで案内が出ても、保存先の欄・保存ボタン・一覧は押し出されない。
    await assertStable(page, ["#studylog-bulk-download .studylog-download-page", "#studylog-bulk-download [data-pick-folder]", "#studylog-bulk-download [data-save]"],
      () => folder.check(), "保存先を指定を選ぶ");
    // 指定が無いので、選んだ時点で許可用のウィンドウが開く。
    await page.waitForFunction(() => window.__openedSettings === 1);
    assert(await dialog.locator("[data-save]").isEnabled(), "saving is not blocked: the permission window opens instead");
    assert.equal(await settings.innerText(), "フォルダーを選ぶ");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-save"), "");
    assert.match(await dialog.locator("[data-path-preview]").innerText(), /フォルダー未選択/);
    await settings.click();
    await page.waitForFunction(() => window.__openedSettings === 2);

    // 指定が無いまま保存を押しても許可用のウィンドウが開く。指定されずに閉じられたら、何も書かずに終わる。
    await dialog.locator("[data-save]").click();
    await status("許可用のウィンドウを開きました");
    assert.equal(await page.evaluate(() => window.__openedSettings), 3);
    await page.evaluate(() => { window.__popupOpen = false; });
    await status("保存の許可がない");
    assert.equal(Object.keys(await files()).length, 0);
    assert(await dialog.locator("[data-save]").isEnabled());

    chosen = true;
    await chooseFolder(page);
    await page.waitForFunction(() => document.querySelector("[data-folder-label]").textContent === "保存先を指定：指定先");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "指定先");
    assert(await dialog.locator("[data-save]").isEnabled());

    // 既存のファイルは残す。
    await page.evaluate(async () => {
      const chosen = await (await navigator.storage.getDirectory()).getDirectoryHandle("指定先");
      const writable = await (await chosen.getFileHandle("資料.pdf", { create: true })).createWritable();
      await writable.write("existing");
      await writable.close();
    });
    await dialog.locator("[data-save]").click();
    await status("3件の保存に失敗");
    assert.match(await dialog.locator("[data-status]").innerText(), /4件を「指定先」に保存しました/);
    let saved = await files();
    assert.equal(saved["指定先/資料.pdf"], "existing", "existing files are never overwritten");
    assert.equal(saved["指定先/資料 (1).pdf"], "pdf 1", "the server's filename is used and numbered");
    assert.equal(saved["指定先/資料 (2).pdf"], "pdf 2");
    assert.equal(saved["指定先/スライド.pptx"], "slides", "the link's name is used when the server sends none");
    assert.match(saved["指定先/授業サイト.html"], /https:\/\/example\.org\/lesson/);
    assert.equal(Object.keys(saved).length, 5, "failed downloads leave no file, not even an empty one");
    const details = await dialog.locator("[data-errors]").textContent();
    assert.match(details, /サーバーがファイルを返しませんでした/);
    assert.match(details, /HTMLが返されました/);
    assert.match(details, /再ログイン/);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 3, "only failures remain selected");
    assert(await dialog.locator("[data-show-folder]").isHidden(), "Chrome cannot open a folder picked this way");
    assert.equal(await page.evaluate(() => window.__messages.filter((message) => message.type === "studylog-bridge:download").length), 0, "folder saving does not use chrome.downloads");

    // フォルダー分けと命名規則は、選んだフォルダーの中でも使える。
    await go(3);
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="0"]').check();
    await go(4);
    await dialog.locator("[data-folder-options] summary").click();
    await dialog.locator("[data-folder-input]").fill("前期");
    await dialog.locator("[data-group]").selectOption("course");
    await dialog.locator("[data-naming]").selectOption("date");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "指定先 / 前期 / 数学_101");
    await dialog.locator("[data-save]").click();
    await status("1件を「指定先」に保存しました");
    assert.equal((await files())["指定先/前期/数学_101/2026-09-28_資料.pdf"], "pdf 1");

    // ショートカット（.url）は Chrome がフォルダーに書き込ませないため、保存先を指定していてもダウンロードする。
    await go(3);
    const beforeShortcut = Object.keys(await files()).length;
    const shortcut = page.waitForEvent("download");
    await dialog.locator("[data-shortcut]").click();
    assert.equal((await shortcut).suggestedFilename(), "2026-09-28_授業サイト.url");
    await status("指定したフォルダーには保存できません");
    assert.equal(Object.keys(await files()).length, beforeShortcut);

    // 開き直すと既定の「Chromeのダウンロード」に戻る。指定したフォルダーは覚えている。
    const reopenWithFolder = async () => {
      await open();
      await go(4);
      await page.waitForFunction(() => document.querySelector("[data-folder-label]").textContent === "保存先を指定：指定先");
      assert(await downloads.isChecked(), "Chrome's downloads are the default every time");
      await folder.check();
      await page.waitForFunction(() => !document.querySelector("[data-save]").disabled);
      // 選んだ直後の状態の確認が終わるのを待つ。
      await page.waitForTimeout(300);
    };
    await reopenWithFolder();

    // 保存を押した時に許可が切れていたら、許可用のウィンドウを開いて待つ。閉じられたら、何も書かずに終わる。
    await page.evaluate(() => { window.__granted = false; FileSystemHandle.prototype.queryPermission = async () => window.__granted ? "granted" : "prompt"; });
    const before = Object.keys(await files()).length;
    const opened = await page.evaluate(() => window.__openedSettings);
    await dialog.locator("[data-save]").click();
    await status("許可用のウィンドウを開きました");
    assert.equal(await page.evaluate(() => window.__openedSettings), opened + 1);
    assert.equal(Object.keys(await files()).length, before, "nothing is written while waiting");
    await page.evaluate(() => { window.__popupOpen = false; });
    await status("保存の許可がない");
    assert.equal(Object.keys(await files()).length, before);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 7);
    assert(await dialog.locator("[data-save]").isEnabled());
    // ウィンドウで許可されると、そのまま保存が続き、終わるとウィンドウを閉じる。
    const released = await page.evaluate(() => window.__released);
    await dialog.locator("[data-save]").click();
    await status("許可用のウィンドウを開きました");
    await page.evaluate(() => { window.__granted = true; });
    await status("4件を「指定先」に保存しました");
    assert.equal(await page.evaluate(() => window.__released), released, "the permission window stays open while the dialog is open");
    // 保存の画面を閉じると、ウィンドウも閉じる。
    await page.keyboard.press("Escape");
    await page.waitForFunction((count) => window.__released === count + 1, released);
    await reopenWithFolder();

    // 指定したフォルダーが消えていたら、そこで中断する。
    await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry("指定先", { recursive: true }));
    await dialog.locator("[data-save]").click();
    await status("指定したフォルダーが見つかりません");
    assert.equal(Object.keys(await files()).length, 0);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 7);

    // Chromeのダウンロードに戻すと、今まで通り background.js に頼む。
    await dialog.locator('[value="downloads"]').check();
    await dialog.locator("[data-save]").click();
    await status("7件を保存しました");
    assert.equal(await page.evaluate(() => window.__messages.filter((message) => message.type === "studylog-bridge:download").length), 7);

    if (process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      chosen = false;
      await open();
      await go(4);
      await folder.check();
      await page.screenshot({ path: path.join(process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR, "folder-wide.png") });
      await page.setViewportSize({ width: 375, height: 800 });
      await page.screenshot({ path: path.join(process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR, "folder-narrow.png") });
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    assert.deepEqual(errors, []);
    console.log("bulk download folder smoke test: ok");
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
