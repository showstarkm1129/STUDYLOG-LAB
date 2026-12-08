const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const dependencyRoot = process.argv[2];
const { chromium } = require(dependencyRoot ? path.join(dependencyRoot, "playwright") : "playwright");
const root = process.cwd();
const { stubFolderPicker, readFolder } = require("./opfs-folder.cjs");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const SLACK = "https://hooks.slack.com/services/T000/B000/xxxxxxxxxxxxxxxxxxxxxxxx";
const snapshot = {
  schemaVersion: 3,
  academicYear: 2026,
  collectedAt: "2026-07-30T08:30:00+09:00",
  courses: [{ classId: "1001", name: "Webアプリ基礎", totalLessons: 15, attended: 8, absent: 1, publicAbsent: 0, period: "2026/04/01 - 2026/09/30", term: "前期" }],
  reports: [{ classId: "1001", directoryId: "d1", title: "フォーム実装", status: "未完了", kind: "課題", scheduledAt: "2026-07-30" }],
  directories: [{ classId: "1001", directoryId: "d1", title: "第8回", lessonDate: "2026-07-30" }],
  timetableSlots: []
};
const seed = {
  studylogBridgeSnapshotV1: snapshot,
  studylogDashboardPreferencesV1: {
    manualCompleted: ["1001:d1:フォーム実装"],
    attendanceWatch: { enabled: false, channels: { slack: true }, slack: { webhookUrl: SLACK, accessToken: "xoxe-secret" }, slackWebhookUrl: SLACK }
  },
  "studylogQuickMemoV1:course:1001": "教科書を持っていく",
  studylogBridgeAutoCollectV1: { running: true }
};

const server = http.createServer((request, response) => {
  const pathname = request.url === "/" ? "/dashboard.html" : new URL(request.url, "http://localhost").pathname;
  const filename = path.join(root, pathname.replace(/^\/+/, ""));
  if (!filename.startsWith(root) || !fs.existsSync(filename)) return response.writeHead(404).end("not found");
  response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream" });
  fs.createReadStream(filename).pipe(response);
});

let browser;
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ headless: true });
  const url = `http://127.0.0.1:${server.address().port}/dashboard.html?now=2026-07-30T08:30:00`;
  const errors = [];

  // 元のブラウザ：既定の選択では連携情報を書き出さない
  const source = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  source.on("pageerror", (error) => errors.push(error.message));
  await source.addInitScript((data) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    Object.entries(data).forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value)));
  }, seed);
  await source.goto(url, { waitUntil: "networkidle" });
  await source.click("#open-settings-menu");
  await source.click("#open-data-dialog");
  await source.waitForSelector('input[name="backup-export-category"][value="connections"]');
  assert.equal(await source.isChecked('input[name="backup-export-category"][value="connections"]'), false, "連携情報は既定で外す");
  assert.equal(await source.isChecked('input[name="backup-export-category"][value="memos"]'), true);
  assert.equal(await source.isVisible("#backup-secret-warning"), false);

  let download = source.waitForEvent("download");
  await source.click("#backup-export");
  const safeFile = await (await download).path();
  const safe = JSON.parse(fs.readFileSync(safeFile, "utf8"));
  assert.equal(safe.format, "studylog-backup");
  assert.equal(safe.includesSecrets, false);
  assert.ok(!fs.readFileSync(safeFile, "utf8").includes("xoxe-secret"), "既定の書き出しにトークンが入らない");
  assert.ok(!("studylogBridgeAutoCollectV1" in (safe.data.learning || {})));

  // 連携情報を選ぶと警告が出て、ファイルに入る
  await source.check('input[name="backup-export-category"][value="connections"]');
  assert.equal(await source.isVisible("#backup-secret-warning"), true, "秘密の値を含めると警告を出す");
  download = source.waitForEvent("download");
  await source.click("#backup-export");
  const fullFile = path.join(require("node:os").tmpdir(), `studylog-backup-${process.pid}.json`);
  fs.copyFileSync(await (await download).path(), fullFile);
  const full = JSON.parse(fs.readFileSync(fullFile, "utf8"));
  assert.equal(full.includesSecrets, true);
  assert.equal(full.data.connections.slack.accessToken, "xoxe-secret");

  // 「保存先を指定」では、選んだフォルダーに直接書き込む。既定は Chromeのダウンロード。
  await source.evaluate(stubFolderPicker);
  const backupDestination = source.locator("#backup-destination");
  assert(await backupDestination.locator('[value="downloads"]').isChecked(), "既定は Chromeのダウンロード");
  await backupDestination.locator('[value="folder"]').check();
  assert(await source.isDisabled("#backup-export"), "フォルダーを選ぶまで書き出せない");
  await backupDestination.locator("[data-pick-folder]").click();
  await source.waitForSelector("#backup-export:not([disabled])");
  const unexpected = [];
  source.on("download", (item) => unexpected.push(item.suggestedFilename()));
  await source.click("#backup-export");
  await source.waitForFunction(() => /「指定先 \/ .+\.json」に保存しました/.test(document.querySelector("#backup-export-status").textContent));
  await source.click(".legacy-json summary");
  const jsonDestination = source.locator("#json-destination");
  assert(await jsonDestination.locator('[value="downloads"]').isChecked(), "欄ごとに既定から始まる");
  assert.equal(await jsonDestination.locator("[data-folder-label]").innerText(), "保存先を指定：指定先", "選んだフォルダーは共通で覚える");
  await jsonDestination.locator('[value="folder"]').check();
  await source.click("#json-export");
  await source.waitForFunction(() => /に保存しました/.test(document.querySelector("#json-export-status").textContent));
  const written = Object.entries(await readFolder(source));
  assert.equal(written.length, 2);
  assert.equal(JSON.parse(written.find(([name]) => name.includes("backup"))[1]).format, "studylog-backup");
  assert.equal(JSON.parse(written.find(([name]) => name.includes("studylog-lab-dashboard"))[1]).studylogDashboard.schemaVersion, 4);
  assert.deepEqual(unexpected, [], "Chromeのダウンロードは使わない");
  if (process.env.BACKUP_DESTINATION_SCREENSHOT) await source.screenshot({ path: process.env.BACKUP_DESTINATION_SCREENSHOT });

  // 画面を開き直すと、既定に戻る。
  await source.evaluate(() => document.querySelector("#data-dialog").close());
  await source.click("#open-settings-menu");
  await source.click("#open-data-dialog");
  assert(await backupDestination.locator('[value="downloads"]').isChecked());
  assert.equal(await source.textContent("#backup-export-status"), "");
  await source.close();

  // 新しいブラウザ：空の状態から復元する
  const target = await browser.newPage({ viewport: { width: 390, height: 900 } });
  target.on("pageerror", (error) => errors.push(error.message));
  await target.goto(url, { waitUntil: "networkidle" });
  await target.click("[data-open-data]");
  await target.setInputFiles("#backup-import", fullFile);
  await target.waitForSelector("#backup-restore-run");
  assert.match(await target.textContent("#backup-restore"), /連携情報が入っています/);
  // メモは戻さない選択をする
  await target.uncheck('input[name="backup-restore-category"][value="memos"]');
  const scrollWidth = await target.evaluate(() => document.querySelector("#data-dialog .modal-card").scrollWidth <= document.querySelector("#data-dialog .modal-card").clientWidth);
  assert.ok(scrollWidth, "スマホ幅でも横にはみ出さない");
  await target.click("#backup-restore-run");
  await target.waitForFunction(() => document.querySelector("#backup-restore").hidden);
  const stored = await target.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, JSON.parse(localStorage.getItem(key))])));
  assert.equal(stored.studylogBridgeSnapshotV1.courses[0].name, "Webアプリ基礎");
  assert.deepEqual(stored.studylogDashboardPreferencesV1.manualCompleted, ["1001:d1:フォーム実装"]);
  assert.equal(stored.studylogDashboardPreferencesV1.attendanceWatch.slackWebhookUrl, SLACK);
  assert.equal(stored.studylogDashboardPreferencesV1.attendanceWatch.channels.slack, false, "送信の権限が取れないときは通知を止める");
  assert.ok(!("studylogQuickMemoV1:course:1001" in stored), "選ばなかった分類は戻さない");
  assert.ok(await target.locator(".toast").first().textContent());

  // 以前の形式のJSONも同じボタンで読める
  await target.evaluate(() => localStorage.clear());
  await target.reload({ waitUntil: "networkidle" });
  const legacyFile = path.join(require("node:os").tmpdir(), `studylog-legacy-${process.pid}.json`);
  fs.writeFileSync(legacyFile, JSON.stringify(snapshot));
  await target.click("[data-open-data]");
  await target.setInputFiles("#backup-import", legacyFile);
  await target.waitForFunction(() => Boolean(localStorage.getItem("studylogBridgeSnapshotV1")));
  fs.unlinkSync(legacyFile);
  fs.unlinkSync(fullFile);

  assert.deepEqual(errors, []);
  console.log("backup dashboard smoke: ok");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  server.close();
});
