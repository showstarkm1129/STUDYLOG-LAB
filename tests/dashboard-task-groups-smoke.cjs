const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const dependencyRoot = process.argv[2];
const { chromium } = require(dependencyRoot ? path.join(dependencyRoot, "playwright") : "playwright");
const root = process.cwd();
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
const report = (classId, directoryId, title, status, kind, scheduledAt) => ({ classId, directoryId, title, status, kind, ...(scheduledAt ? { scheduledAt } : {}), href: `/lms/class/${classId}/${directoryId}/` });
const notRequiredExample = report("1002", "d3", "課題27 SSL 提出先", "未完了", "課題");
const snapshot = {
  schemaVersion: 3,
  academicYear: 2026,
  collectedAt: "2026-07-30T08:30:00+09:00",
  courses: [
    { classId: "1001", name: "Webアプリ基礎", totalLessons: 15, attended: 8, absent: 1, publicAbsent: 0, period: "2026/04/01 - 2026/09/30", term: "前期" },
    { classId: "1002", name: "データベース設計", totalLessons: 15, attended: 7, absent: 2, publicAbsent: 1, period: "2026/04/01 - 2026/09/30", term: "前期" }
  ],
  reports: [
    report("1001", "d1", "過去の実施日", "未提出", "レポート", "2026-07-29"),
    report("1001", "d1", "今日の実施日", "未完了", "クイズ", "2026-07-30"),
    report("1002", "d2", "明日の実施日", "未提出", "レポート", "2026-07-31"),
    report("1002", "d2", "5日後の実施日", "未回答", "クイズ", "2026-08-04"),
    report("1001", "d1", "来月の実施日", "未提出", "レポート", "2026-08-20"),
    report("1002", "d2", "授業日だけの宿題", "未完了", "課題"),
    report("1002", "d9", "日付なしの課題", "未完了", "課題"),
    notRequiredExample,
    report("1002", "d4", "課題28 SSL 提出先", "未完了", "課題")
  ],
  directories: [
    { classId: "1001", directoryId: "d1", title: "第8回", lessonDate: "2026-07-30" },
    { classId: "1002", directoryId: "d2", title: "第7回", lessonDate: "2026-07-27" },
    { classId: "1002", directoryId: "d3", title: "第9回", lessonDate: "2026-08-10" },
    { classId: "1002", directoryId: "d4", title: "第10回", lessonDate: "2026-08-17" }
  ],
  timetableSlots: [
    { classId: "1001", courseName: "Webアプリ基礎", date: "2026-07-30", period: 1, room: "201" },
    { classId: "1002", courseName: "データベース設計", date: "2026-07-30", period: 3, room: "205" }
  ]
};
const notRequiredKey = [notRequiredExample.classId, notRequiredExample.directoryId, notRequiredExample.kind, notRequiredExample.title.normalize("NFKC").toLowerCase(), notRequiredExample.href].join("::");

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
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  page.on("dialog", (dialog) => dialog.accept());
  await page.addInitScript(({ data, key }) => {
    localStorage.setItem("studylogBridgeSnapshotV1", JSON.stringify(data));
    if (!localStorage.getItem("studylogDashboardPreferencesV1")) localStorage.setItem("studylogDashboardPreferencesV1", JSON.stringify({ notRequired: [key] }));
  }, { data: snapshot, key: notRequiredKey });
  const url = `http://127.0.0.1:${server.address().port}/dashboard.html?now=2026-07-30T08:30:00`;
  await page.goto(url, { waitUntil: "networkidle" });

  // 「対応不要の可能性」があれば開いた直後に確認する。対象外の切り替えで行は動かず、閉じたら聞き直さない。
  const review = page.locator("#not-required-review-dialog[open]");
  const reviewConfirm = page.locator("#not-required-review-confirm");
  assert.deepEqual(await review.locator(".review-row strong").allTextContents(), ["課題28 SSL 提出先"]);
  assert.equal(await reviewConfirm.textContent(), "1件を対応不要にする");
  await review.locator(".review-row .row-main").click();
  assert.match(await review.locator(".review-row").innerText(), /対象外[\s\S]*対象に戻す/);
  assert.equal(await reviewConfirm.isDisabled(), true, "nothing selected cannot be confirmed");
  await review.locator(".review-row .task-check").click();
  assert.equal(await reviewConfirm.textContent(), "1件を対応不要にする");
  await review.getByRole("button", { name: "今は対応不要にしない" }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("studylogDashboardPreferencesV1")).notRequiredSkipped?.length === 1);
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await review.count(), 0, "a closed confirmation is not repeated");

  // ホームの候補も、押した行はその場に残る。
  const candidates = page.locator("[data-dashboard-card='next-candidates'] .candidate-task-row");
  const before = await candidates.locator("strong").allTextContents();
  await candidates.first().locator(".task-check").click();
  await page.locator("[data-dashboard-card='next-candidates'] .candidate-task-row.is-manual").waitFor();
  assert.deepEqual(await candidates.locator("strong").allTextContents(), before, "the checked row stays on the home card");
  await candidates.first().locator(".task-check").click();
  await page.locator("[data-dashboard-card='next-candidates'] .candidate-task-row.is-manual").waitFor({ state: "detached" });

  // ホームの候補は今日 → 最近過ぎたもの → 近い未来の順。
  const homeTitles = await page.locator("[data-dashboard-card='next-candidates'] .candidate-task-row strong").allTextContents();
  assert.deepEqual(homeTitles.slice(0, 3), ["今日の実施日", "過去の実施日", "授業日だけの宿題"], `home candidates: ${homeTitles.join(" > ")}`);

  const openTasks = async () => {
    await page.click('[data-view="tasks"]');
    await page.waitForSelector(".task-group");
  };
  const groups = () => page.locator(".task-group").evaluateAll((items) => items.map((item) => ({
    id: item.dataset.taskGroup,
    label: item.querySelector("summary strong").textContent,
    open: item.open,
    titles: [...item.querySelectorAll(".row-main strong")].map((node) => node.textContent)
  })));
  await openTasks();

  const appText = await page.locator("#app-view").innerText();
  assert.doesNotMatch(appText, /優先度/, "the score-based priority must be gone");
  assert.equal(await page.locator(".page-header p, .page-header .eyebrow").count(), 0, "the page header shows only the title");

  let current = await groups();
  assert.deepEqual(current.map((group) => group.label), ["日付を過ぎた項目", "今日", "明日", "7日以内", "8日以降", "日付なし"]);
  assert.deepEqual(current[0].titles, ["授業日だけの宿題", "過去の実施日"], "ascending order starts from the oldest date");
  assert.equal(current.find((group) => group.label === "8日以降").open, false, "far-future items start collapsed");
  assert(current.find((group) => group.label === "8日以降").titles.includes("課題28 SSL 提出先"), "lesson dates are used when there is no 実施日");
  const lessonOnly = page.locator(".task-row", { hasText: "授業日だけの宿題" });
  assert.match(await lessonOnly.innerText(), /授業日 7\/27/);
  assert.equal(await lessonOnly.locator(".task-date.is-lesson-date").count(), 1);
  assert.match(await lessonOnly.innerText(), /3日経過/);
  assert.match(await page.locator(".task-row", { hasText: "明日の実施日" }).innerText(), /あと1日/);
  assert.equal(await page.locator(".task-row", { hasText: "課題27 SSL 提出先" }).count(), 0, "not-required items stay hidden");
  assert.match(await page.locator(".task-row", { hasText: "課題28 SSL 提出先" }).textContent(), /対応不要の可能性/, "similar items keep the hint for a human decision");

  await page.click('[data-task-view-order="desc"]');
  current = await groups();
  assert.deepEqual(current.map((group) => group.label), ["8日以降", "7日以内", "明日", "今日", "日付を過ぎた項目", "日付なし"], "descending keeps 日付なし last");
  assert.deepEqual(current.find((group) => group.label === "日付を過ぎた項目").titles, ["過去の実施日", "授業日だけの宿題"]);

  await page.locator('.task-group[data-task-group="date:later"] > summary').click();
  await page.waitForTimeout(150);
  await page.reload({ waitUntil: "networkidle" });
  await openTasks();
  current = await groups();
  assert.equal(current[0].label, "8日以降", "the sort order is remembered");
  assert.equal(current[0].open, true, "the opened state of a group is remembered");

  await page.click('[data-task-view-group="course"]');
  current = await groups();
  assert.deepEqual(current.map((group) => group.label), ["Webアプリ基礎", "データベース設計"], "courses are ordered by name, not by how many items they have");
  assert.match(await page.locator('.task-group[data-task-group="course:1002"] summary').innerText(), /経過1・明日1/);

  await page.selectOption('[data-task-view-select="course"]', "1001");
  current = await groups();
  assert.deepEqual(current.map((group) => group.label), ["Webアプリ基礎"]);
  assert.match(await page.locator(".task-view-note").innerText(), /3 \/ 8件/);
  await page.selectOption('[data-task-view-select="kind"]', "レポート");
  assert.deepEqual((await groups())[0].titles.sort(), ["過去の実施日", "来月の実施日"].sort());
  await page.click("[data-task-view-reset]");
  assert.equal(await page.locator(".task-view-note").count(), 0);

  await page.click('[data-task-view-group="date"]');
  await page.click('[data-task-view-order="asc"]');
  await page.click('[data-bulk-manual="date:overdue"]');
  const overdue = page.locator('.task-group[data-task-group="date:overdue"]');
  await overdue.locator(".task-row.is-manual").first().waitFor();
  assert.equal(await overdue.locator(".task-row.is-manual").count(), 2, "completed rows stay until the page changes");
  assert.equal(await overdue.locator(".task-group-count").textContent(), "0件");
  assert.match(await page.locator('[data-task-filter="manual"]').textContent(), /手動完了 2/);
  await overdue.locator(".task-check").first().click();
  await page.waitForFunction(() => document.querySelector('[data-task-group="date:overdue"] .task-group-count').textContent === "1件");
  await overdue.locator(".task-check").first().click();
  await page.waitForFunction(() => document.querySelector('[data-task-group="date:overdue"] .task-group-count').textContent === "0件");
  await page.click('[data-task-filter="manual"]');
  assert.deepEqual((await groups()).flatMap((group) => group.titles).sort(), ["授業日だけの宿題", "過去の実施日"].sort(), "bulk completion moves a whole group");
  await page.click('[data-task-filter="pending"]');
  assert.equal(await overdue.count(), 0, "rows leave the list after switching tabs");

  // 一括ボタンも同じ確認を通り、対応不要にした行はその場に残る。
  const similar = page.locator("#app-view .task-row", { hasText: "課題28 SSL 提出先" });
  await page.click("[data-mark-possible-not-required]");
  await reviewConfirm.click();
  await similar.locator(".not-required-pill").waitFor();
  assert.equal(await review.count(), 0);
  await similar.locator("[data-not-required-toggle]").click();
  await similar.locator(".not-required-pill").waitFor({ state: "detached" });
  assert.equal(await review.count(), 0, "an item the user restored is not asked again");

  // 対応不要を押すと、似た項目をその場で確認する。
  await page.click('[data-task-filter="not-required"]');
  const source = page.locator("#app-view .task-row", { hasText: "課題27 SSL 提出先" });
  await source.locator("[data-not-required-toggle]").click();
  await source.locator(".not-required-pill").waitFor({ state: "detached" });
  assert.equal(await source.count(), 1, "a restored row stays in the not-required list");
  assert.equal(await review.count(), 0);
  await page.evaluate(() => {
    const prefs = JSON.parse(localStorage.getItem("studylogDashboardPreferencesV1"));
    localStorage.setItem("studylogDashboardPreferencesV1", JSON.stringify({ ...prefs, notRequiredExcluded: [], notRequiredSkipped: [] }));
  });
  await page.reload({ waitUntil: "networkidle" });
  await openTasks();
  await page.click('[data-task-filter="pending"]');
  await source.locator("[data-not-required-toggle]").click();
  await review.waitFor();
  assert.deepEqual(await review.locator(".review-row strong").allTextContents(), ["課題28 SSL 提出先"]);
  await page.keyboard.press("Escape");
  await review.waitFor({ state: "detached" });
  assert.equal(await source.locator(".not-required-pill").count(), 1, "the dismissed row stays in the pending list");

  // 行を操作して描き直しても、一覧のスクロール位置はそのまま。タブを替えた時は先頭から。
  await page.click('[data-task-filter="pending"]');
  // 見本の件数では一覧が短いので、高さを絞ってスクロールできるようにする。
  await page.addStyleTag({ content: ".widget-task-scroll { flex: none; height: 200px; }" });
  const list = page.locator(".widget-task-scroll");
  const scrollTop = () => list.evaluate((element) => element.scrollTop);
  await list.evaluate((element) => element.querySelectorAll("details").forEach((item) => { item.open = true; }));
  await list.evaluate((element) => { element.scrollTop = 50; });
  assert.equal(await scrollTop(), 50, "the task list must be scrollable for this check");
  const pendingCount = await list.locator("[data-manual-toggle]").count();
  // click() だと Playwright がボタンまでスクロールするため、イベントだけを送る。
  await list.locator("[data-manual-toggle]").last().dispatchEvent("click");
  await page.waitForFunction((count) => document.querySelectorAll(".widget-task-scroll [data-manual-toggle]").length < count, pendingCount);
  assert.equal(await scrollTop(), 50, "completing a task must keep the scroll position");
  await page.locator('[data-task-view-order="desc"]').dispatchEvent("click");
  assert.equal(await scrollTop(), 50, "changing the order must keep the scroll position");
  await page.click('[data-task-filter="manual"]');
  assert.equal(await scrollTop(), 0, "another tab starts from the top");

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join("\n")}`);
  console.log("dashboard task groups smoke test: ok");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  server.close();
});
