const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const key = "studylogBridgeSnapshotV1";
const stateKey = "studylogBridgeAutoCollectV1";
const at = new Date().toISOString();
// 「取得して保存」が保存済みの授業日・科目を消さず、新しい授業回だけ追加することを確かめる。
const initial = {
  schemaVersion: 1, academicYear: 2026, collectedAt: at, lessonListCollectedAt: at,
  courses: [
    { classId: "10183", name: "Java", academicYear: 2026, attended: 3 },
    { classId: "10200", name: "読めない科目", academicYear: 2026 },
    { classId: "10300", name: "一覧から消えた科目", academicYear: 2026, attended: 9 }
  ],
  reports: [{ classId: "10183", directoryId: "501", kind: "課題", title: "第1回課題", status: "未完了", academicYear: 2026 }],
  directories: [
    { classId: "10183", directoryId: "501", title: "第1回", lessonDate: "2026-04-08", dateSource: "getLessonList", academicYear: 2026 },
    { classId: "10200", directoryId: "601", title: "第1回", lessonDate: "2026-04-09", dateSource: "getLessonList", academicYear: 2026 }
  ],
  directoryItems: [], visibleTimetable: [],
  timetableSlots: [{ classId: "10400", directoryId: "701", date: "2026-04-06", period: 1, courseName: "時間割だけの科目" }]
};
const calls = { directories: [], lessons: [] };
const scripts = ["rules/date-rules", "rules/attendance-rules", "rules/attendance-watch-rules", "rules/digest-rules", "rules/task-rules", "rules/auto-sync-rules", "content"];
const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://portal.iwasaki.ac.jp");
  const html = (body, code = 200) => { response.writeHead(code, { "Content-Type": "text/html;charset=utf-8" }); response.end(body); };
  if (url.pathname === "/lms/" && request.method === "POST") {
    let body = "";
    for await (const chunk of request) body += chunk;
    const id = new URLSearchParams(body).get("class_id");
    calls.directories.push(id);
    if (id === "10200") return html("forbidden", 403);
    if (id === "10183") return html('<a class="a-open-contents" directory_id="501">第1回</a><a class="a-open-contents" directory_id="502">第2回</a>');
    return html(`<a class="a-open-contents" directory_id="${id}1">第1回</a>`);
  }
  if (url.pathname === "/lms/") {
    return html(`<!doctype html><html><head><link rel="stylesheet" href="/content.css"></head><body><input id="select-year" value="2026"><div id="div-class-contents"></div>${scripts.map((name) => `<script src="/${name}.js"></script>`).join("")}</body></html>`);
  }
  if (url.pathname.endsWith("mySubjectStatus.php")) {
    return html('<table><tr><td>前期</td><td><a href="/lms/class/10183/">Java</a></td><td>4/1-7/31</td><td>15</td><td>4</td><td>0</td><td>0</td></tr><tr><td>前期</td><td><a href="/lms/class/10200/">読めない科目</a></td><td>4/1-7/31</td><td>15</td><td>1</td><td>0</td><td>0</td></tr></table>');
  }
  if (url.pathname.endsWith("myReportStatus.php")) {
    return html('<table><tr><td>課題</td><td><a href="/lms/class/10183/501/">第1回課題</a></td><td>提出済</td></tr></table>');
  }
  if (url.pathname.endsWith("getLessonList.php")) {
    calls.lessons.push(url.searchParams.get("classId"));
    // 日付一覧の取得に失敗しても、保存済みの日付は残らなければならない。
    return html("error", 500);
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
    const read = (name) => page.evaluate((name) => JSON.parse(localStorage.getItem(name)), name);
    await page.goto(`${origin}/lms/`);
    await page.waitForTimeout(900);
    assert.deepEqual(errors, [], "content script should initialize without errors");
    await page.click("#studylog-bridge-toggle");
    await page.click('[data-action="collect"]');
    await page.waitForFunction(() => !document.querySelector('[data-action="collect"]').disabled);
    const saved = await read(key);
    const directory = (classId, directoryId) => saved.directories.find((item) => item.classId === classId && item.directoryId === directoryId);

    assert.equal(directory("10183", "501")?.lessonDate, "2026-04-08", "a failed lesson list must not erase saved lesson dates");
    assert(directory("10183", "502"), "new lessons must be added");
    assert.equal(directory("10200", "601")?.lessonDate, "2026-04-09", "a failed course must keep its saved lessons");
    assert(directory("10400", "104001"), "timetable-only courses must also be collected");
    assert.deepEqual([...new Set(calls.directories)].sort(), ["10183", "10200", "10300", "10400"]);

    assert.equal(saved.courses.find((course) => course.classId === "10183").attended, 4, "listed courses must be updated");
    assert.equal(saved.courses.find((course) => course.classId === "10300")?.attended, 9, "courses missing from the list must be kept");
    assert.equal(saved.reports.find((report) => report.directoryId === "501").status, "提出済", "report status must be refreshed");
    assert.equal(saved.timetableSlots.find((slot) => slot.classId === "10400")?.date, "2026-04-06", "saved timetable slots must be kept");

    const state = await read(stateKey);
    assert(!state.years[2026].directoriesByClass["10200"], "failed courses must stay due for automatic retry");
    assert(state.years[2026].directoriesByClass["10183"]);
    const status = await page.locator("#studylog-bridge-status").textContent();
    assert.match(status, /4科目は一部取得できませんでした/, status);
    assert.match(await page.locator("#studylog-bridge-status").getAttribute("title"), /一部取得できなかった科目: /, "course names move to the tooltip");
    assert.deepEqual(errors, []);
    console.log("collect merge browser smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  server.close();
  process.exitCode = 1;
});
