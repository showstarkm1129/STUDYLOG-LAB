const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("@playwright/test");

// 課題ページの「授業回」: 絞り込まずに授業回ごとの状況を並べ、最初は科目別。絞り込みは全項目で共通、区切り方は項目ごと。
// 授業回の「資料を保存」と、複数の回のチェックから、一括保存の「配布物」の画面を全選択の状態で開けること。
const root = path.resolve(__dirname, "..");
const courses = [{ classId: "1", name: "Linux I", period: "2026/10/01〜2027/01/31" }, { classId: "2", name: "Java基礎", period: "2026/10/01〜2027/01/31" }];
const snapshot = {
  schemaVersion: 3, collectedAt: "2026-11-10T08:00:00+09:00", academicYear: 2026, courses,
  directories: [
    { classId: "1", directoryId: "11", title: "第1回 ガイダンス", lessonNumber: 1, lessonDate: "2026-10-01", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "第2回 シェル", lessonNumber: 2, lessonDate: "2026-10-08", academicYear: 2026 },
    { classId: "2", directoryId: "21", title: "第1回 変数", lessonNumber: 1, lessonDate: "2026-11-12", academicYear: 2026 }
  ],
  reports: [
    { classId: "1", directoryId: "11", title: "課題01", status: "提出済 (100点)", kind: "レポート", href: "/lms/class/1/11/", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "課題02", status: "未提出", kind: "レポート", href: "/lms/class/1/12/", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "小テスト02", status: "受験済", kind: "テスト", href: "/lms/class/1/12/", academicYear: 2026 },
    { classId: "2", directoryId: "21", title: "Java課題", status: "未提出", kind: "レポート", href: "/lms/class/2/21/", academicYear: 2026 }
  ],
  timetableSlots: []
};
const materials = (id) => `<div id="div-class-contents"><a href="/lms/file/${id}/a" download="資料${id}.pdf">資料${id}</a><a href="/lms/file/${id}/b" download="演習${id}.pdf">演習${id}</a></div>`;

const server = http.createServer((req, res) => {
  const file = path.join(root, new URL(req.url, "http://localhost").pathname);
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    const materialRequests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("https://portal.iwasaki.ac.jp/**", async (route) => {
      const body = new URLSearchParams(route.request().postData() || "");
      materialRequests.push(`${body.get("class_id")}:${body.get("directory_id")}`);
      await route.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": route.request().headers().origin || "*", "Access-Control-Allow-Credentials": "true", "Content-Type": "text/html" }, body: materials(body.get("directory_id")) });
    });
    await page.addInitScript((snapshot) => {
      const data = { studylogBridgeSnapshotV1: snapshot };
      const pick = (keys) => keys === null ? { ...data } : Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, data[key]]));
      window.__messages = [];
      window.chrome = {
        storage: { local: { async get(keys) { return pick(keys); }, async set(values) { Object.assign(data, values); }, async remove() {} } },
        runtime: { async sendMessage(message) { window.__messages.push(message); return { ok: true, id: window.__messages.length }; }, getURL: (name) => name }
      };
    }, snapshot);
    await page.goto(`http://127.0.0.1:${server.address().port}/dashboard.html?view=tasks&now=2026-11-10T08:00:00`);
    const inbox = page.locator('[data-dashboard-card="pending-overview"]');

    // 左端に「授業回」がある。既定の表示は今まで通り「未対応」。
    const tabs = await inbox.locator(".filter-bar [data-task-filter]").evaluateAll((nodes) => nodes.map((node) => node.dataset.taskFilter));
    assert.deepEqual(tabs, ["lessons", "pending", "manual", "not-required", "feedback"]);
    assert.match(await inbox.locator('[data-task-filter="pending"]').getAttribute("class"), /is-active/);
    assert.equal(await inbox.locator('[data-task-filter="lessons"]').innerText(), "授業回 3");

    await inbox.locator('[data-task-filter="lessons"]').click();
    assert.equal(await inbox.locator('[data-task-view-group="course"]').getAttribute("aria-pressed"), "true", "lessons start grouped by course");
    const groups = async () => inbox.locator("details.task-group").evaluateAll((nodes) => nodes.map((node) => `${node.dataset.taskGroup}:${node.querySelectorAll(".lesson-row").length}`));
    assert.deepEqual(await groups(), ["lesson-course:2:1", "lesson-course:1:2"]);
    const linuxRows = inbox.locator('[data-task-group="lesson-course:1"] .lesson-row');
    assert.match(await linuxRows.nth(1).innerText(), /第2回 シェル[\s\S]*課題02[\s\S]*未提出[\s\S]*小テスト02[\s\S]*受験済[\s\S]*未対応 1件/, "a lesson lists all its tasks with their status");
    assert.match(await linuxRows.nth(0).innerText(), /1件 整理済み/);

    // 区切り方は項目ごと。授業回で日付別にしても未対応の区切り方は変わらない。
    await inbox.locator('[data-task-view-group="date"]').click();
    assert.deepEqual(await groups(), ["lesson-date:overdue:2", "lesson-date:week:1"]);
    await inbox.locator('[data-task-filter="pending"]').click();
    assert.equal(await inbox.locator('[data-task-view-group="date"]').getAttribute("aria-pressed"), "true");
    await inbox.locator('[data-task-view-group="course"]').click();
    await inbox.locator('[data-task-filter="lessons"]').click();
    assert.equal(await inbox.locator('[data-task-view-group="date"]').getAttribute("aria-pressed"), "true", "the lessons tab keeps its own grouping");
    await inbox.locator('[data-task-view-group="course"]').click();

    // 絞り込みは全項目で共通。
    await inbox.locator('[data-task-view-select="course"]').selectOption("1");
    assert.deepEqual(await groups(), ["lesson-course:1:2"]);
    await inbox.locator('[data-task-filter="pending"]').click();
    assert.equal(await inbox.locator('[data-task-view-select="course"]').inputValue(), "1");
    assert.equal(await inbox.locator(".task-row").count(), 1, "the pending tab uses the same course filter");
    await inbox.locator('[data-task-filter="feedback"]').click();
    assert.equal(await inbox.locator('[data-task-view-select="course"]').inputValue(), "1", "the reply tab uses the same filter bar");
    await inbox.locator('[data-task-filter="lessons"]').click();
    await inbox.locator('[data-task-view-select="kind"]').selectOption("テスト");
    assert.deepEqual(await groups(), ["lesson-course:1:1"], "a kind filter keeps only lessons with a matching task");
    await inbox.locator("[data-task-view-reset]").click();
    assert.deepEqual(await groups(), ["lesson-course:2:1", "lesson-course:1:2"]);
    const statuses = await inbox.locator('[data-task-view-select="status"] option').evaluateAll((nodes) => nodes.map((node) => node.value).filter(Boolean).sort());
    assert.deepEqual(statuses, ["受験済", "提出済", "未提出"].sort(), "scores do not make separate status choices");
    await inbox.locator('[data-task-view-select="status"]').selectOption("提出済");
    assert.deepEqual(await groups(), ["lesson-course:1:1"], "a status filter matches scored items");
    await inbox.locator("[data-task-view-reset]").click();

    // 1回分の「資料を保存」: 配布物の画面がその回の全ファイルを選んだ状態で開く。
    await inbox.locator('[data-lesson-save="1:12"]').click();
    const dialog = page.locator("#studylog-bulk-download");
    await page.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-count]")?.textContent === "2 / 2件を選択");
    assert.equal(await dialog.locator('[aria-current="step"]').getAttribute("data-step"), "3", "the dialog opens on the materials step");
    assert.equal(await dialog.locator("[data-step]:visible").count(), 2, "date/course/round steps are hidden");
    assert.deepEqual(materialRequests, ["1:12"]);
    assert.match(await dialog.locator("[data-items]").innerText(), /2026\/10\/8[\s\S]*Linux I/);
    await dialog.locator("[data-forward]").click();
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => window.__messages.filter((message) => message.type === "studylog-bridge:download").length === 2);
    const saved = await page.evaluate(() => window.__messages.filter((message) => message.type === "studylog-bridge:download").map((message) => message.url));
    assert.deepEqual(saved, ["https://portal.iwasaki.ac.jp/lms/file/12/a", "https://portal.iwasaki.ac.jp/lms/file/12/b"], "links resolve against the portal, not the extension page");
    await dialog.locator("[data-close]").click();

    // 複数の回にチェック → まとめて保存。
    materialRequests.length = 0;
    await inbox.locator('[data-lesson-select="1:11"]').check();
    await inbox.locator('[data-lesson-select="2:21"]').check();
    assert.match(await inbox.locator(".lesson-save-bar").innerText(), /2回を選択中/);
    await inbox.locator("[data-lesson-save-selected]").click();
    await page.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-count]")?.textContent === "4 / 4件を選択");
    assert.deepEqual(materialRequests.sort(), ["1:11", "2:21"]);
    assert.match(await dialog.locator("#studylog-download-title").innerText(), /選択した2回の配布物を保存/);
    await dialog.locator("[data-close]").click();

    // 行の左半分は手動完了、右半分は保存する回の選択。カーソルを合わせた側が強調される。
    await inbox.locator("[data-lesson-clear]").click();
    const clickHalf = async (row, half) => {
      const box = await row.boundingBox();
      await page.mouse.click(box.x + box.width * (half === "left" ? 0.3 : 0.7), box.y + 4);
    };
    const hoverHalf = async (row, half) => {
      const box = await row.boundingBox();
      await page.mouse.move(box.x + box.width * (half === "left" ? 0.3 : 0.7), box.y + 4);
      return row.getAttribute("data-hover-half");
    };
    const shell = () => inbox.locator('.lesson-row[data-lesson-key="1:12"]');
    assert.equal(await hoverHalf(shell(), "left"), "left");
    assert.equal(await hoverHalf(shell(), "right"), "right");
    await clickHalf(shell(), "right");
    assert(await inbox.locator('[data-lesson-select="1:12"]').isChecked(), "the right half selects the lesson for download");
    await clickHalf(shell(), "right");
    assert(!(await inbox.locator('[data-lesson-select="1:12"]').isChecked()), "the right half toggles the selection off");
    await clickHalf(shell(), "left");
    assert.match(await shell().innerText(), /2件 整理済み/, "the left half of a lesson marks its pending tasks as manually complete");
    assert.match(await shell().innerText(), /手動で完了/);
    await clickHalf(shell(), "left");
    assert.match(await shell().innerText(), /未対応 1件/, "clicking the left half again undoes it");
    // 保存ボタンはダウンロードアイコンだけ。
    assert.equal((await inbox.locator('[data-lesson-save="1:12"]').innerText()).trim(), "");
    assert.equal(await inbox.locator('[data-lesson-save="1:12"] svg').count(), 1);

    // 未対応の行も同じ: 左半分で手動完了、右半分でその課題の回を選ぶ。保存の操作は返信以外の項目に出る。
    await inbox.locator('[data-task-filter="pending"]').click();
    const javaRow = inbox.locator('.task-row[data-split-right="2:21"]');
    assert.equal(await javaRow.locator('[data-lesson-save="2:21"] svg').count(), 1, "pending rows have the download icon");
    await clickHalf(javaRow, "right");
    assert.match(await inbox.locator(".lesson-save-bar").innerText(), /1回を選択中/);
    await clickHalf(javaRow, "left");
    await inbox.locator('[data-task-filter="manual"]').click();
    assert.equal(await inbox.locator('[data-manual-toggle]').count(), 1, "the left half of a task row marks it manually complete");
    assert.equal(await inbox.locator("[data-lesson-save]").count(), 1, "manual rows have the download icon");
    await inbox.locator('[data-task-filter="feedback"]').click();
    assert.equal(await inbox.locator("[data-lesson-save], .lesson-save-bar, [data-split-row]").count(), 0, "replies have no download controls");
    await inbox.locator('[data-task-filter="manual"]').click();
    await clickHalf(inbox.locator(".task-row").first(), "left");
    await inbox.locator('[data-task-filter="lessons"]').click();
    await inbox.locator("[data-lesson-clear]").click();

    // 区切りの見出しからまとめて選び、解除できる。
    await inbox.locator('[data-lesson-select-group="lesson-course:1"]').click();
    assert.match(await inbox.locator(".lesson-save-bar").innerText(), /2回を選択中/);
    assert.equal(await inbox.locator('[data-task-group="lesson-course:1"]').evaluate((node) => node.open), true, "the select button does not collapse the group");

    // 狭い画面でも保存ボタンが残る。
    await page.setViewportSize({ width: 390, height: 900 });
    assert(await inbox.locator('[data-lesson-save="1:12"]').isVisible(), "save stays visible on a narrow screen");
    await inbox.locator('[data-task-filter="pending"]').click();
    assert(await inbox.locator('[data-lesson-save="2:21"]').isVisible(), "the pending row icon stays visible on a narrow screen");
    await inbox.locator('[data-task-filter="lessons"]').click();
    // ページ全体の横はみ出しは課題ページの既存の問題なので、ここでは授業回の行がカードの中に収まることだけを見る。
    const overflow = await inbox.evaluate((card) => Math.max(...[...card.querySelectorAll(".lesson-row")].map((row) => row.scrollWidth - row.clientWidth)));
    assert(overflow <= 1, `lesson rows fit their width (${overflow}px)`);

    assert.deepEqual(errors, []);
    console.log("dashboard lessons smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
