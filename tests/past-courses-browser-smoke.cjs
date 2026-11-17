const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const key = "studylogBridgeSnapshotV1";
const at = new Date().toISOString();
const initial = {
  schemaVersion: 1, academicYear: 2026, collectedAt: at, lessonListCollectedAt: at,
  courses: [
    { classId: "10183", name: "今年の科目", academicYear: 2026, attended: 8, absent: 1, totalLessons: 30 },
    { classId: "9000", name: "保存済みの科目", academicYear: 2025, attended: 12, totalLessons: 15 },
    { classId: "9999", name: "一覧から消えた科目", academicYear: 2023 }
  ],
  reports: [
    { classId: "10183", directoryId: "101", title: "今年の課題", status: "未完了", academicYear: 2026 },
    { classId: "8651", directoryId: "8651", title: "昨年度の課題", status: "未完了", academicYear: 2025 },
    { classId: "8651", directoryId: "8651", title: "一昨年度の課題", status: "未完了", academicYear: 2024 }
  ],
  directories: [{ classId: "9999", directoryId: "99", title: "保存済み授業回", academicYear: 2023 }],
  directoryItems: [], visibleTimetable: [], timetableSlots: []
};
const calls = { subjects: 0, reports: 0, directories: [], lessons: [] };
const courseItem = (id, name) => `<div class="list-group-item"><a href="/lms/class/${id}">見る</a><a class="a-mypage-class" href="/portal/lmsinc/sMyPage.php?m=123&c=${id}">${name}</a></div>`;
const group = (year, items) => `<div class="list-group classes classes-student-view"><div>${year}年度</div>${items}</div>`;
const scripts = ["rules/date-rules", "rules/attendance-rules", "rules/attendance-watch-rules", "rules/digest-rules", "rules/task-rules", "rules/auto-sync-rules", "content"];
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://portal.iwasaki.ac.jp");
  const html = (body, code = 200) => { response.writeHead(code, { "Content-Type": "text/html;charset=utf-8" }); response.end(body); };
  if (url.pathname === "/portal/lmsinc/sMyPage.php" || url.pathname === "/lms/class/9000/" || url.pathname === "/lms/") {
    if (request.method === "POST") {
      let body = "";
      for await (const chunk of request) body += chunk;
      const params = new URLSearchParams(body);
      assert.equal(params.get("action"), "glexa_ajax_class_directory_list");
      const id = params.get("class_id");
      calls.directories.push(id);
      return html(`<a class="a-open-contents" directory_id="${id}">0128_第1回</a>`, id === "7000" ? 403 : 200);
    }
    const list = url.pathname.includes("sMyPage") ?
      group(2026, courseItem("10183", "今年の科目") + courseItem("10816", "今年の時間割外科目")) +
      group(2025, courseItem("8651", "昨年のFE") + courseItem("7000", "非公開科目") + courseItem("7777", "日付取得不可科目") + courseItem("9000", "保存済みの科目")) +
      group(2024, courseItem("8651", "一昨年のFE")) : "";
    return html(`<!doctype html><html><head><link rel="stylesheet" href="/content.css"></head><body><input id="select-year" value="2026"><input id="input-current-class-id" value="${url.pathname.includes("9000") ? "9000" : ""}"><div id="div-class-contents"></div>${list}${url.pathname.includes("9000") ? '<a class="a-open-contents" directory_id="9000">0128_第1回</a>' : ""}${scripts.map((name) => `<script src="/${name}.js"></script>`).join("")}</body></html>`);
  }
  if (url.pathname.endsWith("mySubjectStatus.php")) {
    calls.subjects += 1;
    return html('<table><tr><td>後期</td><td><a href="/lms/class/10183/">今年の科目</a></td><td>10/1-3/31</td><td>30</td><td>8</td><td>1</td><td>0</td></tr></table>');
  }
  if (url.pathname.endsWith("myReportStatus.php")) { calls.reports += 1; return html("<table></table>"); }
  if (url.pathname.endsWith("getLessonList.php")) {
    const id = url.searchParams.get("classId");
    calls.lessons.push(id);
    return html(`<a href="/lms/class/${id}/${id}/">0128_第1回</a>`, id === "7777" ? 500 : 200);
  }
  const filename = path.resolve(root, url.pathname.replace(/^\/+/, ""));
  if (!filename.startsWith(`${root}${path.sep}`) || !fs.existsSync(filename) || fs.statSync(filename).isDirectory()) return html("not found", 404);
  response.writeHead(200, { "Content-Type": { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }[path.extname(filename)] || "application/octet-stream" });
  fs.createReadStream(filename).pipe(response);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP portal.iwasaki.ac.jp 127.0.0.1"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(({ initial, key }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(initial));
      window.chrome = {
        storage: {
          local: {
            async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, JSON.parse(localStorage.getItem(key) || "null")])); },
            async set(values) { Object.entries(values).forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value))); }
          },
          onChanged: { addListener() {} }
        },
        runtime: { getURL(file) { return new URL(`/${file}`, location.origin).href; }, async sendMessage() {}, onMessage: { addListener() {} } }
      };
    }, { initial, key });
    const origin = `http://portal.iwasaki.ac.jp:${server.address().port}`;
    const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key);
    await page.goto(`${origin}/portal/lmsinc/sMyPage.php`);
    await page.waitForTimeout(900);
    assert.deepEqual(errors, [], "content script should initialize without errors");
    assert.deepEqual(calls, { subjects: 0, reports: 0, directories: [], lessons: [] }, "opening mypage must not import past courses");
    await page.click("#studylog-bridge-toggle");
    for (let run = 0; run < 2; run++) {
      await page.click('[data-action="collect-past"]');
      await page.waitForFunction(() => document.querySelector("#studylog-bridge-status").textContent.includes("5科目を保存しました"), undefined, { timeout: 10_000 }).catch(async (error) => {
        console.error(await page.locator("#studylog-bridge-status").textContent(), errors, calls);
        throw error;
      });
      assert.match(await page.locator("#studylog-bridge-status").textContent(), /2科目/);
    }
    let saved = await read();
    assert.equal(saved.courses.length, 7, "retries must not duplicate courses or erase saved courses");
    assert.equal(saved.courses.find((course) => course.classId === "10183").attended, 8);
    assert.equal(saved.courses.find((course) => course.classId === "9000").attended, 12);
    assert(!saved.courses.some((course) => course.classId === "10816"), "the current-year acquisition must stay unchanged");
    assert.equal(saved.directories.find((item) => item.classId === "8651" && item.academicYear === 2025).lessonDate, "2026-01-28");
    assert.equal(saved.directories.find((item) => item.classId === "8651" && item.academicYear === 2024).lessonDate, "2025-01-28");
    assert(saved.directories.some((item) => item.classId === "9999"));
    assert.equal(calls.subjects, 0);
    assert.equal(calls.reports, 0);
    await page.click('[data-action="collect"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="collect"]').disabled);
    saved = await read();
    assert.equal(saved.courses.length, 7, "normal collection must retain past courses");
    assert.equal(calls.subjects, 1);
    assert.equal(calls.reports, 1);
    assert.equal(calls.directories.filter((id) => id === "10183").length, 1);

    await page.goto(`${origin}/lms/class/9000/`);
    await page.waitForTimeout(900);
    saved = await read();
    assert(!saved.directories.some((item) => item.classId === "9000" && item.academicYear === 2026), "visiting an old course must not restamp its year");
    assert.equal(await page.locator('[data-action="collect-past"]').count(), 0, "the manual import is only offered on mypage");

    await page.goto(`${origin}/dashboard.html?view=courses&now=2026-10-05T10:00:00`);
    await page.waitForSelector('[data-academic-year="2026"]');
    assert.equal(await page.locator('[data-academic-year="2026"] [data-course-open]').count(), 1);
    assert.equal(await page.locator('[data-academic-year="2025"] [data-course-open]').count(), 4);
    await page.click('[data-academic-year="2025"] > summary');
    assert.match(await page.locator('[data-course-year="2025"][data-course-open="8651"]').textContent(), /未取得/);
    await page.click('[data-course-year="2025"][data-course-open="8651"]');
    assert.match(await page.locator("#course-dialog-heading").textContent(), /2025年度/);
    assert.match(await page.locator("#course-dialog-body").textContent(), /1\/28\(水\)/);
    assert(!((await page.locator("#course-dialog-body").textContent()).includes("一昨年度の課題")), "another year's reports must stay out of the dialog");
    await page.locator("#course-dialog").evaluate((dialog) => dialog.close());
    await page.click('[data-academic-year="2024"] > summary');
    await page.click('[data-course-year="2024"][data-course-open="8651"]');
    assert.match(await page.locator("#course-dialog-heading").textContent(), /2024年度/);
    assert.match(await page.locator("#course-dialog-body").textContent(), /1\/28\(火\)/);
    await page.locator("#course-dialog").evaluate((dialog) => dialog.close());
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    assert(await page.locator('[data-academic-year="2026"] > h2').isVisible());
    await page.screenshot({ path: path.join(require("node:os").tmpdir(), "studylog-past-courses.png"), fullPage: true });
    await page.click('[data-view="attendance"]');
    await page.click('[data-toggle-archives="attendance"]');
    assert.match(await page.locator(".attendance-table").textContent(), /2025年度/);
    assert.match(await page.locator(".attendance-table").textContent(), /2024年度/);
    assert.equal(await page.locator('tr[data-course-year="2025"][data-course-open="8651"] td').nth(1).textContent(), "未取得");
    assert.deepEqual(errors, []);
    console.log("past courses browser smoke test: ok");
  } finally { await browser.close(); server.close(); }
})().catch((error) => { console.error(error); server.close(); process.exitCode = 1; });
