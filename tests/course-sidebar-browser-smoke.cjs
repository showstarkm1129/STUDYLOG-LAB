const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const key = "studylogCourseSectionsV1";
const scripts = [
  "rules/date-rules",
  "rules/attendance-rules",
  "rules/attendance-watch-rules",
  "rules/digest-rules",
  "rules/task-rules",
  "rules/auto-sync-rules",
  "content"
];

const sidebarMarkup = `
  <div class="panel panel-default" id="panel-directories">
    <div class="panel-heading">ディレクトリ</div>
    <div class="panel-body">
      <div id="div-class-directories">
        <div class="root-box">システム開発 II</div>
        <ul>
          <li class="x-directory-drag li-directories" directory_id="153094"><a class="a-open-contents" directory_id="153094" href="#">第10回 重大なバグ発見？</a></li>
          <li class="x-directory-drag li-directories" directory_id="153095"><a class="a-open-contents" directory_id="153095" href="#">第11回 上司レビュー</a></li>
        </ul>
      </div>
    </div>
  </div>
  <div class="panel panel-default" id="panel-other-classes">
    <div class="panel-heading">他のクラス</div>
    <div class="panel-body">
      <ul>
        <li><a href="/lms/class/10175/">ロジカルライティング2 II</a></li>
        <li><a href="/lms/class/10200/">AI入門</a></li>
      </ul>
    </div>
  </div>`;

const mainMarkup = (directoryId) => `
  <div id="div-class-contents" directory_id="${directoryId}">
    <div class="panel panel-default">
      <div class="panel-heading">第10回 重大なバグ発見？ - 教材一覧</div>
      <div class="panel-body"><p>受講したい教材名をクリックしてください</p><button type="button" id="material-action">教材を開く</button></div>
    </div>
  </div>
  <div class="div-flex-columns">
    <div id="div-class-news"><div class="panel panel-default"><div class="panel-heading">お知らせ</div><div class="panel-body">現在、お知らせはありません</div></div></div>
  </div>
  <div id="div-class-syllabuses"><div class="panel panel-default"><div class="panel-heading">第10回 - 授業内容</div><div class="panel-body">テストとバグ修正</div></div></div>`;

function buildPage(layout, classId, directoryId) {
  const styles = {
    bootstrap: `
      .container-fluid { padding: 0 15px; }
      .row { margin: 0 -15px; }
      .row::after { content: ""; display: table; clear: both; }
      .col-sm-3, .col-sm-9 { box-sizing: border-box; float: left; padding: 0 15px; }
      .col-sm-3 { width: 25%; }
      .col-sm-9 { width: 75%; }`,
    flex: `
      .layout-wrap { display: flex; gap: 16px; align-items: flex-start; }
      .sidebar-col { flex: 0 0 280px; width: 280px; }
      .main-col { flex: 1 1 auto; min-width: 0; }`,
    grid: `
      .layout-wrap { display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 16px; align-items: start; }`,
    table: `
      .layout-table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      .layout-table td { vertical-align: top; }
      .sidebar-col { width: 280px; padding-right: 16px; }
      .main-col { width: auto; }`,
    asyncdir: `
      .layout-wrap { display: flex; gap: 16px; align-items: flex-start; }
      .sidebar-col { flex: 0 0 280px; width: 280px; }
      .main-col { flex: 1 1 auto; min-width: 0; }`,
    asymmetric: `
      .page-wrap { padding: 0; }
      .layout-wrap { display: flex; align-items: flex-start; }
      .sidebar-col { flex: 0 0 280px; width: 280px; padding: 0 12px 0 20px; }
      .main-col { flex: 1 1 auto; min-width: 0; padding: 0 20px 0 0; }`,
    nosidebar: ``
  }[layout];

  const body = {
    bootstrap: `<div class="container-fluid"><div class="row" id="layout-root"><div class="col-sm-3" id="sidebar-col">${sidebarMarkup}</div><div class="col-sm-9" id="main-col">${mainMarkup(directoryId)}</div></div></div>`,
    flex: `<div class="layout-wrap div-flex-columns" id="layout-root"><div class="div-flex-column sidebar-col" id="sidebar-col">${sidebarMarkup}</div><div class="div-flex-column main-col" id="main-col">${mainMarkup(directoryId)}</div></div>`,
    grid: `<div class="layout-wrap" id="layout-root"><aside id="sidebar-col">${sidebarMarkup}</aside><main id="main-col">${mainMarkup(directoryId)}</main></div>`,
    table: `<table class="layout-table"><tbody><tr id="layout-root"><td class="sidebar-col" id="sidebar-col">${sidebarMarkup}</td><td class="main-col" id="main-col">${mainMarkup(directoryId)}</td></tr></tbody></table>`,
    asyncdir: `<div class="layout-wrap div-flex-columns" id="layout-root"><div class="div-flex-column sidebar-col" id="sidebar-col"><div id="div-class-directories">読み込み中…</div></div><div class="div-flex-column main-col" id="main-col">${mainMarkup(directoryId)}</div></div>`,
    asymmetric: `<div class="layout-wrap div-flex-columns" id="layout-root"><div class="div-flex-column sidebar-col" id="sidebar-col">${sidebarMarkup}</div><div class="div-flex-column main-col" id="main-col">${mainMarkup(directoryId)}</div></div>`,
    nosidebar: `<main id="main-col">${mainMarkup(directoryId)}</main>`
  }[layout];

  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><link rel="stylesheet" href="/content.css">
    <style>
      * { box-sizing: border-box; }
      body { margin: 0; font: 14px/1.5 -apple-system, sans-serif; background: #fff; color: #222; }
      .topbar { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; border-bottom: 1px solid #e5e5e5; margin-bottom: 12px; background: #fafafa; }
      .breadcrumb { margin: 0; padding: 0; list-style: none; display: flex; gap: 8px; color: #666; }
      .panel { border: 1px solid #ddd; border-radius: 4px; margin-bottom: 16px; background: #fff; }
      .panel-heading { padding: 10px 12px; background: #f5f5f5; border-bottom: 1px solid #ddd; text-align: center; }
      .panel-body { padding: 14px; }
      .panel-body ul { margin: 0; padding-left: 18px; }
      .panel-body li { margin: 6px 0; }
      .root-box { border: 1px solid #ddd; padding: 6px 8px; margin-bottom: 10px; border-radius: 3px; }
      .page-wrap { padding: 0 15px 24px; }
      ${styles}
    </style></head><body>
    <header class="topbar" id="topbar">
      <ol class="breadcrumb"><li>トップページ</li><li>/</li><li>システム開発 II</li></ol>
    </header>
    <input type="hidden" id="input-current-class-id" value="${classId}">
    <div class="page-wrap">${body}</div>
    ${scripts.map((name) => `<script src="/${name}.js"></script>`).join("")}
  </body></html>`;
}

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, timezoneId: "Asia/Tokyo" });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.addInitScript(() => {
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
      const state = {
        studylogBridgeSnapshotV1: {
          collectedAt: new Date().toISOString(),
          academicYear: 2026,
          courses: [],
          reports: [],
          directories: [],
          timetableSlots: [
            { date: today, period: 4, classId: "10183", directoryId: "153094", courseName: "システム開発 II", room: "601", teacher: "高橋先生" },
            { date: today, period: 6, classId: "10175", directoryId: "153362", courseName: "ロジカルライティング2 II", room: "601", teacher: "唐澤先生" }
          ]
        }
      };
      window.chrome = {
        storage: {
          local: {
            async get(k) { return { [k]: k === "studylogCourseSectionsV1" ? JSON.parse(localStorage.getItem(k) || "{}") : state[k] }; },
            async set(values) {
              Object.assign(state, values);
              if (values.studylogCourseSectionsV1) localStorage.setItem("studylogCourseSectionsV1", JSON.stringify(values.studylogCourseSectionsV1));
            }
          }
        },
        runtime: { getURL(name) { return new URL(`/${name}`, location.origin).href; }, sendMessage() { return Promise.resolve(); }, onMessage: { addListener() {} } }
      };
    });

    await page.route("http://127.0.0.1/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/lms/class/")) {
        const layout = url.searchParams.get("layout") || "bootstrap";
        const classId = url.pathname.includes("10175") ? "10175" : "10183";
        const directoryId = classId === "10175" ? "153362" : "153094";
        return route.fulfill({ contentType: "text/html", body: buildPage(layout, classId, directoryId) });
      }
      if (url.pathname.startsWith("/lms/plugin/quiz/")) {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/content.css"></head><body>
            <div id="div-quiz-question"><div id="sidebar-col">${sidebarMarkup}</div><div id="main-col">${mainMarkup("153094")}</div></div>
            ${scripts.map((name) => `<script src="/${name}.js"></script>`).join("")}</body></html>`
        });
      }
      const filename = path.resolve(root, url.pathname.slice(1));
      return filename.startsWith(`${root}${path.sep}`) && fs.existsSync(filename)
        ? route.fulfill({ path: filename })
        : route.fulfill({ status: 404 });
    });

    const closeButton = page.locator(".studylog-course-sidebar-toggle");
    const reopenButton = page.locator("#studylog-course-sidebar-reopen");
    const sidebarCol = page.locator("#sidebar-col");
    const mainCol = page.locator("#main-col");
    const layoutRoot = page.locator("#layout-root");

    // 1. Bootstrap layout: open -> close -> persist across navigation & reload -> reopen -> keyboard -> AJAX
    await page.goto("http://127.0.0.1/lms/class/10183/?layout=bootstrap");
    await closeButton.waitFor();
    assert(await sidebarCol.isVisible(), "sidebar starts visible");
    assert(await page.locator("#panel-other-classes").isVisible(), "other classes panel starts visible");
    assert(!await reopenButton.isVisible(), "reopen button starts hidden");

    const openMainBox = await mainCol.boundingBox();
    const openSidebarBox = await sidebarCol.boundingBox();
    const rootBox = await layoutRoot.boundingBox();
    assert(openSidebarBox.width > 200, "sidebar has normal width when open");
    assert(openMainBox.width < rootBox.width * 0.8, "main takes ~75% width when open");

    if (process.env.STUDYLOG_SIDEBAR_SCREENSHOT_DIR) {
      fs.mkdirSync(process.env.STUDYLOG_SIDEBAR_SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({ path: path.join(process.env.STUDYLOG_SIDEBAR_SCREENSHOT_DIR, "sidebar-open.png") });
    }

    await closeButton.click();
    assert(!await sidebarCol.isVisible(), "clicking close hides sidebar completely");
    assert(!await page.locator("#panel-other-classes").isVisible(), "other classes panel is hidden together");
    assert(await page.locator("#topbar").isVisible(), "top breadcrumb bar remains visible");
    assert(await reopenButton.isVisible(), "reopen button appears when collapsed");

    const closedMainBox = await mainCol.boundingBox();
    const reopenBox = await reopenButton.boundingBox();
    assert(Math.abs(closedMainBox.width - rootBox.width) <= 2, `main expands to full width (${closedMainBox.width} vs ${rootBox.width})`);
    assert.equal(Math.round(reopenBox.x), 0, "reopen button sits cleanly on the left edge");
    await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).sidebar === true, key);

    if (process.env.STUDYLOG_SIDEBAR_SCREENSHOT_DIR) {
      await page.screenshot({ path: path.join(process.env.STUDYLOG_SIDEBAR_SCREENSHOT_DIR, "sidebar-closed.png") });
    }

    // Persists across another course and page reload
    await page.goto("http://127.0.0.1/lms/class/10175/?layout=bootstrap");
    await reopenButton.waitFor({ state: "visible" });
    assert(!await sidebarCol.isVisible(), "another course restores collapsed sidebar state");
    const otherClosedMainBox = await mainCol.boundingBox();
    assert(Math.abs(otherClosedMainBox.width - rootBox.width) <= 2, "another course keeps full-width main");

    await page.reload();
    await reopenButton.waitFor({ state: "visible" });
    assert(!await sidebarCol.isVisible(), "reload preserves collapsed sidebar state");

    // Reopen in one click
    await reopenButton.click();
    assert(await sidebarCol.isVisible(), "clicking reopen restores sidebar");
    assert(await page.locator("#panel-other-classes").isVisible(), "other classes panel is restored");
    assert(!await reopenButton.isVisible(), "reopen button hides again once open");
    const restoredMainBox = await mainCol.boundingBox();
    assert(Math.abs(restoredMainBox.width - openMainBox.width) <= 2, "main returns to original width");
    await page.waitForFunction((k) => JSON.parse(localStorage.getItem(k)).sidebar === false, key);

    // Keyboard activation moves focus between close and reopen buttons
    await closeButton.focus();
    await page.keyboard.press("Enter");
    assert(!await sidebarCol.isVisible(), "Enter closes sidebar");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "studylog-course-sidebar-reopen", "focus moves to reopen button on keyboard close");
    await page.keyboard.press("Enter");
    assert(await sidebarCol.isVisible(), "Enter reopens sidebar");
    assert.equal(await page.evaluate(() => document.activeElement?.className), "studylog-course-sidebar-toggle", "focus returns to close button on keyboard reopen");

    // AJAX replacement of directory panel preserves state and re-attaches toggle
    await closeButton.click();
    await page.evaluate(() => {
      document.getElementById("panel-directories").innerHTML = '<div class="panel-heading">ディレクトリ</div><div class="panel-body"><div id="div-class-directories"><ul><li directory_id="153096"><a class="a-open-contents" directory_id="153096" href="#">第12回</a></li></ul></div></div>';
    });
    await page.waitForTimeout(450);
    assert(!await sidebarCol.isVisible(), "AJAX update keeps sidebar collapsed");
    await reopenButton.click();
    await closeButton.waitFor({ state: "visible" });
    assert(await sidebarCol.isVisible(), "re-attached toggle works after AJAX update");

    // 2. Flex, Grid, and Table layouts all collapse to 0 and expand main to 100%
    for (const layout of ["flex", "grid", "table"]) {
      await page.goto(`http://127.0.0.1/lms/class/10183/?layout=${layout}`);
      await closeButton.waitFor({ state: "visible" });
      const beforeRoot = await layoutRoot.boundingBox();
      const beforeMain = await mainCol.boundingBox();
      assert(beforeMain.width < beforeRoot.width - 200, `${layout}: main starts beside sidebar`);

      await closeButton.click();
      assert(!await sidebarCol.isVisible(), `${layout}: sidebar hides completely`);
      const afterMain = await mainCol.boundingBox();
      assert(Math.abs(afterMain.width - beforeRoot.width) <= 2, `${layout}: main expands to full width (${afterMain.width} vs ${beforeRoot.width})`);

      await reopenButton.click();
      assert(await sidebarCol.isVisible(), `${layout}: sidebar reopens`);
      const restored = await mainCol.boundingBox();
      assert(Math.abs(restored.width - beforeMain.width) <= 2, `${layout}: main restores width`);
    }

    // 2.5. Delayed AJAX load: fallback bar must be removed once the ディレクトリ panel heading arrives
    await page.goto("http://127.0.0.1/lms/class/10183/?layout=asyncdir");
    await closeButton.waitFor({ state: "visible" });
    assert.equal(await closeButton.count(), 1, "only one close button before AJAX panel loads");
    await page.evaluate((markup) => {
      document.getElementById("div-class-directories").innerHTML = markup;
    }, sidebarMarkup);
    await page.waitForFunction(() => document.querySelectorAll(".studylog-course-sidebar-bar").length === 0
      && document.querySelectorAll(".studylog-course-sidebar-toggle").length === 1
      && Boolean(document.querySelector("#panel-directories .panel-heading .studylog-course-sidebar-toggle")));
    assert.equal(await closeButton.count(), 1, "still only one close button after AJAX panel loads");

    // 2.6. Asymmetric right-margin layout: left margin matches right margin when collapsed, and restores when reopened
    await page.goto("http://127.0.0.1/lms/class/10183/?layout=asymmetric");
    await closeButton.waitFor({ state: "visible" });
    await closeButton.click();
    const asymmetricGaps = await page.evaluate(() => {
      const rect = document.getElementById("div-class-contents").getBoundingClientRect();
      return { left: rect.left, right: document.documentElement.clientWidth - rect.right };
    });
    assert(Math.abs(asymmetricGaps.left - asymmetricGaps.right) <= 1, `left gap (${asymmetricGaps.left}) should match right gap (${asymmetricGaps.right})`);
    assert(asymmetricGaps.left >= 19, `left gap (${asymmetricGaps.left}) should match ~20px right edge`);
    await reopenButton.click();
    assert.equal(await mainCol.evaluate((el) => getComputedStyle(el).paddingLeft), "0px", "reopening restores original left padding");

    // 3. No-sidebar page and quiz screen do not inject sidebar controls
    await page.goto("http://127.0.0.1/lms/class/10183/?layout=nosidebar");
    await page.locator(".studylog-course-section-toggle").first().waitFor();
    assert.equal(await closeButton.count(), 0, "no close button without sidebar");
    assert.equal(await reopenButton.count(), 0, "no reopen button without sidebar");

    await page.goto("http://127.0.0.1/lms/plugin/quiz/123/");
    await page.waitForTimeout(300);
    assert.equal(await closeButton.count(), 0, "no close button on quiz screen");
    assert.equal(await reopenButton.count(), 0, "no reopen button on quiz screen");

    assert.deepEqual(errors, []);
    console.log("course sidebar browser smoke passed");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
