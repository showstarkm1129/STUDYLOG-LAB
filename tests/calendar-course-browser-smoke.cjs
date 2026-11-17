const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
let slots = [
  { date: "2026-10-07", period: 1, classId: "10183", directoryId: "153094", courseName: "ネットワーク", room: "603" },
  { date: "2026-10-07", period: 2, classId: "10183", directoryId: "153094", courseName: "ネットワーク", room: "603" },
  { date: "2026-10-07", period: 4, classId: "10175", directoryId: "153362", courseName: "データベース", room: "601" },
  { date: "2026-10-09", period: 1, classId: "10019", courseName: "簿記" }
];

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, timezoneId: "Asia/Tokyo" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.clock.install({ time: new Date("2026-10-07T08:00:00+09:00") });
    await page.route("http://127.0.0.1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/__fixture") return route.fulfill({ json: {
        collectedAt: "2026-10-07T07:00:00+09:00", academicYear: 2026,
        courses: [], directories: [], reports: [], timetableSlots: slots
      } });
      const filename = path.resolve(root, pathname.startsWith("/lms/") ? "tests/companion.html" : pathname.slice(1));
      if (!filename.startsWith(`${root}${path.sep}`) || !fs.existsSync(filename)) return route.fulfill({ status: 404 });
      return route.fulfill({ path: filename });
    });
    const link = page.locator("#studylog-calendar-course");
    const visit = async (pathname = "/lms/schedule/") => {
      await page.goto(`http://127.0.0.1${pathname}`);
      await page.waitForFunction(() => document.querySelector("#studylog-bridge-root")?.dataset.ready === "true");
    };
    for (const [time, label, classId] of [
      ["08:00", "次の授業へ", "10183"], ["09:00", "現在の授業へ", "10183"],
      ["09:49", "現在の授業へ", "10183"], ["09:50", "次の授業へ", "10183"],
      ["10:00", "現在の授業へ", "10183"], ["10:50", "次の授業へ", "10175"],
      ["12:39", "次の授業へ", "10175"], ["12:40", "現在の授業へ", "10175"],
      ["13:30", "次の授業へ", "10019"], ["23:59", "次の授業へ", "10019"]
    ]) {
      await page.clock.setSystemTime(new Date(`2026-10-07T${time}:00+09:00`));
      await visit();
      assert.equal(await link.isVisible(), true);
      assert.match(await link.innerText(), new RegExp(label));
      const href = new URL(await link.getAttribute("href"), page.url());
      assert.equal(href.pathname.split("/")[3], classId, `${time}: correct course`);
      assert.equal(href.searchParams.get("studylogDate"), classId === "10019" ? "2026-10-09" : "2026-10-07");
    }
    // A button left open across a boundary must use the time at the click.
    await page.clock.setSystemTime(new Date("2026-10-07T10:30:00+09:00"));
    await visit("/lms/");
    assert.match(await link.innerText(), /現在の授業へ/);
    await page.clock.setSystemTime(new Date("2026-10-07T12:45:00+09:00"));
    await link.click();
    await page.waitForURL("**/lms/class/10175/153362/?studylogDate=2026-10-07");
    await page.waitForFunction(() => document.querySelector("#studylog-calendar-course")?.hidden);

    await page.clock.setSystemTime(new Date("2026-10-07T08:59:00+09:00"));
    await visit();
    await page.clock.runFor(60 * 1000);
    await page.waitForFunction(() => document.querySelector("#studylog-calendar-course")?.textContent.includes("現在の授業へ"));

    slots[0].courseName = "非常に長い科目名の表示でもカレンダーの移動ボタンが画面からはみ出さないことを確認する授業";
    await page.setViewportSize({ width: 375, height: 667 });
    await visit();
    const buttonBox = await link.boundingBox();
    const launcherBox = await page.locator("#studylog-bridge-toggle").boundingBox();
    assert(buttonBox.x >= 0 && buttonBox.x + buttonBox.width < launcherBox.x, "course button is left of the brief launcher");
    assert.equal(buttonBox.height, 44);
    assert.equal(buttonBox.y, launcherBox.y);
    if (process.env.STUDYLOG_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_SCREENSHOT });
    await page.locator("#studylog-bridge-toggle").click();
    assert.equal(await page.locator("#studylog-bridge-panel").isVisible(), true);
    const panelBox = await page.locator("#studylog-bridge-panel").boundingBox();
    assert(panelBox.y >= 18 && panelBox.y + panelBox.height <= buttonBox.y, "menu fits above the buttons");

    for (const unavailable of [[], [{ date: "2026-10-06", period: 1, classId: "10183" }],
      [{ date: "2026-10-07", period: 1, classId: "javascript:alert(1)" }]]) {
      slots = unavailable;
      await visit();
      assert.equal(await link.getAttribute("href"), null);
      assert.equal(await link.getAttribute("aria-disabled"), "true");
      assert.match(await link.innerText(), /次の授業なし/);
    }
    for (const pathname of ["/lms/class/10183/", "/lms/content/other/"]) {
      await visit(pathname);
      assert.equal(await link.isVisible(), false);
    }
    await page.goto("http://127.0.0.1/lms/plugin/quiz/view/1/");
    assert.equal(await page.locator("#studylog-calendar-course").count(), 0);
    assert.deepEqual(errors, []);
    console.log("calendar current/next course browser smoke test: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
