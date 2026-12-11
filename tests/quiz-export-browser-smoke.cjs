const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { readXlsx, fromDataUrl } = require("./xlsx-read.cjs");
const { stubFolderBackground, chooseFolder, readFolder } = require("./opfs-folder.cjs");
const { assertStable } = require("./layout-shift.cjs");
const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const scripts = manifest.content_scripts[0].js;
assert(scripts.indexOf("quiz-export.js") < scripts.indexOf("content.js"));
assert(manifest.content_scripts[0].css.includes("quiz-export.css"));
assert(manifest.content_scripts[0].css.includes("save-destination.css"));
assert(scripts.indexOf("save-destination.js") < scripts.indexOf("quiz-export.js"));
const fixture = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>Quiz</title>
  <link rel="stylesheet" href="/save-destination.css"><link rel="stylesheet" href="/quiz-export.css"><style>
  body{font:14px sans-serif;padding:24px;text-align:center}
  table{border-collapse:collapse;width:100%}th,td{border:1px solid #ddd;padding:12px}th{background:#f3f4f3}
  /* 本番のBootstrap/GLEXA/Quiz CSS。拡張CSSより後に読み込まれる。 */
  table td[class*="col-"],table th[class*="col-"]{position:static;display:table-cell;float:none}
  .table-default thead th{padding:3px;background:#616264;color:white}
  footer{height:50px;width:100%;position:absolute;bottom:0;margin:0 auto}
  body.body-quiz header{margin-bottom:15px}
  fieldset{background:white;border-radius:2px;box-shadow:1px 1px 7px #ecececb8}
  legend{width:auto;margin:0 auto;color:#963;font-weight:bold}
  </style></head><body class="body-quiz">
  <h1>ダイジェスト04</h1><p>問題・正解・あなたの解答・正否・解説は次の通りです</p>
  <table class="table-default table-default-grade"><thead><tr><th>ページ</th><th>問題番号</th><th>問題</th><th>正解</th><th>解答</th><th>採点結果</th><th class="col-other"><div class="div-inner lg">解説</div></th></tr></thead>
  <tbody><tr><td rowspan="2">1</td><td>1</td><td>問題, &quot;引用&quot;<br>次の行</td><td>A</td><td>B</td><td>0点</td><td><p>説明1</p><p>説明2</p></td></tr>
  <tr><td>2</td><td>問題2</td><td>C</td><td></td><td>0点</td><td></td></tr>
  <tr><td rowspan="2">2</td><td rowspan="2">3</td><td rowspan="2">複数解答の問題</td><td>D</td><td>D</td><td>5点</td><td rowspan="2">共通解説</td></tr>
  <tr><td>E</td><td>F</td><td>0点</td></tr></tbody></table>
  ${scripts.slice(0, scripts.indexOf("content.js") + 1).map(file => `<script src="/${file}"></script>`).join("")}</body></html>`;

const questionForm = (page = 1) => `<form id="form-answers" method="post" action="/lms/plugin/quiz/view/999">
  <input type="hidden" name="page_number" value="${page + 1}"><input type="hidden" name="prev_page_number" value="${page}"><input type="hidden" name="quiz_id" value="999"><input type="hidden" name="content_id" value="997">
  <input type="hidden" name="csrf_token" value="PRIVATE_CSRF">
  <div class="qtype-1"><table class="table-quiz"><tr><td class="do_table question_intro"><div class="div-instructions">共通の説明</div></td></tr></table></div>
  <table class="table-quiz"><tr><td class="do_table">${page * 10 - 9}</td><td class="do_table question_text">
    <div class="div-instructions"><p>記述問題, &quot;引用&quot;</p><p>次の行</p></div>
    <input name="answers[text]" type="text" value="PRIVATE_TYPED"><input name="answer_times[text]" value="PRIVATE_TIME" type="hidden"></td></tr></table>
  <table class="table-quiz"><tr><td class="do_table">${page * 10 - 8}</td><td class="do_table question_choice">
    <div class="div-instructions">選択問題</div>
    <label><input name="answers[choice]" type="radio" value="PRIVATE_SELECTED" checked>A. Alpha</label>
    <input id="choice-b" name="answers[choice]" type="radio" value="PRIVATE_UNSELECTED"><label for="choice-b">B. Beta</label></td></tr></table>
  <table class="table-quiz"><tr><td class="do_table">${page * 10 - 7}</td><td class="do_table question_area">
    <div class="div-instructions">長文問題</div><textarea name="answers[area]">PRIVATE_TEXTAREA</textarea></td></tr></table>
  <table class="table-quiz"><tr><td class="do_table">${page * 10 - 6}</td><td class="do_table question_select">
    <div class="div-instructions">プルダウン問題</div><select name="answers[select]"><option value="">選んでください</option><option value="PRIVATE_OPTION_A">First</option><option value="PRIVATE_OPTION_B" selected>Second</option></select></td></tr></table>
  <div id="page_controller"><a class="a-move-page" page_number="1" href="#">1</a><a class="a-move-page" page_number="2" href="#">2</a><a class="a-move-page" page_number="3" href="#">3</a><span class="disabled"><a class="a-move-page" page_number="4" href="#">4</a></span></div>
  </form>`;
const questionFixture = `<!doctype html><html><head><meta charset="utf-8"><title>練習クイズ (1 / 3) | Quiz</title><link rel="stylesheet" href="/save-destination.css"><link rel="stylesheet" href="/quiz-export.css"></head><body>
  <h1>練習クイズ</h1><div id="div-questions">${questionForm()}</div>
  <script>function loadQuestions(){return glexa.ajax({action:'plugin_quiz_student_ajax_page_question_list',params:{quiz_id:998,page_number:1,content_id:997,plugin_id:999},element:'#div-questions'});}</script>
  ${scripts.slice(0, scripts.indexOf("content.js") + 1).map(file => `<script src="/${file}"></script>`).join("")}</body></html>`;

// 実際にCSV・TSVを読み戻して、引用符やセル内改行が列を壊さないことを確認する。
function parseCsv(text, delimiter = ",") {
  const rows = [];
  let row = [], value = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (char === delimiter && !quoted) { row.push(value); value = ""; }
    else if ((char === "\n" || (char === "\r" && text[i + 1] === "\n")) && !quoted) {
      row.push(value); rows.push(row); row = []; value = ""; if (char === "\r") i++;
    } else value += char;
  }
  assert(!quoted);
  return rows;
}
const parseTsv = text => parseCsv(text, "\t");

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [], posts = [], questionRequests = [];
    let failQuestionPage = "";
    let wrongQuestionPage = "";
    page.on("pageerror", error => errors.push(error.message));
    await page.addInitScript(stubFolderBackground);
    await page.addInitScript(() => {
      window.chrome = {
        storage: { local: { async get() { return {}; }, async set() {} } },
        runtime: { getURL(file) { return new URL(`/${file}`, location.origin).href; }, sendMessage(message) { return /folder-|save-settings/.test(message.type) ? window.__folderMessage(message) : window.__background(message); }, onMessage: { addListener() {} } }
      };
      // background.js の chrome.downloads の代わり。ダウンロードフォルダーを window.__files で表す。
      window.__files = { "ダイジェスト04_解答.csv": "existing" };
      window.__downloads = [];
      window.__background = async message => {
        if (message?.type !== "studylog-bridge:download") return;
        window.__downloads.push(message);
        if (window.__writeFail) return { ok: false, error: "ダウンロードフォルダーに書き込めません。Chromeの「ダウンロード」の保存先を確認してください。" };
        const directory = window.StudylogDownloadRules.joinPath(message.directory);
        // .xlsx は base64 のまま残し、テスト側で開く。
        const comma = message.url.indexOf(",");
        const text = message.url.slice(0, comma).endsWith(";base64") ? message.url : decodeURIComponent(message.url.slice(comma + 1));
        window.__bom = text.charCodeAt(0) === 0xfeff;
        const dot = message.filename.lastIndexOf(".");
        let name = message.filename;
        for (let index = 1; [directory, name].filter(Boolean).join("/") in window.__files; index++) name = `${message.filename.slice(0, dot)} (${index})${message.filename.slice(dot)}`;
        window.__files[[directory, name].filter(Boolean).join("/")] = window.__bom ? text.slice(1) : text;
        return { ok: true, id: window.__downloads.length, filename: name };
      };
      Object.defineProperty(navigator, "clipboard", { value: {
        async writeText(text) {
          if (window.__copyFail) throw new DOMException("denied", "NotAllowedError");
          window.__copied = text;
        },
        async write([item]) {
          if (window.__copyFail) throw new DOMException("denied", "NotAllowedError");
          window.__copied = await (await item.getType("text/plain")).text();
          window.__copiedHtml = await (await item.getType("text/html")).text();
        }
      } });
    });
    await page.route("https://portal.iwasaki.ac.jp/**", route => {
      const url = new URL(route.request().url());
      if (route.request().method() === "POST") posts.push(url.pathname);
      const file = path.join(root, url.pathname.slice(1));
      if (/\.(?:js|css)$/.test(url.pathname) && fs.existsSync(file)) return route.fulfill({ path: file });
      if (url.pathname === "/lms/" && url.searchParams.get("action") === "plugin_quiz_student_ajax_page_question_list") {
        questionRequests.push(url);
        if (url.searchParams.get("page_number") === failQuestionPage) return route.fulfill({ status: 503 });
        return route.fulfill({ contentType: "text/html", body: questionForm(url.searchParams.get("page_number") === wrongQuestionPage ? 1 : Number(url.searchParams.get("page_number"))) + '<script>window.__questionScriptExecuted = true; document.querySelector("form").submit();</script>' });
      }
      if (url.searchParams.has("questions")) return route.fulfill({ contentType: "text/html", body: questionFixture });
      return route.fulfill({ contentType: "text/html", body: fixture });
    });
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/78596");
    const button = page.getByRole("button", { name: "CSV・Excel保存", exact: true });
    const dialog = page.getByRole("dialog");
    const assertButtonPosition = async () => {
      const bounds = await button.evaluate(el => {
        const button = el.getBoundingClientRect();
        const host = el.parentElement.nextElementSibling;
        const table = host.matches("table") ? host : host.querySelector("table");
        const header = table.tHead.getBoundingClientRect(), edge = host.getBoundingClientRect();
        return {
          above: button.bottom <= header.top && header.top - button.bottom <= 10,
          aligned: Math.abs(button.right - edge.right) <= 1,
          padding: getComputedStyle(table.tHead.rows[0].lastElementChild).paddingTop
        };
      });
      assert(bounds.above, "CSV button sits just above the table under production CSS");
      assert(bounds.aligned, "CSV button aligns with the right edge of the table container");
      assert.equal(bounds.padding, "3px", "CSV button does not push the heading text down");
    };
    const assertDialogLayout = async () => {
      const layout = await dialog.evaluate(el => {
        const box = el.getBoundingClientRect();
        const footer = el.querySelector("footer"), action = el.querySelector("[data-export]");
        const footerBox = footer.getBoundingClientRect(), actionBox = action.getBoundingClientRect();
        const hint = el.querySelector("[data-hint]").getBoundingClientRect();
        return {
          textAlign: getComputedStyle(el).textAlign,
          footerPosition: getComputedStyle(footer).position,
          fieldsetShadow: getComputedStyle(el.querySelector("fieldset")).boxShadow,
          headerMargin: getComputedStyle(el.querySelector("header")).marginBottom,
          fits: el.scrollWidth <= el.clientWidth && box.width <= innerWidth,
          actionInside: actionBox.left >= box.left && actionBox.right <= box.right && actionBox.bottom <= box.bottom,
          noOverlap: footerBox.top >= hint.bottom
        };
      });
      assert.equal(layout.textAlign, "left");
      assert.equal(layout.footerPosition, "static");
      assert.equal(layout.fieldsetShadow, "none");
      assert.equal(layout.headerMargin, "0px");
      assert(layout.fits, "dialog has no horizontal overflow under production CSS");
      assert(layout.actionInside, "save button fits within the dialog");
      assert(layout.noOverlap, "save controls do not overlap the hint");
    };
    await button.waitFor();
    await assertButtonPosition();
    if (process.env.QUIZ_EXPORT_SCREENSHOT) await page.screenshot({ path: process.env.QUIZ_EXPORT_SCREENSHOT.replace(/\.png$/, "-button.png") });
    await button.click();
    await assertDialogLayout();
    assert(await page.getByLabel("全ページを選択").isChecked());
    assert(await page.getByLabel("CSVで保存", { exact: true }).isChecked());
    assert.equal(await dialog.locator("[data-page]:checked").count(), 2);
    assert.match(await dialog.locator("[data-hint]").innerText(), /「ダウンロード」に保存します/);
    await page.getByRole("button", { name: "CSVを保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "保存しました" }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__downloads[0].directory), [""], "save directly into downloads by default");
    const files = await page.evaluate(() => window.__files);
    assert.equal(files["ダイジェスト04_解答.csv"], "existing", "never overwrite an existing file");
    const fullCsv = files["ダイジェスト04_解答 (1).csv"];
    assert(await page.evaluate(() => window.__bom), "UTF-8 BOM for Excel");
    const rows = parseCsv(fullCsv);
    assert.deepEqual(rows[0], ["ページ", "問題番号", "問題", "正解", "解答", "解説"]);
    assert.equal(rows.length, 5);
    assert.deepEqual(rows[1], ["1", "1", '問題, "引用"\n次の行', "A", "B", "説明1\n\n説明2"]);
    assert.deepEqual(rows[2], ["1", "2", "問題2", "C", "", ""]);
    assert.deepEqual(rows[4], ["2", "3", "複数解答の問題", "E", "F", "共通解説"]);
    await page.getByRole("button", { name: "CSVを保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "ダウンロード / ダイジェスト04_解答 (2).csv" }).waitFor();

    // Excel 形式で保存すると、同じ表を「解答」シートに持つ .xlsx になる。
    await page.getByLabel("Excel（.xlsx）で保存", { exact: true }).check();
    assert.doesNotMatch(await dialog.locator("[data-hint]").innerText(), /Googleスプレッドシートで開けます/, "the save note keeps only the location");
    await page.getByRole("button", { name: "Excelで保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "ダウンロード / ダイジェスト04_解答.xlsx" }).waitFor();
    const savedXlsx = await page.evaluate(() => window.__files["ダイジェスト04_解答.xlsx"]);
    assert(savedXlsx.startsWith("data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,"));
    const book = readXlsx(fromDataUrl(savedXlsx));
    assert.deepEqual(book.names, ["解答"]);
    assert.deepEqual(book.sheets[0], rows);

    await page.getByLabel("表をコピー", { exact: true }).check();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    assert.deepEqual(parseTsv(await page.evaluate(() => window.__copied)), rows, "copy as tab-separated text so spreadsheets split columns");
    const copiedHtml = await page.evaluate(() => window.__copiedHtml);
    assert.match(copiedHtml, /<td style="mso-number-format:'\\@'">問題, &quot;引用&quot;<br>次の行<\/td>/, "copy an HTML table that keeps line breaks in cells");
    await page.getByLabel("ページ 1", { exact: true }).uncheck();
    assert(await page.getByLabel("全ページを選択").evaluate(el => el.indeterminate));
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    assert.deepEqual(parseTsv(await page.evaluate(() => window.__copied)), [rows[0], rows[3], rows[4]]);
    await page.getByLabel("ページ 2", { exact: true }).uncheck();
    assert(await page.getByRole("button", { name: "表をコピー", exact: true }).isDisabled());
    await page.getByLabel("全ページを選択").check();

    await page.evaluate(() => { window.__copyFail = true; });
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByLabel("コピーする表").waitFor();
    assert.deepEqual(parseTsv(await page.getByLabel("コピーする表").inputValue()), rows);
    await page.getByLabel("CSVで保存", { exact: true }).check();
    await page.evaluate(() => { window.__writeFail = true; });
    await page.getByRole("button", { name: "CSVを保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "ダウンロードフォルダーに書き込めません" }).waitFor();
    await page.evaluate(() => { window.__writeFail = false; });
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await button.click();
    assert(await page.getByLabel("全ページを選択").isChecked(), "reset defaults on reopening");
    assert(await page.getByLabel("CSVで保存", { exact: true }).isChecked());
    if (process.env.QUIZ_EXPORT_SCREENSHOT) await page.screenshot({ path: process.env.QUIZ_EXPORT_SCREENSHOT });
    await page.setViewportSize({ width: 375, height: 700 });
    await assertDialogLayout();
    assert(await dialog.evaluate(el => el.getBoundingClientRect().width <= innerWidth));
    assert(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), "no horizontal overflow on mobile");
    await page.getByRole("button", { name: "閉じる", exact: true }).click();

    await page.evaluate(() => { document.querySelector("table").remove(); });
    await page.waitForFunction(() => !document.querySelector("#studylog-quiz-export"));
    assert.equal(await button.count(), 0);
    await page.reload();
    await button.waitFor();
    await page.evaluate(() => { document.querySelector("table").replaceWith(document.querySelector("table").cloneNode(true)); });
    await page.waitForTimeout(900);
    assert.equal(await button.count(), 1, "reinstall exactly once after result table replacement");
    await button.click();
    await dialog.waitFor();
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.evaluate(() => { document.querySelector("table").remove(); document.body.insertAdjacentHTML("beforeend", '<form action="/lms/plugin/quiz/view/78596" method="post"><input name="answers[1]"></form>'); });
    await page.waitForTimeout(900);
    assert.equal(await button.count(), 0, "no export UI while answering");

    // 後から開く結果ページには解説列がなく、各行のリンク先の非表示領域に本文がある。
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/result/78596/");
    await page.evaluate(() => {
      const table = document.querySelector("table");
      const header = table.tHead.rows[0];
      header.cells[6].remove();
      header.cells[5].textContent = "正誤";
      header.insertCell().outerHTML = '<th class="col-fix"><div class="div-inner lg">得点</div></th>';
      const rows = table.tBodies[0].rows;
      for (const index of [0, 1, 2]) rows[index].lastElementChild.remove();
      for (const [index, row] of [...rows].entries()) {
        const cell = row.insertCell();
        cell.innerHTML = index === 1 ? "0 点" : `10 点<br><a href="#" class="open-follow" data-id="#follow-${index}">解説</a>`;
      }
      document.body.insertAdjacentHTML("beforeend", '<div style="display:none"><div id="follow-0"><p>説明, &quot;引用&quot;<br>次の行</p><p>続き</p></div><div id="follow-2">解説3</div><div id="follow-3">解説4</div></div>');
      document.querySelector("h1").remove();
    });
    await button.waitFor();
    await assertButtonPosition();
    await page.evaluate(() => {
      const table = document.querySelector("table");
      const wrapper = document.createElement("div");
      wrapper.className = "table-responsive";
      wrapper.style.overflowX = "auto";
      table.before(wrapper);
      wrapper.append(table);
    });
    await page.waitForFunction(() => document.querySelector("#studylog-quiz-export-toolbar")?.nextElementSibling?.matches(".table-responsive"));
    await assertButtonPosition();
    await button.click();
    await assertDialogLayout();
    assert.equal(await dialog.locator("[data-page]:checked").count(), 2);
    await page.getByLabel("表をコピー", { exact: true }).check();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    const resultRows = parseTsv(await page.evaluate(() => window.__copied));
    assert.deepEqual(resultRows[0], rows[0]);
    assert.equal(resultRows.length, 5);
    assert.deepEqual(resultRows[1], ["1", "1", '問題, "引用"\n次の行', "A", "B", '説明, "引用"\n次の行\n続き']);
    assert.deepEqual(resultRows[2], ["1", "2", "問題2", "C", "", ""]);
    assert.deepEqual(resultRows[4], ["2", "3", "複数解答の問題", "E", "F", "解説4"]);
    await page.getByLabel("ページ 1", { exact: true }).uncheck();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    assert.equal(parseTsv(await page.evaluate(() => window.__copied)).length, 3);

    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/999?questions=1");
    const originalUrl = page.url();
    await button.click();
    assert.equal(await dialog.locator("h2").innerText(), "問題を保存");
    assert.equal(await dialog.locator("[data-page]:checked").count(), 3);
    assert.equal(questionRequests.length, 0, "opening export does not fetch additional questions");
    await page.getByLabel("全ページを選択").uncheck();
    await page.getByLabel("ページ 1", { exact: true }).check();
    await page.getByLabel("表をコピー", { exact: true }).check();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    const questionCsv = await page.evaluate(() => window.__copied);
    const questionRows = parseTsv(questionCsv);
    assert.equal(questionRows.length, 5);
    assert.equal(questionRequests.length, 0, "current-page export uses only the current DOM");
    assert.deepEqual(questionRows[0], ["ページ", "番号", "問題文", "回答群", "記述した解答"]);
    assert.deepEqual(questionRows[1], ["1", "1", '共通の説明\n\n記述問題, "引用"\n\n次の行', "記述式", "PRIVATE_TYPED"]);
    assert.deepEqual(questionRows[2], ["1", "2", "共通の説明\n\n選択問題", "A. Alpha\nB. Beta", ""]);
    assert.deepEqual(questionRows[3].slice(3), ["記述式", "PRIVATE_TEXTAREA"]);
    assert.deepEqual(questionRows[4].slice(3), ["First\nSecond", ""]);
    assert(!/PRIVATE_(SELECTED|UNSELECTED|OPTION|TIME|CSRF)/.test(questionCsv), "never export selections, timestamps, or CSRF tokens");
    assert.equal(await page.locator('[name="answers[text]"]').inputValue(), "PRIVATE_TYPED");
    assert(await page.locator('[name="answers[choice]"]').first().isChecked());
    assert.equal(await page.locator('[name="page_number"]').inputValue(), "2");

    await page.getByLabel("全ページを選択").check();
    await page.getByLabel("Excel（.xlsx）で保存", { exact: true }).check();
    await page.getByRole("button", { name: "Excelで保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "練習クイズ_問題.xlsx" }).waitFor();
    const questionBook = readXlsx(fromDataUrl(await page.evaluate(() => window.__files["練習クイズ_問題.xlsx"])));
    assert.deepEqual(questionBook.names, ["問題"]);
    assert.equal(questionBook.sheets[0].length, 13);
    await page.getByLabel("CSVで保存", { exact: true }).check();
    await page.getByRole("button", { name: "CSVを保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "保存しました" }).waitFor();
    const allQuestionCsv = await page.evaluate(() => window.__files["練習クイズ_問題.csv"]);
    const allQuestionRows = parseCsv(allQuestionCsv);
    assert.equal(allQuestionRows.length, 13);
    assert.deepEqual(allQuestionRows.filter(row => ["ページ", "1", "2", "3"].includes(row[0])).map(row => row[0]), ["ページ", ...Array(4).fill("1"), ...Array(4).fill("2"), ...Array(4).fill("3")]);
    assert(!/PRIVATE_(SELECTED|UNSELECTED|OPTION|TIME|CSRF)/.test(allQuestionCsv));
    assert.equal(allQuestionRows.filter(row => row[4] === "PRIVATE_TEXTAREA").length, 3, "fetched pages export saved written answers");
    assert.deepEqual(questionRequests.map(url => url.searchParams.get("page_number")), ["2", "3"]);
    for (const url of questionRequests) {
      assert.equal(url.origin, "https://portal.iwasaki.ac.jp");
      assert.deepEqual([...url.searchParams.keys()].sort(), ["action", "content_id", "page_number", "plugin_id", "quiz_id"]);
      assert.equal(url.searchParams.get("quiz_id"), "998");
      assert.equal(url.searchParams.get("plugin_id"), "999");
    }
    assert.equal(await page.evaluate(() => window.__questionScriptExecuted), undefined, "never execute scripts in fetched question HTML");
    assert.equal(page.url(), originalUrl);
    assert.equal(await page.locator('[name="page_number"]').inputValue(), "2");
    assert.equal(await page.locator('[name="answers[area]"]').inputValue(), "PRIVATE_TEXTAREA");
    assert.equal(await page.locator('[name="answers[select]"]').inputValue(), "PRIVATE_OPTION_B");

    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await button.click();
    failQuestionPage = "3";
    const savedFileCount = await page.evaluate(() => Object.keys(window.__files).length);
    await page.getByRole("button", { name: "CSVを保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "ページ 3 の問題を取得できませんでした" }).waitFor();
    assert.equal(await page.evaluate(() => Object.keys(window.__files).length), savedFileCount, "never save incomplete CSV as an all-pages success");
    await page.getByLabel("ページ 3", { exact: true }).uncheck();
    await page.getByLabel("表をコピー", { exact: true }).check();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "コピーしました" }).waitFor();
    assert.equal(parseTsv(await page.evaluate(() => window.__copied)).length, 9);
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.evaluate(() => {
      [...document.scripts].find(script => script.textContent.includes("function loadQuestions"))?.remove();
    });
    await button.click();
    assert.equal(await dialog.locator("[data-page]").count(), 1, "without confirmed read parameters, only export the current page");
    assert.equal(await dialog.locator("[data-page]").inputValue(), "1");

    await page.goto(originalUrl);
    failQuestionPage = "";
    wrongQuestionPage = "2";
    await button.click();
    await page.getByLabel("表をコピー", { exact: true }).check();
    await page.getByRole("button", { name: "表をコピー", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "ページ 2 の問題を取得できませんでした" }).waitFor();
    assert.equal(await page.evaluate(() => window.__copied), undefined, "reject a response for a different page instead of duplicating current-page questions");
    // 「保存先を指定」では、選んだフォルダーに直接書き込み、chrome.downloads は使わない。
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/result/78596/");
    const downloads = dialog.locator('[value="downloads"]');
    const chosen = dialog.locator('[value="folder"]');
    const saveCsv = page.getByRole("button", { name: "CSVを保存", exact: true });
    await button.click();
    assert(await downloads.isChecked(), "Chrome's downloads are the default");
    // 保存先・保存方法を切り替えても、ダイアログと保存ボタンは動かない。
    await assertStable(page, ["#studylog-quiz-export", "#studylog-quiz-export [data-export]"], () => chosen.check(), "保存先を指定を選ぶ");
    assert(await saveCsv.isEnabled(), "saving opens the permission window when no folder is chosen");
    assert.match(await dialog.locator("[data-hint]").innerText(), /保存を押すと、保存先を指定するウィンドウが開きます/);
    await assertStable(page, ["#studylog-quiz-export [data-export]"], () => page.getByLabel("表をコピー", { exact: true }).check(), "表をコピーを選ぶ");
    assert(await chosen.isDisabled(), "copying writes no file");
    assert(await dialog.locator("[data-destination-field]").isVisible(), "the destination stays in place while copying");
    assert(await page.getByRole("button", { name: "表をコピー", exact: true }).isEnabled(), "copying needs no folder");
    await page.getByLabel("CSVで保存", { exact: true }).check();
    // 「保存先を指定」を選んだ時点で1回、「フォルダーを選ぶ」でもう1回、許可用のウィンドウを開く。
    await dialog.locator("[data-pick-folder]").click();
    await page.waitForFunction(() => window.__openedSettings === 2);
    await chooseFolder(page);
    await page.waitForFunction(() => document.querySelector("#studylog-quiz-export [data-hint]").textContent.startsWith("「指定先」に保存します"));
    await assertDialogLayout();
    await saveCsv.click();
    await page.getByRole("status").filter({ hasText: "「指定先 / ダイジェスト04_解答.csv」に保存しました" }).waitFor();
    await saveCsv.click();
    await page.getByRole("status").filter({ hasText: "ダイジェスト04_解答 (1).csv" }).waitFor();
    await page.getByLabel("Excel（.xlsx）で保存", { exact: true }).check();
    await page.getByRole("button", { name: "Excelで保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "「指定先 / ダイジェスト04_解答.xlsx」に保存しました" }).waitFor();
    let written = await readFolder(page);
    assert.equal(written["指定先/ダイジェスト04_解答.csv"], "\ufeff" + fullCsv, "the folder gets the same CSV, BOM included");
    assert.deepEqual(readXlsx(fromDataUrl(written["指定先/ダイジェスト04_解答.xlsx"])).sheets[0], rows);
    assert.equal(await page.evaluate(() => window.__downloads.length), 0);

    // 許可が切れていれば、許可用のウィンドウを開いて待つ。閉じられたら何も書かない。
    await page.evaluate(() => { FileSystemHandle.prototype.queryPermission = async () => "prompt"; });
    const opened = await page.evaluate(() => window.__openedSettings);
    await page.getByRole("button", { name: "Excelで保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "許可用のウィンドウを開きました" }).waitFor();
    assert.equal(await page.evaluate(() => window.__openedSettings), opened + 1);
    await page.evaluate(() => { window.__popupOpen = false; });
    await page.getByRole("status").filter({ hasText: "保存の許可がない" }).waitFor();
    assert.equal(Object.keys(await readFolder(page)).length, Object.keys(written).length);
    // 許可用のウィンドウで許可されれば、そのまま保存が続く。
    await page.getByRole("button", { name: "Excelで保存", exact: true }).click();
    await page.getByRole("status").filter({ hasText: "許可用のウィンドウを開きました" }).waitFor();
    await page.evaluate(() => { FileSystemHandle.prototype.queryPermission = async () => "granted"; });
    await page.getByRole("status").filter({ hasText: "ダイジェスト04_解答 (1).xlsx」に保存しました" }).waitFor();
    written = await readFolder(page);

    // 開き直すと既定に戻る。選んだフォルダーは覚えている。保存の画面を閉じると、許可用のウィンドウも閉じる。
    await page.getByRole("button", { name: "閉じる", exact: true }).click();
    await page.waitForFunction(() => window.__popupOpen === false);
    await button.click();
    await page.waitForFunction(() => document.querySelector("#studylog-quiz-export [data-folder-label]").textContent === "保存先を指定：指定先");
    assert(await downloads.isChecked(), "Chrome's downloads are the default every time");
    await saveCsv.click();
    await page.getByRole("status").filter({ hasText: "ダウンロード / " }).waitFor();
    assert.equal(await page.evaluate(() => window.__downloads.length), 1);
    assert.deepEqual(posts, [], "exporting does not submit answers or update results");
    assert.deepEqual(errors, []);
    console.log("quiz export browser smoke test: ok");
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
