const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 実際の Chromium に拡張機能を読み込み、background.js が chrome.downloads で保存できることを確かめる。
// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダ（dist/studylog-bridge）で同じ確認を行う。
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-downloads-test-"));
const downloadsDir = path.join(work, "Downloads");
const profile = path.join(work, "profile");
fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
fs.mkdirSync(downloadsDir);
// 既定のダウンロード先を一時フォルダーにし、保存場所の確認を出さない。
fs.writeFileSync(path.join(profile, "Default", "Preferences"), JSON.stringify({ download: { default_directory: downloadsDir, prompt_for_download: false, directory_upgrade: true } }));

const cookies = [];
const server = http.createServer((request, response) => {
  if (request.url === "/setcookie") { response.writeHead(200, { "Set-Cookie": "session=abc; Path=/", "Content-Type": "text/html" }); response.end("<p>ok</p>"); return; }
  cookies.push(request.headers.cookie || "");
  if (request.url === "/named") { response.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": "attachment; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf" }); response.end("pdf"); return; }
  if (request.url === "/lms/file/opaqueKey/") { response.writeHead(200, { "Content-Type": "application/octet-stream" }); response.end("bin"); return; }
  if (request.url === "/login") { response.writeHead(200, { "Content-Type": "text/html" }); response.end('<input type="password">'); return; }
  if (request.url === "/bad") { response.writeHead(500); response.end(); return; }
  response.writeHead(404); response.end();
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  try {
    const page = await context.newPage();
    await page.goto(`${base}/setcookie`);
    // Playwright のダウンロード処理を外し、Chrome 自身の保存先と名前付けを使う。
    await (await context.newCDPSession(page)).send("Browser.setDownloadBehavior", { behavior: "default" });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const extensionPage = await context.newPage();
    await extensionPage.goto(worker.url().replace(/\/background\.js$/, "/dashboard.html"));
    const save = (request) => extensionPage.evaluate((message) => chrome.runtime.sendMessage(message), { type: "studylog-bridge:download", ...request });
    const file = { directory: ["スタログ", "数学_101"], prefix: "2026-09-28", fallbackName: "リンクの名前.pdf", rejectHtml: true };

    assert.equal((await save({ ...file, url: `${base}/named` })).filename, "2026-09-28_資料.pdf", "the server's filename gets the naming prefix");
    assert.equal((await save({ ...file, url: `${base}/named` })).filename, "2026-09-28_資料 (1).pdf", "an existing file is never overwritten");
    assert.equal((await save({ ...file, url: `${base}/lms/file/opaqueKey/` })).filename, "2026-09-28_リンクの名前.pdf", "Chrome's default name is replaced by the link's name");
    const login = await save({ ...file, url: `${base}/login` });
    assert.equal(login.ok, false);
    assert.match(login.error, /HTMLが返されました/);
    assert.deepEqual([(await save({ ...file, url: `${base}/bad` })).error], ["サーバーがファイルを返しませんでした。"]);
    const link = await save({ directory: ["スタログ", "数学_101"], url: `data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><a href="https://example.org/">x</a>')}`, filename: "2026-09-28_授業サイト.html" });
    assert.equal(link.ok, true, "a generated HTML link is saved without a dangerous-file hold");
    assert.equal((await save({ directory: ["", "小テスト"], url: `data:text/csv;charset=utf-8,${encodeURIComponent("a,b\r\n")}`, filename: "クイズ_解答.csv" })).ok, true);

    const list = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? list(path.join(dir, entry.name)) : [path.relative(downloadsDir, path.join(dir, entry.name)).split(path.sep).join("/")]);
    assert.deepEqual(list(downloadsDir).sort(), [
      "スタログ/数学_101/2026-09-28_リンクの名前.pdf",
      "スタログ/数学_101/2026-09-28_授業サイト.html",
      "スタログ/数学_101/2026-09-28_資料 (1).pdf",
      "スタログ/数学_101/2026-09-28_資料.pdf",
      "小テスト/クイズ_解答.csv"
    ], "folders are created inside Chrome's download folder and failed downloads leave no file");
    assert.equal(fs.readFileSync(path.join(downloadsDir, "スタログ/数学_101/2026-09-28_資料.pdf"), "utf8"), "pdf");
    assert(cookies.length >= 5 && cookies.every((value) => value.includes("session=abc")), "downloads send the signed-in session cookie");
    console.log("chrome.downloads extension smoke test: ok");
  } finally {
    await context.close();
    server.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
