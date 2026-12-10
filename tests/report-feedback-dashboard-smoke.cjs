const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("@playwright/test");

// 返信タブ: 課題一覧と同じ行・区切りで表示し、チェックで既読・未読を手動で切り替えられること。
const courses = [{ classId: "1", name: "Linux I", totalLessons: 30, attended: 10, absent: 0 }, { classId: "2", name: "Java基礎", totalLessons: 30, attended: 10, absent: 0 }];
const snapshot = {
  schemaVersion: 3, collectedAt: "2026-11-10T08:00:00+09:00", academicYear: 2026, courses,
  reports: [
    { classId: "1", directoryId: "11", title: "課題01", status: "提出済 (100点)", kind: "レポート", href: "/lms/class/1/11/", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "課題02", status: "提出済 (80点)", kind: "レポート", href: "/lms/class/1/12/", academicYear: 2026 },
    { classId: "1", directoryId: "13", title: "課題03", status: "提出済 (未採点)", kind: "レポート", href: "/lms/class/1/13/", academicYear: 2026 },
    { classId: "2", directoryId: "21", title: "Java課題", status: "提出済 (90点)", kind: "レポート", href: "/lms/class/2/21/", academicYear: 2026 }
  ],
  directories: [], timetableSlots: []
};
const item = (key, title, extra) => ({ key, classId: "1", title, resultId: key, score: 100, comment: "確認しました。\n次回も頑張ってください。", evaluatedAt: "2026-11-09T03:00:00.000Z", changedAt: "2026-11-09T03:00:00.000Z", checkedAt: "2026-11-10T00:00:00.000Z", submissionCount: 1, ...extra });
const store = {
  version: 1, initializedAt: "2026-11-01T00:00:00.000Z", baselineKeys: ["old"],
  items: {
    new: item("new", "課題02", { change: "new", signature: "a", score: 80 }),
    old: item("old", "課題01", { change: "baseline", signature: "b", baselineSignature: "b", comment: "" }),
    java: item("java", "Java課題", { classId: "2", change: "new", signature: "j", score: 90, changedAt: "2026-11-01T03:00:00.000Z" })
  },
  lastVisit: { at: "2026-11-10T00:00:00.000Z", remaining: 0 }
};

const server = http.createServer((req, res) => {
  const file = path.join(process.cwd(), new URL(req.url, "http://localhost").pathname);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(({ snapshot, store }) => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "1");
      localStorage.setItem("studylogBridgeSnapshotV1", JSON.stringify(snapshot));
      localStorage.setItem("studylogReportFeedbackV1", JSON.stringify(store));
    }, { snapshot, store });
    await page.goto(`http://127.0.0.1:${server.address().port}/dashboard.html?view=tasks&now=2026-11-10T08:00:00`);
    await page.click('[data-task-filter="feedback"]');
    // 科目で絞り込む（絞り込みは課題ページの全項目で共通）。
    await page.selectOption('[data-task-view-select="course"]', "1");
    const inbox = page.locator('[data-dashboard-card="pending-overview"]');
    const groups = async () => inbox.locator("details.task-group").evaluateAll((nodes) => nodes.map((node) => `${node.dataset.taskGroup}:${node.querySelectorAll(".task-row").length}`));
    assert.deepEqual(await groups(), ["feedback:unread:1", "feedback:read:1", "feedback:waiting:1"]);
    assert.equal(await inbox.locator("details.task-group[open]").count(), 1, "only the unread group starts open");

    // 課題一覧と同じ行の形（チェック・種類・本文・状態・操作）。
    const unreadRow = inbox.locator('[data-task-group="feedback:unread"] .task-row');
    assert.deepEqual(await unreadRow.evaluate((row) => [...row.children].map((child) => child.className)), ["task-check", "task-badges", "row-main", "completion-state", "task-actions"]);
    assert.match(await unreadRow.innerText(), /確認しました。\n次回も頑張ってください。/);
    // 区切り名と重なる「未読・既読」の小さな文字と、返信と関係しないクイズの一括保存は出さない。
    assert.equal(await unreadRow.locator(".completion-state small").count(), 0);
    assert.equal(await inbox.locator("[data-quiz-bulk-export]").count(), 0, "the quiz export belongs to the task lists, not to replies");
    assert.equal(await page.locator('[data-task-filter="feedback"]').innerText(), "返信 2", "the tab count stays unfiltered");
    assert.match(await inbox.locator(".task-view-note").innerText(), /^3 \/ 4件を表示中/);

    // チェックで既読にする。押した行はタブを切り替えるまで同じ区切り・同じ位置に残し（押し出さない）、件数はすぐに変わる。
    await unreadRow.locator('[data-feedback-toggle="new"]').click();
    assert.deepEqual(await groups(), ["feedback:unread:1", "feedback:read:1", "feedback:waiting:1"]);
    assert.equal(await inbox.locator('[data-feedback-toggle="new"]').getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator('[data-task-filter="feedback"]').innerText(), "返信 1");

    // 初回からあって自動で既読になっている返信も、チェックを外せば未読に戻せる。
    await inbox.locator('[data-task-group="feedback:read"] > summary').click();
    await inbox.locator('[data-feedback-toggle="old"]').click();
    await inbox.locator('[data-feedback-toggle="new"]').click();
    assert.deepEqual(await groups(), ["feedback:unread:1", "feedback:read:1", "feedback:waiting:1"]);
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("studylogReportFeedbackReadV1")));
    assert.deepEqual(saved, { new: { state: "unread", signature: "a" }, old: { state: "unread", signature: "b" } });

    // 見出しの「すべて既読にする」は区切りを開閉させずに、表示中の科目の未読だけをまとめて既読にする。
    await inbox.locator("[data-feedback-read-all]").click();
    assert.equal(await page.locator('[data-task-filter="feedback"]').innerText(), "返信 1", "another course's unread reply stays unread");
    // タブを切り替えて戻ると、既読の区切りへまとまる。
    await page.click('[data-task-filter="pending"]');
    await page.click('[data-task-filter="feedback"]');
    assert.deepEqual(await groups(), ["feedback:read:2", "feedback:waiting:1"]);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("studylogDashboardPreferencesV1")).taskView.course), "1", "the reply tab shares the task list filter");
    await page.click('[data-task-filter="pending"]');
    assert.equal(await page.locator('[data-task-view-select="course"]').inputValue(), "1", "the same course filter is kept on the other tabs");

    // 再読み込み後も手動の印と絞り込みが残る。解除すると全科目に戻る。
    await page.reload();
    await page.click('[data-task-filter="feedback"]');
    assert.deepEqual(await groups(), ["feedback:read:2", "feedback:waiting:1"]);
    await inbox.locator("[data-task-view-reset]").click();
    assert.deepEqual(await groups(), ["feedback:unread:1", "feedback:read:2", "feedback:waiting:1"]);
    assert.match(await inbox.locator(".task-view-note").innerText(), /^11\/10/);
    assert.deepEqual(errors, []);
    console.log("report feedback dashboard smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  server.close();
});
