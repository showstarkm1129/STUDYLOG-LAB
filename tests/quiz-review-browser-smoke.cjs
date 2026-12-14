const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const defaultRoot = path.resolve(__dirname, "..");
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || defaultRoot);
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const scripts = manifest.content_scripts[0].js;
const styles = manifest.content_scripts[0].css;

assert(scripts.includes("quiz-review.js"), "manifest registers quiz-review.js");
assert(styles.includes("quiz-review.css"), "manifest registers quiz-review.css");
assert(scripts.indexOf("quiz-import.js") < scripts.indexOf("quiz-review.js"), "quiz-review.js loads after quiz-import.js");
assert(scripts.indexOf("quiz-review.js") < scripts.indexOf("quiz-settings.js"), "quiz-review.js loads before quiz-settings.js");
assert(scripts.indexOf("quiz-review.js") < scripts.indexOf("content.js"), "quiz-review.js loads before content.js");

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-quiz-review-"));

function pageControllerHtml(page, totalPages) {
  const pageLinks = Array.from({ length: totalPages }, (_, idx) => {
    const n = idx + 1;
    return n === page
      ? `<span class="disabled"><a class="a-move-page" page_number="${n}" href="#">${n}</a></span>`
      : `<a class="a-move-page" page_number="${n}" href="#">${n}</a>`;
  }).join("");
  return `<div id="page_controller">${pageLinks}<a class="a-send-answers" href="#">次のページへ進む</a></div>`;
}

function page1Form({ totalPages = 2, prefillWritten = false } = {}) {
  return `<form id="form-answers" method="post" action="/lms/plugin/quiz/view/80857">
    <input type="hidden" name="page_number" value="2">
    <input type="hidden" name="prev_page_number" value="1">
    <input type="hidden" name="quiz_id" value="80857">
    <input type="hidden" name="content_id" value="5501">
    <input type="hidden" name="plugin_id" value="12">
    <div class="qtype-1"><table class="table-quiz"><tr>
      <td class="do_table"><strong>1</strong></td>
      <td class="do_table question_area">
        <div class="div-instructions">第1問: 学習の振り返りを記述してください。</div>
        <textarea name="answers[101]">${prefillWritten ? "記述式の回答です\n2行目" : ""}</textarea>
      </td>
    </tr></table></div>
    <div class="qtype-2"><table class="table-quiz"><tr>
      <td class="do_table"><strong>2</strong></td>
      <td class="do_table question_fill">
        <div class="div-instructions">第2問: 空欄 (1) と (2) を埋めてください。</div>
        <div>
          (1) <input type="text" name="answers[102][0]" value="">
          (2) <input type="text" name="answers[102][1]" value="">
        </div>
      </td>
    </tr></table></div>
    <div class="qtype-3"><table class="table-quiz"><tr>
      <td class="do_table"><strong>3</strong></td>
      <td class="do_table question_choice">
        <div class="div-instructions">第3問: 正しい選択肢を1つ選んでください。</div>
        <label><input type="radio" name="answers[103]" value="A">選択肢A</label>
        <label><input type="radio" name="answers[103]" value="B">選択肢B</label>
      </td>
    </tr></table></div>
    ${pageControllerHtml(1, totalPages)}
  </form>`;
}

function page2Form() {
  return `<form id="form-answers" method="post" action="/lms/plugin/quiz/view/80857">
    <input type="hidden" name="page_number" value="3">
    <input type="hidden" name="prev_page_number" value="2">
    <input type="hidden" name="quiz_id" value="80857">
    <input type="hidden" name="content_id" value="5501">
    <input type="hidden" name="plugin_id" value="12">
    <div class="qtype-4"><table class="table-quiz"><tr>
      <td class="do_table"><strong>4</strong></td>
      <td class="do_table question_choice">
        <div class="div-instructions">第4問: 当てはまるものをすべて選んでください。</div>
        <label><input type="checkbox" name="answers[201][]" value="1">項目1</label>
        <label><input type="checkbox" name="answers[201][]" value="2">項目2</label>
        <label><input type="checkbox" name="answers[201][]" value="3">項目3</label>
      </td>
    </tr></table></div>
    <div class="qtype-5"><table class="table-quiz"><tr>
      <td class="do_table"><strong>5</strong></td>
      <td class="do_table question_select">
        <div class="div-instructions">第5問: プランを選択してください。</div>
        <select name="answers[202]">
          <option value="">選んでください</option>
          <option value="opt1">プランA</option>
          <option value="opt2">プランB</option>
        </select>
      </td>
    </tr></table></div>
    <div class="qtype-6"><table class="table-quiz"><tr>
      <td class="do_table"><strong>6</strong></td>
      <td class="do_table question_file">
        <div class="div-instructions">第6問: 既存レポートファイル</div>
        <a href="/lms/file/555">提出レポート.pdf</a>
        <input type="file" name="file_203">
      </td>
    </tr></table></div>
    <div class="qtype-7"><table class="table-quiz"><tr>
      <td class="do_table"><strong>7</strong></td>
      <td class="do_table question_file">
        <div class="div-instructions">第7問: Dropzone 添付図</div>
        <div class="dropzone"><div class="dz-preview"><span data-dz-name="diagram.png">diagram.png</span></div></div>
      </td>
    </tr></table></div>
    <div class="qtype-8"><table class="table-quiz"><tr>
      <td class="do_table"><strong>8</strong></td>
      <td class="do_table question_area">
        <div class="div-instructions">第8問: 自由記述（任意）</div>
        <textarea name="answers[205]"></textarea>
      </td>
    </tr></table></div>
    ${pageControllerHtml(2, 2)}
  </form>`;
}

function wrapQuizHtml({ title, bodyHtml }) {
  return `<!doctype html>
  <html lang="ja">
  <head>
    <meta charset="utf-8">
    <title>${title}</title>
    <style>
      body { font: 14px sans-serif; margin: 20px; }
      .table-quiz { width: 100%; border-collapse: collapse; margin-bottom: 12px; }
      .table-quiz td { border: 1px solid #ddd; padding: 8px; }
      .alert { padding: 12px; margin-bottom: 16px; border: 1px solid #faebcc; background: #fcf8e3; color: #8a6d3b; }
    </style>
  </head>
  <body class="quiz-do">
    <h1>(D)第10回ダイジェスト</h1>
    <div id="div-questions">${bodyHtml}</div>
  </body>
  </html>`;
}

function submitBodyHtml({ quizId = "80857", contentId = "5501", pluginId = "12" } = {}) {
  return `
    <div class="alert alert-warning">
      <p>解答を完了しました。下の「提出」ボタンを押すと提出されます。ページに戻って見直しをして再解答することもできます。</p>
    </div>
    <form id="form-quiz" method="post" action="/lms/plugin/quiz/view/${quizId}">
      <input type="hidden" name="action" value="send_quiz">
      <input type="hidden" name="quiz_id" value="${quizId}">
      <input type="hidden" name="content_id" value="${contentId}">
      <input type="hidden" name="plugin_id" value="${pluginId}">
      <input type="hidden" name="retry" value="0">
      <input type="hidden" name="timeover" value="0">
      <input type="hidden" name="csrf_token" value="test-token">
      <div id="page_controller">
        <a class="a-retry-quiz" href="#">１ページに戻って見直しをします</a>
        <a class="a-send-quiz" href="#">提出</a>
      </div>
    </form>
  `;
}

(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });

  try {
    let [sw] = context.serviceWorkers();
    if (!sw) sw = await context.waitForEvent("serviceworker");
    const extId = new URL(sw.url()).host;

    let currentMode = "p1";
    const ajaxRequests = [];

    await context.route("https://portal.iwasaki.ac.jp/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/lms/" && url.searchParams.get("action") === "plugin_quiz_student_ajax_page_question_list") {
        const pageNum = url.searchParams.get("page_number");
        const quizId = url.searchParams.get("quiz_id");
        ajaxRequests.push({ quizId, pageNum });
        if (quizId === "90001") {
          return route.fulfill({ contentType: "text/html", body: page1Form({ totalPages: 1, prefillWritten: true }) });
        }
        // Intentionally return empty Page 1 from server so mergeEntries verifies cached recent answers aren't lost.
        if (pageNum === "1") {
          return route.fulfill({ contentType: "text/html", body: page1Form({ totalPages: 2 }) });
        }
        if (pageNum === "2") {
          return route.fulfill({ contentType: "text/html", body: page2Form() });
        }
      }
      if (url.pathname === "/lms/plugin/quiz/view/80857") {
        if (currentMode === "p1") {
          return route.fulfill({
            contentType: "text/html",
            body: wrapQuizHtml({ title: "(D)第10回ダイジェスト (1 / 2) | Quiz - 岩崎学園スタログ", bodyHtml: page1Form({ totalPages: 2 }) })
          });
        }
        if (currentMode === "p2") {
          return route.fulfill({
            contentType: "text/html",
            body: wrapQuizHtml({ title: "(D)第10回ダイジェスト (2 / 2) | Quiz - 岩崎学園スタログ", bodyHtml: page2Form() })
          });
        }
        return route.fulfill({
          contentType: "text/html",
          body: wrapQuizHtml({ title: "(D)第10回ダイジェスト (提出) | Quiz - 岩崎学園スタログ", bodyHtml: submitBodyHtml() })
        });
      }
      if (url.pathname === "/lms/plugin/quiz/view/90001") {
        return route.fulfill({
          contentType: "text/html",
          body: wrapQuizHtml({
            title: "単一ページテスト (提出) | Quiz - 岩崎学園スタログ",
            bodyHtml: submitBodyHtml({ quizId: "90001", contentId: "90002", pluginId: "12" })
          })
        });
      }
      if (url.pathname === "/lms/plugin/quiz/result/80857") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>クイズ結果 | Quiz</title></head><body><h1>提出完了</h1><div id="div-result">採点結果</div></body></html>`
        });
      }
      return route.fulfill({ status: 404, body: "" });
    });

    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (err) => errors.push(err.message));

    // 1. Page 1 entry recording
    currentMode = "p1";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.waitForSelector("#studylog-quiz-settings-button");

    await page.fill('textarea[name="answers[101]"]', "記述式の回答です\n2行目");
    await page.fill('input[name="answers[102][0]"]', "東京");
    await page.click('input[name="answers[103]"][value="B"]');

    await page.waitForFunction(() => {
      const raw = sessionStorage.getItem("studylogQuizReviewCacheV1");
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed?.pages?.["1"]?.some((e) => e.number === "3" && e.answered);
    });

    const cacheAfterP1 = await page.evaluate(() => JSON.parse(sessionStorage.getItem("studylogQuizReviewCacheV1")));
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "1").answered, true);
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "1").answer, "記述式の回答です\n2行目");
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "2").answered, false);
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "2").answer, "(1) 東京\n(2) 未入力");
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "3").answered, true);
    assert.equal(cacheAfterP1.pages["1"].find((e) => e.number === "3").answer, "選択肢B");

    // 2. Page 2 entry recording (checkbox, select, file a[href], dropzone)
    currentMode = "p2";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.waitForSelector('select[name="answers[202]"]');

    await page.check('input[name="answers[201][]"][value="1"]');
    await page.check('input[name="answers[201][]"][value="2"]');
    await page.selectOption('select[name="answers[202]"]', "opt1");

    await page.waitForFunction(() => {
      const raw = sessionStorage.getItem("studylogQuizReviewCacheV1");
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return parsed?.pages?.["2"]?.some((e) => e.number === "5" && e.answer.includes("プランA"));
    });

    const cacheAfterP2 = await page.evaluate(() => JSON.parse(sessionStorage.getItem("studylogQuizReviewCacheV1")));
    assert.equal(cacheAfterP2.pages["2"].find((e) => e.number === "6").answered, true);
    assert(cacheAfterP2.pages["2"].find((e) => e.number === "6").answer.includes("提出レポート.pdf"));
    assert.equal(cacheAfterP2.pages["2"].find((e) => e.number === "7").answered, true);
    assert(cacheAfterP2.pages["2"].find((e) => e.number === "7").answer.includes("diagram.png"));
    assert.equal(cacheAfterP2.pages["2"].find((e) => e.number === "8").answered, false);

    // 3. Submit confirmation screen renders merged review table
    currentMode = "submit";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.waitForSelector("#studylog-quiz-review .studylog-quiz-review-table");

    // Wait for server merge as well (both page 1 and page 2 fetched)
    await page.waitForFunction(() => document.querySelectorAll("#studylog-quiz-review tbody tr").length === 8);
    assert(ajaxRequests.some((r) => r.quizId === "80857" && r.pageNum === "1"));
    assert(ajaxRequests.some((r) => r.quizId === "80857" && r.pageNum === "2"));

    const layoutInfo = await page.evaluate(() => {
      const alert = document.querySelector("#div-questions .alert.alert-warning");
      const toolbar = document.querySelector("#studylog-quiz-export-toolbar");
      const settingsBtn = document.querySelector("#studylog-quiz-settings-button");
      const review = document.querySelector("#studylog-quiz-review");
      const formQuiz = document.querySelector("#form-quiz");
      const headings = [...review.querySelectorAll("thead th")].map((th) => th.textContent);
      const rows = [...review.querySelectorAll("tbody tr")].map((tr) => ({
        answered: tr.dataset.answered,
        cells: [...tr.cells].map((td) => td.textContent)
      }));
      return {
        alertBeforeToolbar: Boolean(alert.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING),
        toolbarBeforeReview: Boolean(toolbar.compareDocumentPosition(review) & Node.DOCUMENT_POSITION_FOLLOWING),
        reviewBeforeForm: Boolean(review.compareDocumentPosition(formQuiz) & Node.DOCUMENT_POSITION_FOLLOWING),
        settingsBtnInToolbar: toolbar.contains(settingsBtn),
        settingsBtnAboveReview: settingsBtn.getBoundingClientRect().bottom <= review.getBoundingClientRect().top + 1,
        noHorizontalOverflow: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        title: review.querySelector("#studylog-quiz-review-title")?.textContent,
        summary: review.querySelector(".studylog-quiz-review-summary")?.textContent,
        warn: review.querySelector(".studylog-quiz-review-warn-pill")?.textContent,
        headings,
        rows
      };
    });

    assert.equal(layoutInfo.alertBeforeToolbar, true);
    assert.equal(layoutInfo.toolbarBeforeReview, true);
    assert.equal(layoutInfo.reviewBeforeForm, true);
    assert.equal(layoutInfo.settingsBtnInToolbar, true);
    assert.equal(layoutInfo.settingsBtnAboveReview, true);
    assert.equal(layoutInfo.noHorizontalOverflow, true);
    assert.equal(layoutInfo.title, "回答の振り返り");
    assert.equal(layoutInfo.summary, "全 8問・回答済み 6問");
    assert.equal(layoutInfo.warn, "未回答 2問");
    assert.deepEqual(layoutInfo.headings, ["ページ", "番号", "問題文", "あなたの回答"]);

    // Q1 preserved from cache despite empty server response
    assert(layoutInfo.rows[0].cells[3].includes("記述式の回答です"));
    assert.equal(layoutInfo.rows[1].answered, "false");
    assert(layoutInfo.rows[1].cells[3].includes("(1) 東京"));
    assert(layoutInfo.rows[1].cells[3].includes("(2) 未入力"));
    assert.equal(layoutInfo.rows[2].cells[3], "選択肢B");
    assert(layoutInfo.rows[3].cells[3].includes("項目1"));
    assert(layoutInfo.rows[3].cells[3].includes("項目2"));
    assert.equal(layoutInfo.rows[4].cells[3], "プランA");
    assert(layoutInfo.rows[5].cells[3].includes("提出レポート.pdf"));
    assert(layoutInfo.rows[6].cells[3].includes("diagram.png"));
    assert.equal(layoutInfo.rows[7].answered, "false");
    assert.equal(layoutInfo.rows[7].cells[3], "未回答");

    // 4. Filter checkbox shows only unanswered rows
    await page.check('#studylog-quiz-review input[data-only-unanswered="1"]');
    assert.equal(await page.locator("#studylog-quiz-review tbody tr").count(), 2);
    await page.uncheck('#studylog-quiz-review input[data-only-unanswered="1"]');
    assert.equal(await page.locator("#studylog-quiz-review tbody tr").count(), 8);

    // 5. Toggle review feature off and on via quiz settings dialog
    await page.click("#studylog-quiz-settings-button");
    await page.waitForSelector("#studylog-quiz-settings-dialog[open]");
    await page.uncheck('#studylog-quiz-settings-dialog input[data-feature-id="review"]');
    await page.waitForFunction(() => !document.querySelector("#studylog-quiz-review"));
    assert.equal(await page.evaluate(() => sessionStorage.getItem("studylogQuizReviewCacheV1")), null);

    await page.check('#studylog-quiz-settings-dialog input[data-feature-id="review"]');
    await page.waitForSelector("#studylog-quiz-review .studylog-quiz-review-table");
    await page.click('#studylog-quiz-settings-dialog button:has-text("閉じる")');

    // 6. examDisableAll from dashboard removes panel and clears cache
    currentMode = "p1";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.fill('textarea[name="answers[101]"]', "無効化テスト");
    await page.waitForFunction(() => Boolean(sessionStorage.getItem("studylogQuizReviewCacheV1")));
    currentMode = "submit";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.waitForSelector("#studylog-quiz-review .studylog-quiz-review-table");

    const dashTab = await context.newPage();
    dashTab.on("pageerror", (err) => errors.push(err.message));
    await dashTab.goto(`chrome-extension://${extId}/dashboard.html`);
    await dashTab.click("#open-settings-menu");
    await dashTab.click("#open-display-settings-dialog");
    await dashTab.waitForSelector("#display-settings-dialog[open]");
    await dashTab.click("#quiz-features-exam-off");

    await page.waitForFunction(() => !document.querySelector("#studylog-quiz-review") && !document.querySelector("#studylog-quiz-settings-button"));
    assert.equal(await page.evaluate(() => sessionStorage.getItem("studylogQuizReviewCacheV1")), null);

    // Restore all quiz features from dashboard for remaining tests
    await dashTab.uncheck("#quiz-features-hide-controls");
    await dashTab.check("#quiz-features-all");
    await dashTab.click('[data-close-dialog="display-settings-dialog"]');
    await page.waitForSelector("#studylog-quiz-review .studylog-quiz-review-table");

    // 7. Single-page quiz omits the ページ column
    const singlePage = await context.newPage();
    singlePage.on("pageerror", (err) => errors.push(err.message));
    await singlePage.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/90001");
    await singlePage.waitForSelector("#studylog-quiz-review .studylog-quiz-review-table");
    const singleHeadings = await singlePage.evaluate(() =>
      [...document.querySelectorAll("#studylog-quiz-review thead th")].map((th) => th.textContent)
    );
    assert.deepEqual(singleHeadings, ["番号", "問題文", "あなたの回答"]);

    // 8. Result screen clears cached quiz answers
    currentMode = "p1";
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/80857");
    await page.fill('textarea[name="answers[101]"]', "結果画面で消えるべき入力");
    await page.waitForFunction(() => Boolean(sessionStorage.getItem("studylogQuizReviewCacheV1")));
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/result/80857");
    await page.waitForFunction(() => sessionStorage.getItem("studylogQuizReviewCacheV1") === null);

    assert.deepEqual(errors, []);
    console.log("ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})();
