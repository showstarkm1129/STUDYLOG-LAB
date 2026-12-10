const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 実際の Chromium に拡張機能を読み込み、Agent向けの書き出しを確かめる。
// - フォルダーが未指定なら何も書かない（何も聞かない）。
// - フォルダーを指定するとすぐ書き出す。学習データ・手動完了が変わると同じファイルを書き直す（連番を作らない）。
// - 一時的なキーだけの変更では書き直さない。
// 選択画面は操作できないため、ブラウザー内の仮想フォルダー（OPFS）を選んだものとして渡す。
// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダ（dist/studylog-lab）で同じ確認を行う。
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const FILE = "studylog-lab-agent-data.json";

(async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-agent-export-"));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    await context.route("https://portal.iwasaki.ac.jp/**", (route) => route.abort());
    await context.route("https://raw.githubusercontent.com/**", (route) => route.abort());
    const page = await context.newPage();
    await page.goto(worker.url().replace(/\/background\.js$/, "/dashboard.html"));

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
    const read = async () => JSON.parse((await files())[`指定先/${FILE}`]);
    const waitFor = async (check, label) => {
      for (let i = 0; i < 60; i++) {
        try { if (await check()) return; } catch {}
        await page.waitForTimeout(250);
      }
      assert.fail(`timed out: ${label}`);
    };
    const report = { academicYear: 2026, classId: "10", directoryId: "100", kind: "課題", title: "課題1", href: "/lms/report/1/", status: "未提出" };
    const setLocal = (items) => page.evaluate((value) => chrome.storage.local.set(value), items);

    // フォルダー未指定：データが変わっても何も書かない。
    await setLocal({
      studylogBridgeSnapshotV1: { academicYear: 2026, collectedAt: "2026-12-10T00:00:00.000Z", courses: [{ academicYear: 2026, classId: "10", name: "情報" }], reports: [report] },
      studylogDashboardPreferencesV1: { attendanceWatch: { slackWebhookUrl: "https://hooks.slack.com/services/T0/B0/secret" } }
    });
    await page.waitForTimeout(4500);
    assert.deepEqual(Object.keys(await files()).filter((name) => name.endsWith(FILE)), [], "no folder, no file");

    // フォルダーを指定すると、データの変更を待たずに書き出す。
    await page.evaluate(async () => window.StudylogSaveFolder.remember(await (await navigator.storage.getDirectory()).getDirectoryHandle("指定先", { create: true })));
    await waitFor(async () => (await read()).format === "studylog-lab-agent-export", "export after choosing the folder");
    let exported = await read();
    assert.equal(exported.data.studylogBridgeSnapshotV1.reports[0].taskState, "pending");
    assert.ok(!JSON.stringify(exported).includes("secret"), "secrets are not exported");
    assert.equal(exported.index.datasets.find((item) => item.id === "reports").status, "collected");
    assert.ok(exported.extensionVersion, "extension version is recorded");

    // 手動完了にすると、同じファイルを書き直す。
    const key = await page.evaluate((value) => StudylogTaskRules.reportKey(value), report);
    await setLocal({ studylogDashboardPreferencesV1: { manualCompleted: [key] } });
    await waitFor(async () => (await read()).data.studylogBridgeSnapshotV1.reports[0].taskState === "manual-complete", "rewrite after manual completion");
    assert.deepEqual(Object.keys(await files()).filter((name) => name.startsWith("指定先/")), [`指定先/${FILE}`], "one file, overwritten in place");

    // 一時的なキーだけの変更では書き直さない。
    exported = await read();
    await setLocal({ studylogBridgeAutoCollectionLeaseV1: { leaseId: "x", expiresAt: 0 } });
    await page.waitForTimeout(4500);
    assert.equal((await read()).exportedAt, exported.exportedAt, "transient keys do not rewrite");

    console.log("agent export extension smoke test: ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
