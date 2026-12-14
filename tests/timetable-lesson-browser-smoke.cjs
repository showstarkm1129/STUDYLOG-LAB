const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// カレンダーの科目リンクから、そのコマの日付の授業回フォルダを開く。
const root = path.resolve(__dirname, "..");
const esc = (value) => String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const calendar = (startDate, cells) => {
  const rows = Array.from({ length: 3 }, (_, row) => `<tr><th>${row + 1}限</th>${Array.from({ length: 7 }, (_, column) => {
    const cell = cells.find(item => item.row === row && item.column === column);
    return `<td class="top-timetable-table-td">${cell ? `<a id="${cell.id}" href="${cell.href}">科目${esc(cell.id)}</a>` : ""}</td>`;
  }).join("")}</tr>`).join("");
  return `<table id="div-top-timetable1" data-start-date="${startDate}"><tbody>${rows}</tbody></table>`;
};
const week1 = calendar("2026-11-09", [
  { id: "mon", row: 0, column: 0, href: "/lms/class/10183/" },
  { id: "wed", row: 0, column: 2, href: "/lms/class/10183/" },
  { id: "none", row: 1, column: 2, href: "/lms/class/10175/" },
  { id: "ambiguous", row: 0, column: 3, href: "/lms/class/10019/" },
  { id: "linked", row: 1, column: 3, href: "/lms/class/10171/160001/" }
]);
const week2 = calendar("2026-11-16", [{ id: "next", row: 0, column: 2, href: "/lms/class/10183/" }]);
// 実ページと同じ形の授業回一覧・フォルダ一覧を、押した時点で読む。
const weekLive = calendar("2026-11-09", [
  { id: "inferred", row: 0, column: 3, href: "/lms/class/10237/" },
  { id: "titled", row: 0, column: 4, href: "/lms/class/10300/" },
  { id: "beyond", row: 1, column: 3, href: "/lms/class/10301/" },
  { id: "calendarAnchor", row: 1, column: 4, href: "/lms/class/10302/" },
  { id: "reportAnchor", row: 2, column: 3, href: "/lms/class/10303/" },
  { id: "reportExact", row: 2, column: 0, href: "/lms/class/10303/" },
  { id: "numbered", row: 2, column: 4, href: "/lms/class/10304/" }
]);
const lessonRow = (label, units) => `<tr><td>${label} <small>(先生)</small></td><td>${units.map(unit => `${esc(unit)}<br />`).join("")}</td><td></td><td></td><tr>`;
const lessonLists = {
  10237: `<table class="table-default"><tr><th>実施日</th><th>実施単元</th></tr><tbody>${[
    lessonRow("10/29(木) 1～3限", ["07_仮想化(5)", "08_仮想化(6)"]),
    lessonRow("11/05(木) 1～3限", ["09_IaaS(1)", "10_IaaS(2)"]),
    lessonRow("11/12(木) 1～3限", []), lessonRow("11/19(木) 1～3限", [])
  ].join("")}</tbody></table>`,
  10300: `<table class="table-default"><tbody>${lessonRow("11/06(金) 1限", []) + lessonRow("11/13(金) 1限", [])}</tbody></table>`,
  10301: `<table class="table-default"><tbody>${lessonRow("11/05(木) 2限", ["01 基礎"]) + lessonRow("11/12(木) 2限", [])}</tbody></table>`,
  // 実施単元は空で、先週の時間割のリンク（11/06 → B）だけが手がかり。
  10302: `<table class="table-default"><tbody>${lessonRow("10/30(金) 2限", []) + lessonRow("11/06(金) 2限", []) + lessonRow("11/13(金) 2限", [])}</tbody></table>`,
  // 課題の実施日（11/09 → Y）だけが手がかり。
  10303: `<table class="table-default"><tbody>${lessonRow("11/09(月) 3限", []) + lessonRow("11/12(木) 3限", [])}</tbody></table>`,
  // 単元名はフォルダ名と一致しないが、時間割のリンクと回数番号で決まる。教員用の番号付きフォルダは別の階層。
  10304: `<table class="table-default"><tbody>${lessonRow("10/30(金) 3限", ["第1回(改)"]) + lessonRow("11/06(金) 3限", ["第2回(改)"]) + lessonRow("11/13(金) 3限", [])}</tbody></table>`
};
// 時間割カレンダーの過去の週。列 i は開始日 + i 日、行は時限。
const scheduleCalendars = {
  "2026-11-06": `<table class="top-timetable-table"><tr>${Array.from({ length: 7 }, (_, column) => `<td class="top-timetable-table-td">${column === 0 ? '<a href="/lms/class/10304/195002/">第2回</a>' : ""}</td>`).join("")}</tr><tr>${Array.from({ length: 7 }, (_, column) => `<td class="top-timetable-table-td">${column === 0 ? '<a href="/lms/class/10302/192002/">B</a>' : ""}</td>`).join("")}</tr></table>`
};
const directoryList = items => `<ul>${items.map(([id, title, children = []]) => `<li class="li-directories" directory_id="${id}"><div><a class="a-open-contents" directory_id="${id}">${esc(title)}</a></div>${children.length ? `<ul>${children.map(([childId, childTitle]) => `<li directory_id="${childId}"><div><a class="a-open-contents" directory_id="${childId}">${esc(childTitle)}</a></div></li>`).join("")}</ul>` : ""}</li>`).join("")}</ul>`;
const directoryLists = {
  10237: directoryList([["172246", "07_仮想化(5)"], ["172247", "08_仮想化(6)"], ["175174", "09_IaaS(1)"], ["175175", "10_IaaS(2)", [["175176", "10の資料"]]], ["175853", "11_IaaS(3)課題03"], ["175854", "12_IaaS(4)"]]),
  10300: directoryList([["180000", "企画（月・金）", [["180106", "11月6日(金)_1 課題を知る"], ["180111", "11月11日(水)_補講"], ["180113", "11月13日(金)_2 企画書の型"]]]]),
  10301: directoryList([["190001", "01 基礎"]]),
  10302: directoryList([["192000", "教員用資料"], ["192001", "A"], ["192002", "B"], ["192009", "HR連絡"], ["192003", "C"], ["192004", "D"]]),
  10303: directoryList([["193001", "X"], ["193002", "Y"], ["193003", "Z"]]),
  10304: directoryList([["195000", "教員用", [["195100", "第3回 教員用"]]], ["195001", "第1回 はじめに"], ["195002", "第2回 基礎"], ["195009", "連絡"], ["195003", "第3回 応用"]])
};
const snapshot = {
  schemaVersion: 1, academicYear: 2026, collectedAt: "2026-11-11T00:00:00Z",
  courses: [], timetableWeekStart: { startDate: "2026-11-09" },
  reports: [{ classId: "10303", directoryId: "193002", kind: "クイズ", title: "小テスト", scheduledAt: "11/09", status: "未完了" }],
  timetableSlots: [
    { date: "2026-11-11", period: 1, classId: "10237", directoryId: "175174", courseName: "クラウド", room: "601" },
    { date: "2026-11-11", period: 2, classId: "10300", courseName: "企画", room: "602" }
  ],
  directories: [
    { classId: "10183", directoryId: "150109", title: "第5回 11/9", lessonDate: "2026-11-09" },
    { classId: "10183", directoryId: "150111", title: "第6回", lessonDate: "2026-11-11" },
    { classId: "10183", directoryId: "150112", parentDirectoryId: "150111", title: "資料 11/11", lessonDate: "2026-11-11" },
    { classId: "10183", directoryId: "150118", title: "第7回 11月18日" },
    { classId: "10019", directoryId: "170001", title: "前半", lessonDate: "2026-11-12" },
    { classId: "10019", directoryId: "170002", title: "後半", lessonDate: "2026-11-12" }
  ]
};

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ timezoneId: "Asia/Tokyo" });
    const page = await context.newPage();
    await page.clock.install({ time: new Date("2026-11-11T01:00:00Z") });
    const errors = [];
    const apiCalls = [];
    page.on("pageerror", error => errors.push(error.message));
    await context.addInitScript(() => {
      window.chrome = {
        storage: { local: {
          async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(window.__lessonTestState?.[key])])); },
          async set(values) { Object.assign(window.__lessonTestState, structuredClone(values)); }
        } },
        runtime: { getURL: file => new URL(`/${file}`, location.origin).href, sendMessage: () => Promise.resolve(), onMessage: { addListener() {} } }
      };
    });
    await context.route("http://127.0.0.1/**", async route => {
      const url = new URL(route.request().url());
      if (url.pathname === "/__fixture") return route.fulfill({ json: snapshot });
      if (url.pathname === "/portal/lmsinc/getScheduleCalendar.php") {
        apiCalls.push(`schedule:${url.searchParams.get("startDate")}`);
        return route.fulfill({ body: scheduleCalendars[url.searchParams.get("startDate")] || "", contentType: "text/html" });
      }
      if (url.pathname === "/portal/lmsinc/getLessonList.php") {
        apiCalls.push(`lessons:${url.searchParams.get("classId")}`);
        return route.fulfill({ body: lessonLists[url.searchParams.get("classId")] || "", contentType: "text/html" });
      }
      if (url.pathname.startsWith("/lms/") && route.request().method() === "POST") {
        const body = new URLSearchParams(route.request().postData() || "");
        if (body.get("action") === "glexa_ajax_class_directory_list") apiCalls.push(`dirs:${body.get("class_id")}`);
        const list = body.get("action") === "glexa_ajax_class_directory_list" ? directoryLists[body.get("class_id")] : "";
        return route.fulfill({ body: list || "", contentType: "text/html" });
      }
      if (url.pathname.startsWith("/lms/") || url.pathname.startsWith("/portal/")) {
        if (route.request().method() !== "GET" || url.pathname.startsWith("/portal/")) return route.fulfill({ body: "", contentType: "text/plain" });
        const context = url.pathname.match(/\/class\/(\d+)(?:\/(\d+))?/);
        const scripts = ["rules/date-rules.js", "rules/attendance-rules.js", "rules/attendance-watch-rules.js", "rules/digest-rules.js", "rules/task-rules.js", "rules/auto-sync-rules.js", "content.js"];
        return route.fulfill({ contentType: "text/html; charset=utf-8", body: `<!doctype html><html><head><meta charset="utf-8"></head><body>
          <input id="input-current-class-id" type="hidden" value="${context?.[1] || ""}">
          <div id="div-class-contents" ${context?.[2] ? `directory_id="${context[2]}"` : ""}></div>${context ? "" : week1}
          <script>fetch('/__fixture').then(r=>r.json()).then(s=>{window.__lessonTestState={studylogBridgeSnapshotV1:s,studylogDashboardPreferencesV1:{}};return ${JSON.stringify(scripts)}.reduce((p,file)=>p.then(()=>new Promise(resolve=>{const script=document.createElement('script');script.src='/'+file;script.onload=resolve;document.head.append(script);})),Promise.resolve());});</script></body></html>` });
      }
      const file = path.resolve(root, url.pathname.slice(1));
      return file.startsWith(`${root}${path.sep}`) && fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    });
    const visitTop = async () => {
      await page.goto("http://127.0.0.1/lms/");
      await page.waitForFunction(() => document.querySelector("#studylog-bridge-root")?.dataset.ready === "true");
    };
    const clickAndRead = async (selector) => {
      await page.click(selector);
      await page.waitForURL(url => url.pathname !== "/lms/");
      const url = new URL(page.url());
      return `${url.pathname}${url.search}`;
    };

    for (const [selector, expected] of [
      ["#mon", "/lms/class/10183/150109/?studylogDate=2026-11-09"],
      ["#wed", "/lms/class/10183/150111/?studylogDate=2026-11-11"],
      ["#none", "/lms/class/10175/"],
      ["#ambiguous", "/lms/class/10019/"],
      ["#linked", "/lms/class/10171/160001/"]
    ]) {
      await visitTop();
      apiCalls.length = 0;
      assert.equal(await clickAndRead(selector), expected, selector);
      if (selector === "#mon" || selector === "#wed") {
        assert.deepEqual(apiCalls, [], `${selector}: confirmed lessons in storage navigate without network fetches`);
      }
    }
    // 時間割のリンク自体は書き換えない。
    await visitTop();
    assert.equal(await page.getAttribute("#wed", "href"), "/lms/class/10183/");

    // 週を切り替えた後は、その週の日付（授業回名の日付）で開く。
    await page.evaluate(html => document.querySelector("#div-top-timetable1").outerHTML = html, week2);
    assert.equal(await clickAndRead("#next"), "/lms/class/10183/150118/?studylogDate=2026-11-18");

    // 実施単元が未登録の先の回は、最後に登録された回の次のフォルダ（1回2フォルダずつ）を開く。
    // フォルダ名に日付がある科目は、その日付のフォルダを開く。
    // 次のフォルダがまだ無い場合は科目トップを開く。
    for (const [selector, expected] of [
      ["#inferred", "/lms/class/10237/175853/?studylogDate=2026-11-12"],
      ["#titled", "/lms/class/10300/180113/?studylogDate=2026-11-13"],
      ["#beyond", "/lms/class/10301/"],
      // 先週の時間割のリンクを起点に、教員用・HR連絡を数えずに次の回を開く。
      ["#calendarAnchor", "/lms/class/10302/192003/?studylogDate=2026-11-13"],
      // 課題の実施日でその日のフォルダが分かる。次の回はその次のフォルダ。
      ["#reportExact", "/lms/class/10303/193002/?studylogDate=2026-11-09"],
      ["#reportAnchor", "/lms/class/10303/193003/?studylogDate=2026-11-12"],
      // 回数番号で決める。別の階層の同じ番号（教員用）や番号のないフォルダは数えない。
      ["#numbered", "/lms/class/10304/195003/?studylogDate=2026-11-13"]
    ]) {
      await visitTop();
      await page.evaluate(html => document.querySelector("#div-top-timetable1").outerHTML = html, weekLive);
      assert.equal(await clickAndRead(selector), expected, selector);
    }

    // メニューの「次の授業」と教室欄も、その日の授業回フォルダを開く。
    const nextLesson = "/lms/class/10300/180111/?studylogDate=2026-11-11";
    const visitLesson = async () => {
      await page.goto("http://127.0.0.1/lms/class/10237/175174/");
      await page.waitForFunction(() => document.querySelector("#studylog-next-course")?.getAttribute("href")?.includes("10300"));
    };
    await visitLesson();
    await page.locator("#studylog-bridge-toggle").click();
    await page.locator("#studylog-next-course").click();
    await page.waitForURL(url => url.pathname.includes("/180111/"));
    assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, nextLesson);
    await visitLesson();
    await page.locator("#studylog-course-room-banner a").click();
    await page.waitForURL(url => url.pathname.includes("/180111/"));
    assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, nextLesson);

    // トップのメニューの「科目を開く」も同じ。
    await visitTop();
    await page.locator("#studylog-bridge-toggle").click();
    await page.locator('.studylog-context-course-link[href="/lms/class/10300"]').click();
    await page.waitForURL(url => url.pathname.includes("/180111/"));
    assert.equal(`${new URL(page.url()).pathname}${new URL(page.url()).search}`, nextLesson);

    // ダッシュボードから開いた科目トップは、授業回フォルダへ移る。
    await page.goto("http://127.0.0.1/lms/class/10300/?studylogDate=2026-11-13&studylogPeriod=1&studylogOpenLesson=1");
    await page.waitForURL(url => url.pathname.includes("/180113/"));
    assert.equal(new URL(page.url()).searchParams.get("studylogDate"), "2026-11-13");
    assert.equal(new URL(page.url()).searchParams.get("studylogOpenLesson"), null);

    // Ctrl+クリック（macOSではCmd+クリック）は新しいタブで授業回を開く。
    // macOSのChromeはControl+クリックをコンテキストメニューとして扱い、clickを発火しない。
    await visitTop();
    const newTabModifier = process.platform === "darwin" ? "Meta" : "Control";
    const [popup] = await Promise.all([page.waitForEvent("popup"), page.click("#wed", { modifiers: [newTabModifier] })]);
    await popup.waitForURL("**/lms/class/**");
    assert.equal(new URL(popup.url()).pathname, "/lms/class/10183/150111/");
    assert.equal(new URL(page.url()).pathname, "/lms/");
    await popup.close();

    // 一度解決した科目の授業回一覧・推定日付・前週カレンダーは保存され、同じタブの連続操作で再取得しない。
    await page.evaluate(html => document.querySelector("#div-top-timetable1").outerHTML = html, weekLive);
    apiCalls.length = 0;
    const [inferredPopup] = await Promise.all([page.waitForEvent("popup"), page.click("#inferred", { modifiers: [newTabModifier] })]);
    await inferredPopup.waitForURL("**/lms/class/10237/175853/**");
    await inferredPopup.close();
    const savedDirectories = await page.evaluate(() => window.__lessonTestState.studylogBridgeSnapshotV1.directories);
    assert.equal(savedDirectories.find(item => item.directoryId === "175853")?.lessonDate, "2026-11-12", "inferred lesson dates are persisted to directories");
    assert.equal(savedDirectories.find(item => item.directoryId === "175854")?.lessonDate, "2026-11-12", "both folders of a 2-folder lesson receive the lesson date");
    apiCalls.length = 0;
    const [cachedPopup] = await Promise.all([page.waitForEvent("popup"), page.click("#inferred", { modifiers: [newTabModifier] })]);
    await cachedPopup.waitForURL("**/lms/class/10237/175853/**");
    await cachedPopup.close();
    assert.deepEqual(apiCalls, [], "freshly cached inferred lesson reuses stored schedule without refetching");

    assert.deepEqual(errors, []);
    console.log("timetable lesson directory browser smoke test: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
