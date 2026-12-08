const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 一括保存で「自分で選ぶフォルダー」へ保存する場合の確認。
// ネイティブの選択画面は操作できないため、ブラウザー内の仮想フォルダー（OPFS）を選んだものとして渡す。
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
        runtime: { async sendMessage(message) { window.__messages.push(message); return { ok: true, id: 1 }; } }
      };
      if (sessionStorage.getItem("__unsupported")) { delete window.showDirectoryPicker; return; }
      window.__pickCancel = false;
      window.__pickOptions = null;
      window.showDirectoryPicker = async (options) => {
        window.__pickOptions = options;
        if (window.__pickCancel) throw new DOMException("canceled", "AbortError");
        return (await navigator.storage.getDirectory()).getDirectoryHandle("授業の保存先", { create: true });
      };
    });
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
      for (const name of ["rules/date-rules.js", "rules/download-rules.js", "save-destination.js", "bulk-download.js"]) await page.addScriptTag({ path: path.join(root, name) });
      await page.evaluate((html) => {
        void StudylogBulkDownload.open(document.querySelector("#anchor"),
          { lessons: [{ classId: "101", directoryId: "11", date: "2026-09-28" }] }, {},
          { academicYear: 2026, slots: [], context: {}, courseName: () => "数学", fetchMaterials: async () => html });
      }, materials);
      await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "7 / 7件を選択");
    };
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
    assert(await downloads.isChecked(), "Chrome's downloads stay the default");
    assert(await dialog.locator("[data-save]").isEnabled());
    assert.equal(await page.evaluate(() => window.__pickOptions), null, "no picker appears unless asked");

    await folder.check();
    assert(await dialog.locator("[data-save]").isDisabled(), "saving waits for a folder");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-pick-folder"), "");
    assert.match(await dialog.locator("[data-path-preview]").innerText(), /フォルダー未選択/);

    await downloads.check();
    await page.evaluate(() => { window.__pickCancel = true; });
    await dialog.locator("[data-pick-folder]").click();
    assert(await downloads.isChecked(), "canceling the picker changes nothing");
    assert.equal(await dialog.locator("[data-status]").innerText().then((text) => text.includes("選べませんでした")), false);

    await page.evaluate(() => { window.__pickCancel = false; });
    await dialog.locator("[data-pick-folder]").click();
    await page.waitForFunction(() => document.querySelector('[value="folder"]').checked);
    assert.equal(await page.evaluate(() => window.__pickOptions.mode), "readwrite", "ask for write access when picking");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "授業の保存先");
    assert.equal(await dialog.locator("[data-folder-label]").innerText(), "保存先を指定：授業の保存先");
    assert.equal(await dialog.locator("[data-pick-folder]").innerText(), "選び直す");
    assert(await dialog.locator("[data-save]").isEnabled());

    // 既存のファイルは残す。
    await page.evaluate(async () => {
      const chosen = await (await navigator.storage.getDirectory()).getDirectoryHandle("授業の保存先");
      const writable = await (await chosen.getFileHandle("資料.pdf", { create: true })).createWritable();
      await writable.write("existing");
      await writable.close();
    });
    await dialog.locator("[data-save]").click();
    await status("3件の保存に失敗");
    assert.match(await dialog.locator("[data-status]").innerText(), /4件を「授業の保存先」に保存しました/);
    let saved = await files();
    assert.equal(saved["授業の保存先/資料.pdf"], "existing", "existing files are never overwritten");
    assert.equal(saved["授業の保存先/資料 (1).pdf"], "pdf 1", "the server's filename is used and numbered");
    assert.equal(saved["授業の保存先/資料 (2).pdf"], "pdf 2");
    assert.equal(saved["授業の保存先/スライド.pptx"], "slides", "the link's name is used when the server sends none");
    assert.match(saved["授業の保存先/授業サイト.html"], /https:\/\/example\.org\/lesson/);
    assert.equal(Object.keys(saved).length, 5, "failed downloads leave no file, not even an empty one");
    const details = await dialog.locator("[data-errors]").textContent();
    assert.match(details, /サーバーがファイルを返しませんでした/);
    assert.match(details, /HTMLが返されました/);
    assert.match(details, /再ログイン/);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 3, "only failures remain selected");
    assert(await dialog.locator("[data-show-folder]").isHidden(), "Chrome cannot open a folder picked this way");
    assert.equal(await page.evaluate(() => window.__messages.length), 0, "folder saving does not use chrome.downloads");

    // フォルダー分けと命名規則は、選んだフォルダーの中でも使える。
    await go(3);
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="0"]').check();
    await go(4);
    await dialog.locator("[data-folder-options] summary").click();
    await dialog.locator("[data-folder-input]").fill("前期");
    await dialog.locator("[data-group]").selectOption("course");
    await dialog.locator("[data-naming]").selectOption("date");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "授業の保存先 / 前期 / 数学_101");
    await dialog.locator("[data-save]").click();
    await status("1件を「授業の保存先」に保存しました");
    assert.equal((await files())["授業の保存先/前期/数学_101/2026-09-28_資料.pdf"], "pdf 1");

    // ショートカット（.url）は Chrome がフォルダーに書き込ませないため、保存先を指定していてもダウンロードする。
    await go(3);
    const beforeShortcut = Object.keys(await files()).length;
    const shortcut = page.waitForEvent("download");
    await dialog.locator("[data-shortcut]").click();
    assert.equal((await shortcut).suggestedFilename(), "2026-09-28_授業サイト.url");
    await status("指定したフォルダーには保存できません");
    assert.equal(Object.keys(await files()).length, beforeShortcut);

    // 開き直すと既定の「Chromeのダウンロード」に戻る。選んだフォルダーは覚えている。
    const reopenWithFolder = async () => {
      await open();
      await go(4);
      assert(await downloads.isChecked(), "Chrome's downloads are the default every time");
      assert.equal(await dialog.locator("[data-folder-label]").innerText(), "保存先を指定：授業の保存先", "remember the picked folder");
      await folder.check();
      assert(await dialog.locator("[data-save]").isEnabled(), "the remembered folder needs no new picker");
    };
    await reopenWithFolder();

    // 許可されなければ何も書かない。
    await page.evaluate(() => {
      FileSystemHandle.prototype.queryPermission = async () => "prompt";
      FileSystemHandle.prototype.requestPermission = async () => { window.__asked = (window.__asked || 0) + 1; return "denied"; };
    });
    const before = Object.keys(await files()).length;
    await dialog.locator("[data-save]").click();
    await status("許可されなかった");
    assert.equal(await page.evaluate(() => window.__asked), 1, "ask Chrome again when permission has lapsed");
    assert.equal(Object.keys(await files()).length, before);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 7);
    assert(await dialog.locator("[data-save]").isEnabled(), "the user can try again");

    // 選んだフォルダーが消えていたら、そこで中断する。
    await reopenWithFolder();
    await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry("授業の保存先", { recursive: true }));
    await dialog.locator("[data-save]").click();
    await status("選んだフォルダーが見つかりません");
    assert.equal(Object.keys(await files()).length, 0);
    assert.equal(await dialog.locator("[data-item]:checked").count(), 7);

    // Chromeのダウンロードに戻すと、今まで通り background.js に頼む。
    await dialog.locator('[value="downloads"]').check();
    await dialog.locator("[data-save]").click();
    await status("7件を保存しました");
    assert.equal(await page.evaluate(() => window.__messages.filter((message) => message.type === "studylog-bridge:download").length), 7);

    if (process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR) {
      await open();
      await go(4);
      await dialog.locator("[data-pick-folder]").click();
      await page.waitForFunction(() => document.querySelector('[value="folder"]').checked);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.screenshot({ path: path.join(process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR, "folder-wide.png") });
      await page.setViewportSize({ width: 375, height: 800 });
      await page.screenshot({ path: path.join(process.env.STUDYLOG_FOLDER_SCREENSHOT_DIR, "folder-narrow.png") });
      await page.setViewportSize({ width: 1280, height: 800 });
    }

    // フォルダーを選べないブラウザーでは、選択肢を無効にして標準の保存先を使う。
    await page.evaluate(() => {
      sessionStorage.setItem("__unsupported", "1");
    });
    await open();
    await go(4);
    assert(await dialog.locator('[value="downloads"]').isChecked());
    assert(await dialog.locator('[value="folder"]').isDisabled());
    assert(await dialog.locator("[data-pick-folder]").isDisabled());
    assert.match(await dialog.locator("[data-destination-note]").innerText(), /対応していません/);
    assert(await dialog.locator("[data-save]").isEnabled());

    assert.deepEqual(errors, []);
    console.log("bulk download folder smoke test: ok");
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
