const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("playwright");

// 次の科目: 同じ科目の連続時限はまとめ、昼休みなどで空いた同じ科目は次の授業として出す。
const root = path.resolve(__dirname, "..");
const slot = (date, period, classId) => ({ date, period, classId, courseName: `科目${classId}`, teacherName: `${classId}先生`, room: "201" });
const snapshot = {
  schemaVersion: 3, academicYear: 2026, collectedAt: "2026-12-07T08:00:00+09:00",
  courses: ["A", "B", "C"].map((classId) => ({ classId, name: `科目${classId}` })), reports: [], directories: [],
  timetableSlots: [slot("2026-12-07", 1, "A"), slot("2026-12-07", 2, "A"), slot("2026-12-07", 3, "B"), slot("2026-12-07", 5, "B"), slot("2026-12-08", 2, "C")]
};
const server = http.createServer((request, response) => {
  const file = path.join(root, new URL(request.url, "http://localhost").pathname);
  if (!file.startsWith(`${root}${path.sep}`) || !fs.existsSync(file)) return response.writeHead(404).end();
  response.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(response);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    // 端末のタイムゾーンが日本以外でも、日本時間の時間割で判定する。
    for (const timezoneId of ["Asia/Tokyo", "America/Los_Angeles"]) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, timezoneId });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((data) => localStorage.setItem("studylogBridgeSnapshotV1", JSON.stringify(data)), snapshot);
    const card = page.locator("[data-dashboard-card='next-course']");
    for (const [time, course, period] of [["08:00", "科目A", "09:00開始"], ["09:00", "科目B", "11:00開始"], ["09:55", "科目B", "11:00開始"], ["11:30", "科目B", "13:40開始"], ["12:00", "科目B", "13:40開始"], ["14:00", null, null]]) {
      await page.goto(`http://127.0.0.1:${server.address().port}/dashboard.html?now=2026-12-07T${time}:00`);
      await card.waitFor();
      const content = await card.innerText();
      if (course) {
        assert.match(content, new RegExp(course), `${timezoneId} ${time}: next course`);
        assert.match(content, new RegExp(period), `${timezoneId} ${time}: next start time`);
      } else {
        assert.match(content, /次の授業はありません/, `${time}: no more lessons today`);
      }
      if (time === "08:00") assert.match(await page.locator(".page-header").innerText(), /今日の2科目だけを表示/, "the header counts courses, not lesson blocks");
      if (time === "08:00") assert.match(await card.locator(".widget-later-courses").innerText(), /3限[\s\S]*科目B[\s\S]*5限[\s\S]*科目B/, "later lessons list the separated B lessons");
    }
    assert.deepEqual(errors, []);
    await page.close();
    }
    console.log("dashboard next course smoke test: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
