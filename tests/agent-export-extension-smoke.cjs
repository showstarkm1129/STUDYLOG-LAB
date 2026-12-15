const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { chromium } = require("playwright");

// 実際の Chromium に拡張機能を読み込み、Native Messaging 経由の Agent 向け書き出しを確かめる。
// - ホスト未登録なら何も書かない（エラーも出さない）。
// - 「保存の設定」でフォルダーを選んでも、そこには Agent データを書き出さない（他機能と干渉しない）。
// - studylog-lab setup で書き出し先と Native Messaging ホストを登録すると、CLI で指定したパスへ書き出す。
// - 学習データ・手動完了が変わると同じファイルを書き直す。一時的なキーだけの変更では書き直さない。
// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダ（dist/studylog-lab）で同じ確認を行う。
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const CLI = path.resolve(__dirname, "..", "cli", "studylog-lab.cjs");
const FILE = "studylog-lab-agent-data.json";

(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-agent-export-"));
  const profile = path.join(work, "profile");
  const home = path.join(work, "home");
  const exportDir = path.join(work, "書き出し先");
  const exportFile = path.join(exportDir, FILE);
  fs.mkdirSync(profile, { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    // 授業回ページだけを返す。ほかのスタログのページ・通信は止める。
    const lessonHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8"></head><body>
      <input type="hidden" id="input-current-class-id" value="10">
      <div id="div-class-news"><div class="panel"><div class="panel-heading">お知らせ</div><div class="panel-body">来週は休講です。</div></div></div>
      <div id="div-class-contents" directory_id="100"><div class="panel"><div class="panel-heading">第1回 - 教材一覧</div><div class="panel-body">
        <b>★企画書ひな形＆企画書AI見本★</b><br>企画書ひな形の使用は自由です。<br><a href="/lms/file/1/">企画書ひな形.pptx</a></div></div></div></body></html>`;
    await context.route("https://portal.iwasaki.ac.jp/**", (route) => new URL(route.request().url()).pathname === "/lms/class/10/100/"
      ? route.fulfill({ contentType: "text/html; charset=utf-8", body: lessonHtml })
      : route.abort());
    await context.route("https://raw.githubusercontent.com/**", (route) => route.abort());
    const page = await context.newPage();
    await page.goto(worker.url().replace(/\/background\.js$/, "/dashboard.html"));

    const opfsFiles = () => page.evaluate(async () => {
      const result = [];
      const walk = async (folder, prefix) => {
        for await (const [name, handle] of folder.entries()) {
          if (handle.kind === "directory") await walk(handle, `${prefix}${name}/`);
          else result.push(`${prefix}${name}`);
        }
      };
      await walk(await navigator.storage.getDirectory(), "");
      return result;
    });
    const readExport = () => JSON.parse(fs.readFileSync(exportFile, "utf8"));
    const waitFor = async (check, label) => {
      for (let i = 0; i < 60; i++) {
        try { if (await check()) return; } catch {}
        await page.waitForTimeout(250);
      }
      assert.fail(`timed out: ${label}`);
    };
    const report = { academicYear: 2026, classId: "10", directoryId: "100", kind: "課題", title: "課題1", href: "/lms/report/1/", status: "未提出" };
    const setLocal = (items) => page.evaluate((value) => chrome.storage.local.set(value), items);

    // ホスト未登録＋「保存の設定」を指定しても、書き出さない（他機能と干渉しない）。
    await page.evaluate(async () => window.StudylogSaveFolder.remember(await (await navigator.storage.getDirectory()).getDirectoryHandle("指定先", { create: true })));
    await setLocal({
      studylogBridgeSnapshotV1: { academicYear: 2026, collectedAt: "2026-12-10T00:00:00.000Z", courses: [{ academicYear: 2026, classId: "10", name: "情報" }], reports: [report] },
      studylogDashboardPreferencesV1: { attendanceWatch: { slackWebhookUrl: "https://hooks.slack.com/services/T000/B000/secret" } }
    });
    await page.waitForTimeout(4000);
    assert.equal(fs.existsSync(exportFile), false, "no native host, no export file");
    assert.deepEqual((await opfsFiles()).filter((name) => name.endsWith(FILE)), [], "save settings folder is never used for agent export");

    // setup で保存先と Native Messaging ホストを登録し、ダッシュボードを開き直すとすぐ書き出す。
    const setupResult = spawnSync(process.execPath, [CLI, "setup", "--folder", exportDir, "--ai", "none", "--no-wait"], {
      env: { ...process.env, STUDYLOG_LAB_HOME: home, STUDYLOG_LAB_NATIVE_HOSTS_DIR: path.join(profile, "NativeMessagingHosts") },
      encoding: "utf8"
    });
    assert.equal(setupResult.status, 0, setupResult.stderr);
    await page.reload();
    await waitFor(async () => fs.existsSync(exportFile) && readExport().format === "studylog-lab-agent-export", "export via native messaging");
    let exported = readExport();
    assert.equal(exported.data.studylogBridgeSnapshotV1.reports[0].taskState, "pending");
    assert.ok(!JSON.stringify(exported).includes("secret"), "secrets are not exported");
    assert.equal(exported.index.datasets.find((item) => item.id === "reports").status, "collected");
    assert.ok(exported.extensionVersion, "extension version is recorded");

    // 手動完了にすると、同じファイルを書き直す。
    const key = await page.evaluate((value) => StudylogTaskRules.reportKey(value), report);
    await setLocal({ studylogDashboardPreferencesV1: { manualCompleted: [key] } });
    await waitFor(async () => readExport().data.studylogBridgeSnapshotV1.reports[0].taskState === "manual-complete", "rewrite after manual completion");
    assert.deepEqual(fs.readdirSync(exportDir), [FILE], "one file, overwritten in place");

    // 一時的なキーだけの変更では書き直さない。
    exported = readExport();
    await setLocal({ studylogBridgeAutoCollectionLeaseV1: { leaseId: "x", expiresAt: 0 } });
    await page.waitForTimeout(4500);
    assert.equal(readExport().exportedAt, exported.exportedAt, "transient keys do not rewrite");

    // 授業回ページを開くと、その回の本文（保存リンクと拡張機能の表示を除く）が保存され、書き出しに載る。
    const lesson = await context.newPage();
    await lesson.goto("https://portal.iwasaki.ac.jp/lms/class/10/100/");
    await waitFor(async () => Object.keys((await page.evaluate(() => chrome.storage.local.get("studylogLessonPagesV1"))).studylogLessonPagesV1?.pages || {}).length === 1, "lesson text is stored");
    await waitFor(async () => readExport().index.datasets.find((item) => item.id === "lessonPages").status === "collected", "lesson text is exported");
    exported = readExport();
    const [lessonPage] = Object.values(exported.data.studylogLessonPagesV1.pages);
    assert.equal(lessonPage.classId, "10");
    assert.equal(lessonPage.directoryId, "100");
    const lessonSections = Object.fromEntries(lessonPage.sections.map((section) => [section.id, section]));
    assert.equal(lessonSections.contents.heading, "第1回 - 教材一覧");
    assert.equal(lessonSections.contents.text, "★企画書ひな形＆企画書AI見本★\n企画書ひな形の使用は自由です。");
    assert.equal(lessonSections.news.text, "来週は休講です。");
    await lesson.close();

    console.log("agent export extension smoke test: ok");
  } finally {
    await context.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
