const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 年度の選択欄が無いページで4月を迎えても、前年度のまま収集を続けない。
const root = path.resolve(__dirname, "..");
const mime = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript" };
let now;
const fixture = () => {
  const old = new Date(new Date(now).getTime() - 25 * 3600e3).toISOString();
  return {
    schemaVersion: 1, academicYear: 2026, collectedAt: old, lessonListCollectedAt: old,
    courses: [{ classId: "10183", name: "Java", academicYear: 2026, period: "2026/10/01 - 2027/03/20" }],
    reports: [{ classId: "10183", directoryId: "153094", title: "旧課題", status: "未完了", kind: "課題", href: "/lms/class/10183/153094/", academicYear: 2026 }],
    directories: [], directoryItems: [], visibleTimetable: [], timetableSlots: []
  };
};
const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://x").pathname;
  const send = (body, type = "text/html") => { response.writeHead(200, { "Content-Type": type }); response.end(body); };
  if (pathname === "/__fixture") return send(JSON.stringify(fixture()), "application/json");
  if (pathname === "/portal/lmsinc/myReportStatus.php") return send('<table><tr><td>課題</td><td><a href="/lms/class/10183/153094/">旧課題</a></td><td>未完了</td></tr><tr><td>課題</td><td><a href="/lms/class/20001/300001/">新課題</a></td><td>未完了</td></tr></table>');
  if (pathname === "/portal/lmsinc/mySubjectStatus.php") return send('<table><tr><td>前期</td><td><a href="/lms/class/20001/">新科目</a></td><td>4/8-9/30</td><td>15</td><td>1</td><td>0</td><td>0</td></tr></table>');
  if (pathname === "/portal/lmsinc/getLessonList.php" || (pathname === "/lms/" && request.method === "POST")) return send("");
  const filename = path.resolve(root, pathname === "/lms/" ? "tests/companion.html" : pathname.slice(1));
  if (!filename.startsWith(`${root}${path.sep}`) || !fs.existsSync(filename)) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "Content-Type": mime[path.extname(filename)] || "application/octet-stream" });
  fs.createReadStream(filename).pipe(response);
});

async function collectAt(browser, port, time) {
  now = time;
  const page = await browser.newPage({ timezoneId: "Asia/Tokyo" });
  await page.clock.install({ time: new Date(time) });
  await page.goto(`http://portal.iwasaki.ac.jp:${port}/lms/`);
  let snapshot;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    await page.waitForTimeout(150);
    snapshot = await page.evaluate(async () => (await chrome.storage.local.get("studylogBridgeSnapshotV1")).studylogBridgeSnapshotV1);
    if (snapshot?.reports?.some((report) => report.title === "新課題")) break;
  }
  await page.close();
  return snapshot;
}

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await chromium.launch({ headless: true, args: ["--host-resolver-rules=MAP portal.iwasaki.ac.jp 127.0.0.1"] });
  try {
    const april = await collectAt(browser, port, "2027-04-10T10:00:00+09:00");
    assert.equal(april.academicYear, 2027, "April switches to the new academic year without a year selector");
    assert.equal(april.courses.find((course) => course.classId === "20001")?.academicYear, 2027);
    assert.equal(april.reports.find((report) => report.title === "新課題")?.academicYear, 2027);
    assert.deepEqual(april.reports.filter((report) => report.title === "旧課題").map((report) => report.academicYear), [2027], "a report listed again in the new year is not counted twice");
    assert.equal(april.courses.find((course) => course.classId === "10183")?.academicYear, 2026, "last year's course keeps its year");

    const december = await collectAt(browser, port, "2026-12-07T10:00:00+09:00");
    assert.equal(december.academicYear, 2026);
    assert.deepEqual(december.reports.map((report) => report.academicYear), [2026, 2026]);
    console.log("academic year rollover browser smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); server.close(); process.exitCode = 1; });
