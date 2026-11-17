const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const key = "studylogCourseSectionsV1";
const ids = ["div-class-contents", "div-class-news", "div-class-syllabuses"];
const scripts = ["rules/date-rules", "rules/attendance-rules", "rules/attendance-watch-rules", "rules/digest-rules", "rules/task-rules", "rules/auto-sync-rules", "content"];
const panel = (id, title, body) => `<div id="${id}"><div class="panel"><div class="panel-heading"><i class="mark"></i>${title}</div><div class="panel-body">${body}</div></div></div>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, timezoneId: "Asia/Tokyo" });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(() => {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const state = {
        studylogBridgeSnapshotV1: { collectedAt: new Date().toISOString(), academicYear: 2026, courses: [], reports: [], directories: [],
          timetableSlots: [
            { date: today, period: 1, classId: "10183", directoryId: "153094", courseName: "科目A", room: "603" },
            { date: today, period: 2, classId: "10175", directoryId: "153362", courseName: "科目B", room: "601" }
          ] }
      };
      window.chrome = {
        storage: { local: {
          async get(key) { return { [key]: key === "studylogCourseSectionsV1" ? JSON.parse(localStorage.getItem(key) || "{}") : state[key] }; },
          async set(values) {
            Object.assign(state, values);
            if (values.studylogCourseSectionsV1) localStorage.setItem("studylogCourseSectionsV1", JSON.stringify(values.studylogCourseSectionsV1));
          }
        } },
        runtime: { getURL(name) { return new URL(`/${name}`, location.origin).href; }, sendMessage() { return Promise.resolve(); }, onMessage: { addListener() {} } }
      };
    });
    await page.route("http://127.0.0.1/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith("/lms/class/")) {
        const classId = pathname.includes("10175") ? "10175" : "10183";
        const directoryId = classId === "10175" ? "153362" : "153094";
        return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="/content.css">
          <style>body{margin:20px;font:14px sans-serif}.panel{border:1px solid #ddd;margin-bottom:16px}.panel-heading{padding:10px;background:#f3f3f3}.panel-body{padding:16px}.div-flex-columns{display:flex}.div-flex-column{flex:1}</style></head><body>
          <input type="hidden" id="input-current-class-id" value="${classId}"><main>
          <div class="div-flex-columns">${panel("div-class-news", "お知らせ", "現在、お知らせはありません")}</div>
          ${panel("div-class-syllabuses", "第1回 - 授業内容", "学習内容と到達点")}
          ${panel("div-class-contents", "第1回 - 教材一覧", '<button type="button" id="material-control">教材の操作</button>')}
          </main><script>document.querySelector('#div-class-contents').setAttribute('directory_id', '${directoryId}');</script>
          ${scripts.map(name => `<script src="/${name}.js"></script>`).join("")}</body></html>` });
      }
      const filename = path.resolve(root, pathname.slice(1));
      return filename.startsWith(`${root}${path.sep}`) && fs.existsSync(filename) ? route.fulfill({ path: filename }) : route.fulfill({ status: 404 });
    });
    const visit = async classId => {
      await page.goto(`http://127.0.0.1/lms/class/${classId}/`);
      await page.waitForFunction(() => document.querySelectorAll(".studylog-course-section-toggle").length === 3 && document.querySelector("#studylog-course-room-banner"));
    };
    const toggle = id => page.locator(`#${id} .studylog-course-section-toggle`);
    const body = id => page.locator(`#${id} .panel-body`);
    await visit("10183");
    assert.deepEqual(await page.locator(".studylog-course-panel").evaluateAll(panels => panels.map(panel => panel.parentElement.id)), ids, "materials precede news and syllabus");
    for (const id of ids) {
      assert(await body(id).isVisible(), `${id} starts expanded`);
      assert.equal(await toggle(id).getAttribute("aria-expanded"), "true");
    }
    const banner = page.locator("#studylog-course-room-banner");
    const box = await banner.boundingBox();
    assert(box.height < 70, "room banner uses horizontal space to reduce height");
    const currentBox = await banner.locator(".studylog-course-room-current").boundingBox();
    const nextBox = await banner.locator("a").boundingBox();
    assert(nextBox.x - currentBox.x - currentBox.width <= 21, "room columns stay close regardless of available width");
    for (const position of [{ x: 8, y: 8 }, { x: box.width - 12, y: box.height - 10 }]) {
      await banner.click({ position });
      await page.waitForURL("**/lms/class/10175/153362/");
      await banner.waitFor();
      assert.equal(await banner.locator("a").count(), 0, "last lesson has no misleading link");
      await visit("10183");
    }
    await banner.locator("a").focus();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/lms/class/10175/153362/");
    await visit("10183");
    await toggle("div-class-news").click();
    await toggle("div-class-contents").focus();
    await page.keyboard.press("Enter");
    assert(!await body("div-class-news").isVisible());
    assert(!await body("div-class-contents").isVisible());
    assert(await body("div-class-syllabuses").isVisible(), "each section collapses independently");
    await page.waitForFunction(key => JSON.parse(localStorage.getItem(key))["div-class-contents"] === true, key);
    await visit("10175");
    assert(!await body("div-class-news").isVisible(), "another course restores the shared news state");
    assert(!await body("div-class-contents").isVisible(), "another course restores the shared materials state");
    assert(await body("div-class-syllabuses").isVisible());
    await page.evaluate(() => {
      const section = document.getElementById("div-class-contents");
      section.innerHTML = '<div class="panel"><div class="panel-heading">第2回 - 教材一覧</div><div class="panel-body"><button id="material-control">教材の操作</button></div></div>';
      section.setAttribute("directory_id", "153363");
    });
    await toggle("div-class-contents").waitFor();
    assert(!await body("div-class-contents").isVisible(), "AJAX replacement reapplies the saved state");
    await toggle("div-class-contents").click();
    await toggle("div-class-syllabuses").click();
    await page.locator("#material-control").click();
    assert(await body("div-class-contents").isVisible(), "existing controls remain usable after expanding");
    await page.reload();
    await toggle("div-class-syllabuses").waitFor();
    assert(!await body("div-class-syllabuses").isVisible(), "reload preserves syllabus state");
    assert(await body("div-class-contents").isVisible());
    assert(!await body("div-class-news").isVisible());
    await page.setViewportSize({ width: 375, height: 800 });
    assert(await banner.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth), "room banner fits a narrow screen");
    for (const id of ids) assert(await toggle(id).evaluate(el => el.getBoundingClientRect().right <= innerWidth), "section toggles fit a narrow screen");
    if (process.env.STUDYLOG_SECTIONS_SCREENSHOT) {
      await visit("10183");
      await page.setViewportSize({ width: 1280, height: 800 });
      await toggle("div-class-news").click();
      await toggle("div-class-syllabuses").click();
      await page.screenshot({ path: process.env.STUDYLOG_SECTIONS_SCREENSHOT });
    }
    assert.deepEqual(errors, []);
    console.log("course sections browser smoke passed");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
