const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const root = path.resolve(__dirname, "..");
const scripts = ["rules/date-rules.js", "rules/attendance-rules.js", "rules/attendance-watch-rules.js", "rules/digest-rules.js", "rules/task-rules.js", "rules/auto-sync-rules.js", "rules/download-rules.js", "save-folder.js", "save-destination.js", "bulk-download.js", "content.js"];
const snapshot = {
  academicYear: 2026, collectedAt: new Date().toISOString(), reports: [],
  courses: [{ classId: "101", name: "数学" }, { classId: "202", name: "英語" }, { classId: "303", name: "日付未確認" }],
  directories: [{ classId: "101", directoryId: "11", lessonDate: "2026-09-28" }, { classId: "303", directoryId: "31", title: "日付未確認" }],
  timetableSlots: [
    { date: "2026-09-28", classId: "101", directoryId: "11", period: 1, courseName: "数学" },
    { date: "2026-09-28", classId: "101", directoryId: "11", period: 2, courseName: "数学" },
    { date: "2026-09-28", classId: "202", period: 3, courseName: "英語" },
    { date: "2026-09-29", classId: "101", period: 1, courseName: "数学" },
    { date: "2026-09-30", classId: "303", period: 1, courseName: "日付未確認" }
  ]
};
for (let day = 1; day <= 90; day++) {
  snapshot.directories.push({ classId: "101", directoryId: `history-${day}`, lessonDate: new Date(Date.UTC(2026, 3, day)).toISOString().slice(0, 10) });
}
const materials = id => `<div id="div-class-contents" directory_id="${id}">
  <a href="/lms/file/${id}/one" download="資料.pdf">資料 ${id}</a>
  <a href="/lms/file/${id}/one" download="資料.pdf">重複リンク</a>
  <a href="/lms/content/101/file/${id}/" download="資料.pdf">補足 ${id}</a>
  <a href="/lms/file/${id}/bad" download="失敗.pdf">失敗 ${id}</a>
  <a href="/lms/file/${id}/html" download="ログイン.pdf">ログイン ${id}</a>
  <a href="/lms/content/101/quiz/1/">クイズ</a><a href="/lms/content/101/report/1/">課題</a>
  <a href="https://evil.example/file.pdf" download>外部</a><a href="javascript:alert(1)" download>無効</a>
  <a href="/lms/class/101/11/">移動</a></div>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, timezoneId: "Asia/Tokyo" });
    const errors = [];
    const requests = [];
    const materialRequests = [];
    let retry = false;
    let delayFile = false;
    let failEnglish = false;
    let cloudFixture = false;
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(snapshot => {
      const state = { studylogBridgeSnapshotV1: snapshot };
      window.chrome = {
        storage: { local: { async get(key) { return { [key]: state[key] }; }, async set(values) { Object.assign(state, values); } } },
        runtime: { getURL(name) { return new URL(`/${name}`, location.origin).href; }, sendMessage(message) { return window.__background(message); }, onMessage: { addListener() {} } }
      };
      // background.js の chrome.downloads の代わり。ダウンロードフォルダーを window.__files で表す。
      window.__files = { "資料.pdf": "existing" };
      window.__messages = [];
      window.__downloadId = 0;
      const saveDownload = async message => {
        const rules = window.StudylogDownloadRules;
        const directory = rules.joinPath(message.directory || []);
        let name, body;
        if (message.filename) {
          name = rules.limitName(rules.safeName(message.filename));
          body = decodeURIComponent(message.url.slice(message.url.indexOf(",") + 1));
        } else {
          const response = await fetch(message.url, { credentials: "include" });
          if (window.__cancelDownload) { window.__cancelDownload = false; return { ok: false, canceled: true, error: rules.errorMessage("USER_CANCELED") }; }
          if (!response.ok) return { ok: false, error: rules.errorMessage("SERVER_FAILED") };
          if (message.rejectHtml && rules.isUnexpectedHtml({ mime: response.headers.get("Content-Type"), fallback: message.fallbackName })) return { ok: false, error: rules.HTML_ERROR };
          const encoded = (response.headers.get("Content-Disposition") || "").match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
          const suggested = encoded ? decodeURIComponent(encoded[1]) : new URL(response.url).pathname.split("/").filter(Boolean).pop();
          name = rules.withPrefix(message.prefix, rules.chooseName({ suggested, url: response.url, fallback: message.fallbackName }));
          body = await response.text();
        }
        const dot = name.lastIndexOf(".");
        const key = file => [directory, file].filter(Boolean).join("/");
        let saved = name;
        for (let index = 1; key(saved) in window.__files; index++) saved = `${dot > 0 ? name.slice(0, dot) : name} (${index})${dot > 0 ? name.slice(dot) : ""}`;
        window.__files[key(saved)] = body;
        return { ok: true, id: ++window.__downloadId, filename: saved };
      };
      window.__background = async message => {
        window.__messages.push(message);
        if (message?.type === "studylog-bridge:download") return saveDownload(message);
        if (message?.type === "studylog-bridge:download-cancel") window.__cancelDownload = true;
      };
    }, snapshot);
    await page.route("https://portal.iwasaki.ac.jp/**", async route => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push(url.pathname);
      if (cloudFixture && url.pathname.endsWith("getLessonList.php")) return route.fulfill({ body: '<table><tr><th>実施日</th><th>実施単元</th></tr><tr><td>10/01(木) 4～5限 <small>(先生)</small></td><td>03_仮想化技術(1)<br>04_仮想化技術(2)<br>補足<br></td></tr><tr><td>10/08(木) 4～5限</td><td>05_仮想化技術(3)<br></td></tr></table>' });
      if (cloudFixture && url.pathname === "/lms/" && request.method() === "GET") return route.fulfill({ contentType: "text/html", body: '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/save-destination.css"><link rel="stylesheet" href="/bulk-download.css"></head><body><table data-start-date="2026-10-01"><thead><tr><th>時限</th><th>木曜日</th></tr></thead><tbody><tr><th>4限</th><td class="top-timetable-table-td"><a href="/lms/class/10238/172342/">クラウドコンピューティングⅡ</a></td></tr></tbody></table></body></html>' });
      if (request.method() === "POST") {
        const params = new URLSearchParams(request.postData());
        const classId = params.get("class_id");
        if (cloudFixture && classId === "10238") {
          if (params.get("action") === "glexa_ajax_class_content_list") {
            materialRequests.push(`${classId}:${params.get("directory_id")}`);
            return route.fulfill({ json: { html: params.get("directory_id") === "172343"
              ? '<div id="div-class-contents"><a href="/portal/lmsinc/gxFileView.php?classId=10238&fileKey=vUUEnPnTAu">VMware Workstation Pro 25H2 のインストール.pdf</a><a href="/lms/file/vUUEnPnTAu/">.</a><a href="https://drive.google.com/installer">VMware.exe</a><a href="https://drive.google.com/sample">sample.zip</a><a href="https://docs.google.com/linux">Linux用語集</a></div>'
              : '<div id="div-class-contents">現在、教材は登録されていません</div>' } });
          }
          return route.fulfill({ body: '<a class="a-open-contents" directory_id="172342">03_仮想化技術(1)</a><a class="a-open-contents" directory_id="172343">04_仮想化技術(2)</a><a class="a-open-contents" directory_id="172344">05_仮想化技術(3)</a><a class="a-open-contents" directory_id="172345">補足</a><a class="a-open-contents" directory_id="172346">補足</a>' });
        }
        if (params.get("action") === "glexa_ajax_class_content_list") {
          assert.equal(params.get("view_type"), "1", "fetch all materials using the portal's native API");
          materialRequests.push(`${classId}:${params.get("directory_id")}`);
          if (failEnglish && classId === "202") return route.fulfill({ status: 503 });
          return route.fulfill({ json: { html: materials(params.get("directory_id")) } });
        }
        return route.fulfill({ body: classId === "202" ? '<a class="a-open-contents" directory_id="21">9月28日</a>' : classId === "101" ? '<a class="a-open-contents" directory_id="12">第2回</a>' : '<a class="a-open-contents" directory_id="31">日付なし</a>' });
      }
      if (url.pathname.endsWith("getLessonList.php")) return route.fulfill({ json: { html: url.searchParams.get("classId") === "101" ? '<table><tr><th>実施日</th><th>実施単元</th></tr><tr><td>09/29(火) 1～2限</td><td><a href="/lms/class/101/12/">第2回</a></td></tr></table>' : '<table><tr><th>実施日</th><th>実施単元</th></tr><tr><td>09/30(水) 4～5限</td><td></td></tr></table>' } });
      if (/\/lms\/(?:file|content)\//.test(url.pathname)) {
        if (url.pathname === "/lms/content/101/url/resource/") return route.fulfill({ contentType: "text/html", body: '<main><a href="https://reference.example/guide">参考サイト</a></main>' });
        if (url.pathname === "/lms/content/101/file/names/") return route.fulfill({ contentType: "text/html", body: '<main><a href="/lms/file/notesKey/">.</a></main>' });
        if (/^\/lms\/file\/(?:xtYzYEAjhR|vYpsYjfP37|U8UWx7N4pS|pHGVzsKtpz|MBYUMSmNpZ|downloadKey|notesKey)\/$/.test(url.pathname)) return route.fulfill({ contentType: "application/octet-stream", body: "named file contents" });
        if (url.pathname === "/lms/content/101/file/12/") return route.fulfill({ contentType: "text/html", body: '<main><a href="/lms/file/12/two" download="資料.pdf">補足 12</a></main>' });
        if (delayFile) await new Promise(resolve => setTimeout(resolve, 500));
        if (url.pathname.endsWith("/bad") && !retry) return route.fulfill({ status: 500 });
        if (url.pathname.endsWith("/html")) return route.fulfill({ contentType: "text/html", body: '<input type="password">' });
        return route.fulfill({ contentType: "application/pdf", headers: { "Content-Disposition": "attachment; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf" }, body: "file contents" });
      }
      if (/\/lms\/class\/\d+\/\d+\//.test(url.pathname)) return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/content.css"><link rel="stylesheet" href="/save-destination.css"><link rel="stylesheet" href="/bulk-download.css"></head><body>${materials(url.pathname.split("/")[4])}</body></html>` });
      if (url.pathname === "/lms/") return route.fulfill({ contentType: "text/html", body: `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/content.css"><link rel="stylesheet" href="/save-destination.css"><link rel="stylesheet" href="/bulk-download.css"><style>footer{position:absolute;height:50px;width:100%;bottom:0} input{color:white} label{color:white}</style></head><body>
        <table data-start-date="2026-09-28"><thead><tr><th>時限</th><th data-date="2026-09-28">月曜日</th><th data-date="2026-09-29">火曜日</th><th data-date="2026-09-30">水曜日</th></tr></thead><tbody>
        <tr><th>1限</th><td class="top-timetable-table-td"><a href="/lms/class/101/11/">数学</a></td><td class="top-timetable-table-td"><a href="/lms/class/101/">数学</a></td><td class="top-timetable-table-td"><a href="/lms/class/303/">日付未確認</a></td></tr>
        <tr><th>3限</th><td class="top-timetable-table-td"><a href="/lms/class/202/">英語</a></td><td></td><td></td></tr>${failEnglish ? '<tr><th>4限</th><td class="top-timetable-table-td"><a href="/lms/class/303/">日付未確認</a></td><td></td><td></td></tr>' : ''}</tbody></table></body></html>` });
      const filename = path.resolve(root, url.pathname.slice(1));
      if (filename.startsWith(`${root}${path.sep}`) && fs.existsSync(filename)) return route.fulfill({ path: filename });
      return route.fulfill({ status: 404 });
    });
    const visit = async url => {
      await page.goto(`https://portal.iwasaki.ac.jp${url}`);
      for (const name of scripts) await page.addScriptTag({ path: path.join(root, name) });
      if (!url.includes("module=quiz")) await page.waitForFunction(() => document.querySelector("#studylog-bridge-root")?.dataset.ready === "true");
    };
    await visit("/lms/");
    for (const width of [1280, 800, 375]) {
      await page.setViewportSize({ width, height: 800 });
      for (const portalHeading of [false, true]) {
        await page.locator('thead th').evaluateAll((headings, enabled) => headings.slice(1).forEach(heading => heading.classList.toggle('week-data', enabled)), portalHeading);
        const sizes = await page.locator('thead th').nth(1).evaluate(heading => {
          const size = selector => {
            const rect = heading.querySelector(selector).getBoundingClientRect();
            return [rect.width, rect.height];
          };
          return { memo: size('.studylog-memo-button'), download: size('.studylog-download-button') };
        });
        assert.deepEqual(sizes.download, sizes.memo, `calendar download matches weekday memo at ${width}px (portal heading: ${portalHeading})`);
      }
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: "2026-09-28の配布物を一括保存", exact: true }).click();
    const dialog = page.locator("#studylog-bulk-download");
    const go = async step => dialog.locator(`[data-step="${step}"]`).click();
    assert.equal(await dialog.locator("[data-page]:visible").count(), 1, "only one menu is displayed");
    assert.equal(await dialog.locator('[aria-current="step"]').getAttribute("data-step"), "0");
    assert.equal(materialRequests.length, 0, "calendar waits for date and course confirmation");
    assert.equal(await dialog.locator('[data-date="2026-09-28"]').locator("xpath=..").locator("[data-date-courses]").innerText(), "数学、英語", "date cards preview the day's courses without duplicate timetable periods");
    await dialog.locator("[data-forward]").click();
    assert.equal(await dialog.locator('[aria-current="step"]').getAttribute("data-step"), "1");
    assert.equal(await dialog.locator("[data-class]").count(), 2, "only courses present on selected dates are offered");
    assert.equal(await dialog.locator('[data-class="303"]').count(), 0, "an unrelated course is absent from the choices");
    await dialog.locator("[data-back]").click();
    assert(await dialog.locator('[data-date="2026-09-28"]').isChecked(), "back preserves selected dates");
    await dialog.locator("[data-forward]").click();
    await dialog.locator("[data-forward]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "8 / 8件を選択");
    await dialog.locator('[data-page="3"]').waitFor({ state: "visible" });
    assert.equal(await dialog.locator("[data-item]").count(), 8, "resolve undated timetable links using lesson dates and deduplicate repeated file links");
    assert(materialRequests.includes("101:11") && materialRequests.includes("202:21"), "calendar materials are loaded via the native AJAX action");
    assert(!requests.some(url => /^\/lms\/class\/\d+\/\d+\/$/.test(url)), "calendar does not rely on static course-page HTML");
    assert.match(await dialog.locator("[data-items]").innerText(), /資料 11/, "directory titles must not replace file titles");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-forward"), "", "selected materials guide the user to the next menu");
    // 次に押す場所は強調だけで示し、手順の案内文は出さない。
    assert.equal(await dialog.locator(".studylog-download-next").isVisible(), false, "no step-by-step hint when nothing is missing");
    assert.equal(await dialog.locator("[data-item-group]").count(), 2, "materials are grouped by date and course");
    assert.equal(await dialog.locator("[data-item-date]").count(), 1, "the shared date appears once above its courses");
    assert(await dialog.locator('[data-course-skip-url="101"]').isDisabled(), "a course without links keeps the button but disables it");
    await dialog.locator('[data-course-none="101"]').click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 4, "course deselection leaves another course selected");
    await dialog.locator('[data-course-all="101"]').click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 8, "course selection restores only that course");
    assert.equal(await dialog.locator(".studylog-download-item-grid").first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length), 2, "desktop cards use two columns");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await dialog.evaluate(el => getComputedStyle(el).animationName), "none", "reduced motion disables menu animation");
    assert.equal(await dialog.locator("[data-item]").first().evaluate(el => getComputedStyle(el).animationName), "none", "reduced motion disables checkbox animation");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await go(0);
    assert.equal(await dialog.locator("[data-month]").inputValue(), "2026-09");
    assert(await dialog.locator("[data-dates] label:visible").count() < 10, "semester dates are filtered to the current month");
    if (process.env.STUDYLOG_GUIDED_SCREENSHOT) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.screenshot({ path: process.env.STUDYLOG_GUIDED_SCREENSHOT });
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    await dialog.locator("[data-month]").selectOption("2026-04");
    assert(await dialog.locator('[data-date="2026-09-28"]').isVisible(), "selected dates remain visible across months");
    assert(!await dialog.locator('[data-date="2026-09-29"]').isVisible(), "unselected dates outside the displayed month are hidden");
    assert.match(await dialog.locator("[data-date-summary]").innerText(), /2026.*9.*28/);
    await dialog.locator("[data-month]").selectOption("2026-09");
    await go(3);
    await dialog.locator("[data-forward]").click();
    assert.equal(await dialog.locator("[data-page]:visible").getAttribute("data-page"), "4", "next opens only the destination menu");
    const pathBox = await dialog.locator("[data-path-preview]").boundingBox();
    const footerBox = await dialog.locator("footer").boundingBox();
    assert(pathBox.y >= 0 && pathBox.y + pathBox.height < footerBox.y, "the destination is visible above the sticky footer");
    assert(!requests.some(url => /\/(?:quiz|report)\//.test(url)), "never open learning activities");
    assert.equal(await dialog.locator("[data-folder-input]").inputValue(), "", "save directly into Chrome's downloads by default");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "ダウンロード");
    assert(!await dialog.locator("[data-folder-input]").isVisible(), "creating folders is an option, closed by default");
    assert(await dialog.locator("[data-show-folder]").isHidden(), "opening the folder is offered only after saving");
    assert(await dialog.locator("[data-save]").isEnabled(), "saving needs no folder picker or permission");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-save"), "", "the destination menu guides the user to save");
    await dialog.locator("[data-open-settings]").click();
    assert.equal(await page.evaluate(() => window.__messages.at(-1).type), "studylog-bridge:download-settings", "Chrome's download location can be changed from the menu");
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("4件の保存に失敗"));
    const files = await page.evaluate(() => window.__files);
    assert.equal(files["資料.pdf"], "existing", "existing files must survive");
    assert.equal(Object.keys(files).length, 5, "four selected files saved with collision suffixes");
    assert.equal(files["資料 (4).pdf"], "file contents");
    assert(await page.evaluate(() => window.__messages.filter(message => message.type === "studylog-bridge:download").every(message => message.url.startsWith("data:") || (message.rejectHtml && message.fallbackName))), "server downloads reject login pages and keep the link's name as a fallback");
    await dialog.locator("[data-show-folder]").click();
    assert.equal(await page.evaluate(() => window.__messages.at(-1).id), await page.evaluate(() => window.__downloadId), "open the folder of the last saved file");
    assert.equal(await dialog.locator("[data-item]:checked").count(), 4, "only failures remain selected");
    assert.match(await dialog.locator("[data-errors]").textContent(), /HTML/);
    retry = true;
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("2件を保存しました"));
    assert.equal(await dialog.locator("[data-item]:checked").count(), 2, "successful retries are deselected");

    await go(0);
    await dialog.locator('[data-date="2026-09-29"]').check();
    assert(await dialog.locator("[data-save]").isDisabled(), "changed filters cannot save stale results");
    await go(3);
    assert.equal(await dialog.locator(".is-next").getAttribute("data-load"), "", "changed dates highlight refresh instead of save");
    assert(await dialog.locator("[data-item]").first().isDisabled(), "old items cannot be selected before refreshing");
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.includes("/ 12件"));
    assert(materialRequests.includes("101:12"), "dates in a separate table cell are associated with that row's directory link");
    assert.equal(await dialog.locator("[data-round]").count(), 0, "do not ask for courses absent from the selected day's timetable");
    assert.equal(await dialog.locator("[data-item-date]").count(), 2, "each selected date has one shared heading");
    await dialog.locator('[data-course-none="101"]').first().click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 1, "course actions cover every selected date and preserve the other course's failure");
    await dialog.locator('[data-course-all="101"]').first().click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 9, "selecting a course includes its materials from both dates");
    await dialog.locator("[data-none]").click();
    assert.equal(await dialog.locator(".is-next").getAttribute("data-item-step"), "", "empty selection highlights the items section");
    await dialog.locator('[data-item="4"]').check();
    assert.match(await dialog.locator("[data-item-group]").filter({ has: page.locator('[data-item="4"]') }).locator("[data-group-count]").innerText(), /^1 \/ 4/);
    await dialog.locator('[data-item="5"]').check();
    await dialog.locator("[data-forward]").click();
    await dialog.locator("[data-folder-options] summary").click();
    await dialog.locator("[data-group]").selectOption("course");
    assert.match(await dialog.locator("[data-path-preview]").innerText(), /^ダウンロード \/ (?:数学_101|英語_202)$/, "course grouping creates a course folder inside the download folder");
    const beforeCourseSave = await page.evaluate(() => Object.keys(window.__files));
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.startsWith("0 /"));
    assert.equal(await dialog.locator(".is-next").count(), 0, "completed save does not highlight an unnecessary next action");
    assert.match(await dialog.locator("[data-next]").innerText(), /保存が完了/);
    assert.equal(await dialog.getAttribute("data-completed"), "true", "successful save displays completion state");
    assert.equal(await dialog.locator(".studylog-download-page").getAttribute("aria-busy"), "false", "completed save releases busy state");
    const courseFiles = await page.evaluate(before => Object.keys(window.__files).filter(key => !before.includes(key)), beforeCourseSave);
    assert.deepEqual(courseFiles.sort(), ["数学_101/資料 (1).pdf", "数学_101/資料.pdf"], "course folders are created automatically and same-name files are kept");
    await go(3);
    await dialog.locator('[data-item="0"]').check();
    await go(4);
    await dialog.locator("[data-group]").selectOption("date");
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.startsWith("0 /"));
    assert.equal(await page.evaluate(() => window.__files["2026-09-28/資料.pdf"]), "file contents", "automatic date subfolder");
    await go(3);
    await dialog.locator('[data-item="8"]').check();
    await go(4);
    await dialog.locator("[data-group]").selectOption("course");
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.startsWith("0 /"));
    assert.equal(await page.evaluate(() => window.__files["英語_202/資料.pdf"]), "file contents", "automatic course subfolder");

    await go(1);
    await dialog.locator('[data-class="202"]').uncheck();
    await go(3);
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.includes("/ 8件"));
    assert(!await dialog.locator("[data-items]").innerText().then(value => value.includes("英語")), "course filter applies");
    await go(0);
    await dialog.locator("[data-add-date]").fill("2026-10-01");
    await dialog.locator("[data-date-add]").click();
    assert(await dialog.locator('[data-date="2026-10-01"]').isChecked(), "additional native date selection");
    await go(4);
    await dialog.locator("[data-group]").selectOption("none");
    await dialog.locator("[data-folder-input]").fill("授業資料");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "ダウンロード / 授業資料", "the destination preview follows the folder name");
    await dialog.locator("[data-folder-input]").fill("");
    assert.equal(await dialog.locator("[data-path-preview]").innerText(), "ダウンロード", "an empty folder name saves directly under downloads");
    await dialog.locator("[data-folder-input]").blur();
    await page.setViewportSize({ width: 375, height: 667 });
    const box = await dialog.boundingBox();
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= 375 && box.y + box.height <= 667, "modal fits mobile");
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), true);
    await go(3);
    assert.equal(await dialog.locator(".studylog-download-item-grid").first().evaluate(el => getComputedStyle(el).gridTemplateColumns.split(" ").length), 1, "narrow cards use one column");
    assert.equal(await dialog.locator(".studylog-download-page").evaluate(el => el.scrollWidth <= el.clientWidth), true, "card contents do not overflow a narrow page");
    await go(4);
    if (process.env.STUDYLOG_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_SCREENSHOT });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert(await page.getByRole("button", { name: "2026-09-28の配布物を一括保存", exact: true }).evaluate(el => el === document.activeElement), "restore focus");

    await page.getByRole("button", { name: "2026-09-30の配布物を一括保存", exact: true }).click();
    await dialog.locator("[data-forward]").click();
    await dialog.locator("[data-forward]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("授業回を選択してください"));
    await dialog.locator('[data-page="2"]').waitFor({ state: "visible" });
    assert.equal(await dialog.locator("[data-errors]").innerText(), "", "missing date mapping is a selection step, not an unrecoverable error");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-round-step"), "");
    const roundSelect = dialog.locator('[data-round="2026-09-30:303"]');
    assert.equal(await roundSelect.inputValue(), "", "do not guess a directory from timetable order");
    assert(!materialRequests.includes("303:31"), "unmapped materials wait for the user's round selection");
    await roundSelect.selectOption("31");
    assert.equal(await dialog.locator(".is-next").getAttribute("data-forward"), "");
    await dialog.locator("[data-forward]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    await dialog.locator('[data-page="3"]').waitFor({ state: "visible" });
    assert(materialRequests.includes("303:31"));
    assert.equal(await roundSelect.inputValue(), "31", "retain the date/course round selection after loading");
    if (process.env.STUDYLOG_CALENDAR_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_CALENDAR_SCREENSHOT });
    await page.keyboard.press("Escape");

    await visit("/lms/class/303/31/");
    // This fixture's fetched markup is also the visible directory.
    await page.getByRole("button", { name: "この回の配布物を一括保存", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    assert.equal(await dialog.locator("[data-page]:visible").getAttribute("data-page"), "3", "direct round starts at materials");
    await go(0);
    assert(await dialog.locator('[data-date="@current"]').isChecked(), "undated directory remains downloadable directly");
    await dialog.locator('[data-date="@current"]').uncheck();
    assert.equal(await dialog.locator(".is-next").getAttribute("data-date-step"), "", "missing date guides the user back to date selection");
    assert(await dialog.locator("[data-load]").isDisabled());
    await dialog.locator('[data-date="@current"]').check();
    await go(1);
    await dialog.locator('[data-class="303"]').uncheck();
    assert.equal(await dialog.locator(".is-next").getAttribute("data-course-step"), "", "missing course highlights the visible course choices");
    await dialog.locator('[data-class="303"]').check();
    await go(3);
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="0"]').check();
    await dialog.locator("[data-forward]").click();
    delayFile = true;
    await dialog.locator("[data-save]").click();
    await dialog.locator("[data-cancel]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("処理を中止"));
    assert.equal(await dialog.locator("[data-item]:checked").count(), 1, "canceled item remains selected");
    await page.keyboard.press("Escape");

    await visit("/lms/class/101/11/");
    await page.evaluate(async () => {
      const stored = (await chrome.storage.local.get("studylogBridgeSnapshotV1")).studylogBridgeSnapshotV1;
      stored.directories.push({ classId: "101", directoryId: "13", lessonDate: "2026-09-28" });
      await chrome.storage.local.set({ studylogBridgeSnapshotV1: stored });
      const header = document.createElement("div");
      header.id = "native-directory-header";
      header.innerHTML = '<a class="a-open-contents" directory_id="11" href="/lms/class/101/11/">第1回：配布物を展開</a><a class="a-open-contents" directory_id="13" href="/lms/class/101/13/">同日の別の回</a>';
      document.querySelector("#div-class-contents").before(header);
      window.__nativeToggleClicks = 0;
      header.addEventListener("click", () => window.__nativeToggleClicks++);
    });
    const roundButton = page.getByRole("button", { name: "この回の配布物を一括保存", exact: true });
    await page.waitForFunction(() => document.querySelector('.a-open-contents[directory_id="11"]')?.nextElementSibling?.matches(".studylog-download-near-toggle"));
    assert.equal(await roundButton.count(), 1, "one button beside the current directory's expansion link");
    assert.equal(await page.locator("#div-class-contents > .studylog-download-button").count(), 0, "remove the fallback button after the expansion link renders");
    assert.equal(await roundButton.innerText(), "", "the directory button shows only the download icon");
    const buttonBox = await roundButton.boundingBox();
    assert(buttonBox.x >= 0 && buttonBox.x + buttonBox.width <= 375, "directory button fits a narrow viewport");
    if (process.env.STUDYLOG_DIRECTORY_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_DIRECTORY_SCREENSHOT });
    const beforeRequests = requests.length;
    await roundButton.click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    assert.equal(await dialog.locator("h2").innerText(), "この回の配布物を保存");
    assert(!requests.slice(beforeRequests).includes("/lms/class/101/13/"), "opening a round never fetches a different round on the same date");
    assert(!await dialog.locator("[data-items]").innerText().then(value => value.includes("13")), "only current-round materials are selected");
    assert.equal(await page.evaluate(() => window.__nativeToggleClicks), 0, "bulk button must not activate the native expansion action");
    await page.keyboard.press("Escape");
    assert(await roundButton.evaluate(el => el === document.activeElement));
    await page.evaluate(() => {
      document.querySelector("#div-class-contents").setAttribute("directory_id", "13");
      document.querySelector("#div-class-contents").innerHTML = '<a href="/lms/file/13/one" download="資料.pdf">資料 13</a>';
    });
    await page.waitForFunction(() => document.querySelector('.a-open-contents[directory_id="13"]')?.nextElementSibling?.matches(".studylog-download-near-toggle"));
    assert.equal(await roundButton.count(), 1, "move the button when the directory changes without navigation");
    await roundButton.click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "1 / 1件を選択");
    assert.match(await dialog.locator("[data-items]").innerText(), /資料 13/);
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      document.querySelector("#native-directory-header").innerHTML = '<b class="x-directory-name">第2回</b>';
      const heading = document.createElement("div");
      heading.className = "panel-heading cf";
      heading.innerHTML = '<i class="mark"></i>第2回 - 教材一覧<button type="button" class="studylog-course-section-toggle">▾ 折りたたむ</button>';
      document.querySelector("#div-class-contents").prepend(heading);
    });
    await page.waitForFunction(() => document.querySelector("#div-class-contents .panel-heading .studylog-download-button"));
    assert.equal(await roundButton.count(), 1, "active round's plain text label places the button in the materials heading");
    assert.equal(await page.locator("#native-directory-header .studylog-download-button").count(), 0);
    await page.waitForFunction(() => document.querySelector("#div-class-contents .panel-heading .studylog-download-directory + .studylog-memo-lesson + .studylog-course-section-toggle"));
    assert(await roundButton.evaluate(button => button.nextElementSibling?.matches(".studylog-memo-lesson") && button.nextElementSibling.nextElementSibling?.matches(".studylog-course-section-toggle")), "place the save button after the heading text with the course memo on its right");
    const lessonMemo = page.locator(".studylog-memo-lesson");
    assert.equal(await lessonMemo.count(), 1, "show one course memo button on the lesson page");
    assert.equal(await lessonMemo.getAttribute("data-memo-key"), "studylogQuickMemoV1:course:101", "lesson memo uses the same key as the calendar course memo");
    await lessonMemo.click();
    await page.locator("#studylog-quick-memo textarea").fill("授業ページのメモ");
    await page.locator("#studylog-quick-memo footer [data-memo-close]").click();
    await page.waitForFunction(async () => (await chrome.storage.local.get("studylogQuickMemoV1:course:101"))["studylogQuickMemoV1:course:101"] === "授業ページのメモ");
    await lessonMemo.click();
    assert.equal(await page.locator("#studylog-quick-memo textarea").inputValue(), "授業ページのメモ", "reopen the saved course memo from the lesson page");
    await page.locator("#studylog-quick-memo footer [data-memo-close]").click();
    await roundButton.click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "1 / 1件を選択");
    assert.match(await dialog.locator("[data-items]").innerText(), /資料 13/);
    await page.keyboard.press("Escape");
    // 実ブラウザーで確認した名前付き閲覧リンク + 「.」の保存リンクと画像。
    const expectedNames = ["脆弱性検査技術_第１回.pdf", "脆弱性検査技術第1回補足スライド.pdf", "参考_CSIRT人材の定義と役割ver2.1.pdf", "参考_脆弱性診断士（プラットフォーム）スキルマップ1.0.pdf", "error画面の例.png", "download属性の資料.pdf", "補足ノート.pdf"];
    await page.evaluate(names => {
      const keys = ["xtYzYEAjhR", "vYpsYjfP37", "U8UWx7N4pS", "pHGVzsKtpz"];
      document.querySelector("#div-class-contents").innerHTML = keys.map((key, index) => `<div class="display-block"><a href="/portal/lmsinc/gxFileView.php?classId=101&fileKey=${key}">${names[index]}</a><span><a href="/lms/file/${key}/">.</a></span></div>`).join("")
        + `<a href="https://outside.example/portal/lmsinc/gxFileView.php?fileKey=MBYUMSmNpZ">別のファイル.pdf</a><a href="/lms/file/MBYUMSmNpZ/">.</a><a class="x-fancy" href="/lms/file/MBYUMSmNpZ/" title="${names[4]}"><span><img alt="${names[4]}"></span></a>`
        + `<a href="/lms/file/downloadKey/" download="${names[5]}">ダウンロード</a><a href="/lms/content/101/file/names/">${names[6]}</a>`;
    }, expectedNames);
    delayFile = false;
    const nameRequestStart = requests.length;
    await roundButton.click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "7 / 7件を選択");
    assert.deepEqual(await dialog.locator("[data-items] .studylog-download-item-title").allTextContents(), expectedNames, "use matching file keys, image metadata, download attributes and wrapper labels instead of dots or opaque IDs");
    assert(!requests.slice(nameRequestStart).some(url => url.includes("gxFileView.php")), "name lookup uses the document without opening viewer pages");
    await dialog.locator("[data-forward]").click();
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("7件を保存しました"));
    const namedFiles = await page.evaluate(() => window.__files);
    for (const name of expectedNames) assert.equal(namedFiles[`${name}`], "named file contents", "DOM filename is used when no Content-Disposition is returned");
    await page.keyboard.press("Escape");

    // 日付ごとの名前・URLのみの教材・自動取得・授業ごとの失敗表示。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      document.querySelector("#div-class-contents").innerHTML = '<a href="/lms/file/downloadKey/" download="資料.pdf">資料.pdf</a><a href="https://example.org/lesson?q=1&amp;x=2">授業サイト</a><p>https://text.example/notes</p><a href="/lms/content/101/url/resource/">URL教材</a><a href="javascript:alert(1)">無効</a>';
    });
    const urlRequestStart = requests.length;
    await roundButton.click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    assert.equal(await dialog.locator(".studylog-download-url").count(), 3);
    assert.equal(await dialog.locator('.studylog-download-url[href="https://example.org/lesson?q=1&x=2"]').count(), 1);
    const skipUrls = dialog.locator('[data-course-skip-url="101"]');
    await skipUrls.click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 1, "only link items are excluded");
    assert(await dialog.locator("[data-item]").first().isChecked(), "files stay selected");
    await dialog.locator("[data-item]").first().uncheck();
    await skipUrls.click();
    assert.equal(await dialog.locator("[data-item]:checked").count(), 0, "excluding links never selects a file the user unchecked");
    await dialog.locator('[data-course-all="101"]').click();
    await go(4);
    await dialog.locator("[data-naming]").selectOption("date-course");
    assert.equal(await dialog.locator("[data-name-preview]").innerText(), "2026-09-28_数学_資料.pdf");
    const previewBox = await dialog.locator("[data-name-preview]").boundingBox();
    const namingFooter = await dialog.locator("footer").boundingBox();
    assert(previewBox.y + previewBox.height < namingFooter.y, "the naming preview is visible above the footer on desktop");
    await go(3);
    if (process.env.STUDYLOG_LINKS_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_LINKS_SCREENSHOT });
    const downloadPromise = page.waitForEvent("download");
    await dialog.locator("[data-shortcut]").first().click();
    const shortcut = await downloadPromise;
    assert.equal(shortcut.suggestedFilename(), "2026-09-28_数学_授業サイト.url");
    assert.equal(fs.readFileSync(await shortcut.path(), "utf8"), "[InternetShortcut]\r\nURL=https://example.org/lesson?q=1&x=2\r\n");
    assert.equal(await dialog.locator("[data-item]:checked").count(), 4, "a browser download request is not counted as a completed folder save");
    await go(4);
    if (process.env.STUDYLOG_NAMING_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_NAMING_SCREENSHOT });
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("4件を保存しました"));
    const shortcutFiles = await page.evaluate(() => window.__files);
    assert.equal(shortcutFiles["2026-09-28_数学_資料.pdf"], "named file contents");
    const savedLink = shortcutFiles["2026-09-28_数学_授業サイト.html"];
    assert.match(savedLink, /charset="utf-8"/);
    assert.match(savedLink, /https:\/\/example.org\/lesson\?q=1&amp;x=2/);
    assert.match(savedLink, /default-src 'none'/);
    assert.equal(await page.evaluate(html => new DOMParser().parseFromString(html, "text/html").querySelector("a").href, savedLink), "https://example.org/lesson?q=1&x=2", "saved HTML opens with the original URL, including query parameters");
    assert.match(shortcutFiles["2026-09-28_数学_参考サイト.html"], /https:\/\/reference.example\/guide/);
    assert.match(shortcutFiles["2026-09-28_数学_text.example.html"], /https:\/\/text.example\/notes/);
    assert(!Object.keys(shortcutFiles).some(key => key.endsWith(".url")), "bulk saving keeps URLs as HTML links; .url files are a separate explicit download");
    assert(!requests.slice(urlRequestStart).some(url => url === "/guide" || url === "/lesson" || url === "/notes"), "shortcut saving does not fetch the external URL");
    await page.keyboard.press("Escape");

    failEnglish = true;
    const priorUnresolvedRequests = materialRequests.filter(key => key === "303:31").length;
    await visit("/lms/");
    await page.getByRole("button", { name: "2026-09-28の配布物を一括保存", exact: true }).click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    assert.equal(await dialog.locator("[data-page]:visible").getAttribute("data-page"), "0", "automatic retrieval keeps the current menu");
    await go(3);
    const failedLesson = dialog.locator("[data-unavailable]").filter({ hasText: "取得できませんでした" });
    assert.match(await failedLesson.innerText(), /取得できませんでした/);
    assert.match(await failedLesson.locator("xpath=ancestor::section[@data-item-group]").innerText(), /英語/);
    assert.match(await dialog.locator("[data-unavailable]").filter({ hasText: "授業回が未選択" }).innerText(), /含めず保存/);
    assert(await dialog.locator("[data-forward]").isEnabled(), "an unresolved course cannot block already retrieved materials");
    await go(2);
    assert.equal(await dialog.locator("[data-forward]").innerText(), "取得済みの配布物へ進む");
    await dialog.locator("[data-forward]").click();
    assert.equal(await dialog.locator("[data-page]:visible").getAttribute("data-page"), "3");
    assert.equal(await dialog.locator("[data-error-details]").getAttribute("open"), null, "technical failure details are collapsed");
    if (process.env.STUDYLOG_FAILURE_SCREENSHOT) await page.screenshot({ path: process.env.STUDYLOG_FAILURE_SCREENSHOT });
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="0"]').check();
    await dialog.locator("[data-forward]").click();
    assert.match(await dialog.locator("[data-save-summary]").innerText(), /未選択.*含まれません/);
    assert(await dialog.locator("[data-save]").isEnabled());
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("1件を保存しました"));
    assert.equal(materialRequests.filter(key => key === "303:31").length, priorUnresolvedRequests, "partial saving never fetches or guesses the unresolved round");
    await go(0);
    const autoRequestStart = materialRequests.length;
    await dialog.locator('[data-date="2026-09-29"]').check();
    await dialog.locator('[data-date="2026-09-28"]').uncheck();
    await go(1);
    assert.equal(await dialog.locator("[data-class]").count(), 1, "changing to a single day removes courses exclusive to the old day");
    assert.equal(await dialog.locator('[data-class="101"]').count(), 1);
    await go(0);
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択" && document.querySelector("[data-items]")?.textContent.includes("資料 12"));
    assert.deepEqual(materialRequests.slice(autoRequestStart), ["101:12"], "rapid date changes produce one retrieval for the final selection");
    await go(3);
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="0"]').check();
    await go(4);
    await dialog.locator("[data-naming]").selectOption("date");
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent.startsWith("0 /"));
    assert.equal(await page.evaluate(() => window.__files["2026-09-29_資料.pdf"]), "file contents", "naming applies to the response filename using the selected lesson date");
    await page.keyboard.press("Escape");
    await visit("/lms/class/101/11/?module=quiz");
    assert.equal(await page.locator(".studylog-download-button").count(), 0, "quiz mode has no bulk UI");
    // 2026/10/1の実サイト: カレンダーは空の03を指し、同日の04に配布物がある。実施単元は文字だけ。
    cloudFixture = true;
    await page.goto("https://portal.iwasaki.ac.jp/lms/");
    await page.evaluate(async () => {
      await chrome.storage.local.set({ studylogBridgeSnapshotV1: {
        academicYear: 2026, collectedAt: new Date().toISOString(), reports: [],
        courses: [{ classId: "10238", name: "クラウドコンピューティングⅡ" }],
        directories: [{ classId: "10238", directoryId: "172342", title: "03_仮想化技術(1)", lessonDate: "2026-10-01" }],
        timetableSlots: [{ classId: "10238", directoryId: "172342", date: "2026-10-01", period: 4 }]
      } });
    });
    for (const name of scripts) await page.addScriptTag({ path: path.join(root, name) });
    await page.waitForFunction(() => document.querySelector("#studylog-bridge-root")?.dataset.ready === "true");
    const cloudRequestStart = materialRequests.length;
    await page.getByRole("button", { name: "2026-10-01の配布物を一括保存", exact: true }).click();
    await go(3);
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-item]") && document.querySelector("#studylog-bulk-download")?.dataset.busy === "false");
    assert.equal(await dialog.locator("[data-item]").count(), 4, "a fresh snapshot with a direct calendar link must still retrieve sibling units on the same date");
    assert.deepEqual(materialRequests.slice(cloudRequestStart), ["10238:172342", "10238:172343"], "fetch both explicit same-day units once, excluding other dates and ambiguous duplicate titles");
    assert.match(await dialog.locator("[data-items]").innerText(), /VMware Workstation Pro 25H2 のインストール\.pdf/);
    assert.match(await dialog.locator("[data-items]").innerText(), /sample\.zip/);
    assert.equal(await dialog.locator("[data-round]").count(), 0, "plain-text units with unique exact titles need no manual selection");
    assert.equal(await dialog.locator("[data-unavailable]").count(), 0, "an empty sibling unit must not claim no materials when the course has a PDF and URLs");
    await go(4);
    await dialog.locator("[data-folder-options] summary").click();
    await dialog.locator("[data-group]").selectOption("course");
    const destinationName = dialog.locator("[data-path-preview]");
    assert.equal(await destinationName.innerText(), "ダウンロード / クラウドコンピューティングⅡ_10238");
    await page.setViewportSize({ width: 375, height: 667 });
    assert(await dialog.locator(".studylog-download-page").evaluate(el => el.scrollWidth <= el.clientWidth), "long destination names and buttons fit narrow screens");
    if (process.env.STUDYLOG_DESTINATION_SCREENSHOT) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await destinationName.scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.STUDYLOG_DESTINATION_SCREENSHOT });
      await page.emulateMedia({ reducedMotion: "no-preference" });
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await go(3);
    await dialog.locator("[data-none]").click();
    assert.match(await dialog.locator("[data-selection-summary]").innerText(), /4件の配布物/, "retrieved count remains correct when items are deselected or saved");
    assert.equal(await dialog.locator("[data-count]").innerText(), "0 / 4件を選択");
    assert.equal(await dialog.locator("[data-unavailable]").count(), 0, "deselection never means there are no saveable materials");
    await go(0);
    await dialog.locator("[data-add-date]").fill("2026-10-08");
    await dialog.locator("[data-date-add]").click();
    await dialog.locator('[data-date="2026-10-01"]').uncheck();
    await go(3);
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("#studylog-bulk-download [data-unavailable]"));
    assert.equal(await dialog.locator("[data-unavailable]").count(), 1, "a genuinely empty date/course still shows one small empty message");
    assert.match(await dialog.locator("[data-unavailable]").innerText(), /保存できる配布物・URLはありません/);
    await page.keyboard.press("Escape");
    // 保存先のフォルダー名・分け方・命名規則は、開き直しても復元する。
    await page.getByRole("button", { name: "2026-10-01の配布物を一括保存", exact: true }).click();
    await go(4);
    assert(await dialog.locator("[data-folder-options]").evaluate(el => el.open), "folder options open when grouping is already in use");
    await dialog.locator("[data-folder-input]").fill("授業資料");
    await dialog.locator("[data-folder-input]").blur();
    await dialog.locator("[data-group]").selectOption("course");
    await dialog.locator("[data-naming]").selectOption("date-course");
    await page.keyboard.press("Escape");
    assert.deepEqual(await page.evaluate(async () => (await chrome.storage.local.get("studylogDownloadSettingsV1")).studylogDownloadSettingsV1), { folder: "授業資料", group: "course", naming: "date-course" });
    await page.getByRole("button", { name: "2026-10-01の配布物を一括保存", exact: true }).click();
    await go(3);
    await dialog.locator("[data-load]").click();
    await page.waitForFunction(() => document.querySelector("[data-count]")?.textContent === "4 / 4件を選択");
    await dialog.locator("[data-none]").click();
    await dialog.locator('[data-item="1"]').check();
    await go(4);
    assert.equal(await dialog.locator("[data-folder-input]").inputValue(), "授業資料", "remember the folder name");
    assert.equal(await dialog.locator("[data-group]").inputValue(), "course", "remember folder grouping");
    assert.equal(await dialog.locator("[data-naming]").inputValue(), "date-course", "remember naming preferences");
    await page.setViewportSize({ width: 375, height: 800 });
    if (process.env.STUDYLOG_FOLDER_SCREENSHOT) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await dialog.locator("[data-folder-input]").scrollIntoViewIfNeeded();
      await page.screenshot({ path: process.env.STUDYLOG_FOLDER_SCREENSHOT });
    }
    await dialog.locator("[data-save]").click();
    await page.waitForFunction(() => document.querySelector("[data-status]")?.textContent.includes("1件を保存しました"));
    assert.match(await page.evaluate(() => window.__files["授業資料/クラウドコンピューティングⅡ_10238/2026-10-01_クラウドコンピューティングⅡ_VMware.exe.html"]), /drive\.google\.com\/installer/, "restored folder and naming are used for an actual save");
    await page.keyboard.press("Escape");
    assert.deepEqual(errors, []);
    console.log("bulk download browser smoke passed");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
