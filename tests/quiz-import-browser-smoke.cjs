const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

require("../rules/sheet-rules.js");
const Sheet = globalThis.StudylogSheetRules;

const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-quiz-import-"));

function quizFormHtml(page, answers = {}, { useTextNextButton = false } = {}) {
  const val = (k, fallback = "") => (k in answers ? answers[k] : fallback);
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

  let questionsHtml = "";
  if (page === "1") {
    questionsHtml = `
      <div class="qtype-1"><table class="table-quiz"><tr><td class="do_table question_intro"><div class="div-instructions">振り返り課題</div></td></tr></table></div>
      <table class="table-quiz"><tr><td class="do_table"><strong>1</strong></td><td class="do_table question_1">
        <div class="div-instructions">Q2. 今日の目標は達成できた？</div>
        <textarea class="form-control x-answer area-middle" name="answers[11]">${esc(val("answers[11]", "元の下書き"))}</textarea>
        <input type="hidden" class="input-answer-times" name="answer_times[11]" value="">
        <input type="hidden" name="question_ids[11]" value="111">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>2</strong></td><td class="do_table question_2">
        <div class="div-instructions">Q3. 使っていたSNSを挙げてください</div>
        <input type="text" class="form-control x-answer text-middle" name="answers[12]" size="50" value="${esc(val("answers[12]", ""))}">
        <input type="hidden" class="input-answer-times" name="answer_times[12]" value="">
        <input type="hidden" name="question_ids[12]" value="112">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>3</strong></td><td class="do_table question_3">
        <div class="div-instructions">割合は？<br>対面<input class="question_fill form-control" name="answers[13][1]" value="${esc(val("answers[13][1]", ""))}">：オンライン<input class="question_fill form-control" name="answers[13][2]" value="${esc(val("answers[13][2]", ""))}"></div>
        <input type="hidden" name="question_ids[13]" value="113">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>4</strong></td><td class="do_table question_4">
        <div class="div-instructions">好きな色を選んでください</div>
        <label><input type="radio" class="x-answer" name="answers[14]" value="red" ${val("answers[14]") === "red" ? "checked" : ""}>A. 赤</label>
        <label><input type="radio" class="x-answer" name="answers[14]" value="blue" ${val("answers[14]") === "blue" ? "checked" : ""}>B. 青</label>
        <input type="hidden" name="question_ids[14]" value="114">
      </td></tr></table>`;
  } else if (page === "2") {
    const checked = new Set(Array.isArray(val("answers[21][]", [])) ? val("answers[21][]", []) : [val("answers[21][]", "")]);
    questionsHtml = `
      <table class="table-quiz"><tr><td class="do_table"><strong>1</strong></td><td class="do_table question_1">
        <div class="div-instructions">使用OSを複数選んでください</div>
        <label><input type="checkbox" class="x-answer" name="answers[21][]" value="linux" ${checked.has("linux") ? "checked" : ""}>1. Linux</label>
        <label><input type="checkbox" class="x-answer" name="answers[21][]" value="win" ${checked.has("win") ? "checked" : ""}>2. Windows</label>
        <label><input type="checkbox" class="x-answer" name="answers[21][]" value="mac" ${checked.has("mac") ? "checked" : ""}>3. macOS</label>
        <input type="hidden" name="question_ids[21]" value="211">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>2</strong></td><td class="do_table question_2">
        <div class="div-instructions">都道府県を選んでください</div>
        <select class="x-answer" name="answers[22]">
          <option value="">選択してください</option>
          <option value="13" ${val("answers[22]") === "13" ? "selected" : ""}>東京都</option>
          <option value="27" ${val("answers[22]") === "27" ? "selected" : ""}>大阪府</option>
        </select>
        <input type="hidden" name="question_ids[22]" value="212">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>3</strong></td><td class="do_table question_3">
        <div class="div-instructions">資料ファイルを提出してください</div>
        <div class="dropzone" id="dz-23"></div>
        <input type="hidden" class="x-answer" name="answers[23]" value="\\0">
        <input type="hidden" name="question_ids[23]" value="213">
      </td></tr></table>`;
  } else {
    questionsHtml = `
      <table class="table-quiz"><tr><td class="do_table"><strong>1</strong></td><td class="do_table question_1">
        <div class="div-instructions">最後の感想を書いてください</div>
        <textarea class="form-control x-answer area-middle" name="answers[31]">${esc(val("answers[31]", ""))}</textarea>
        <input type="hidden" name="question_ids[31]" value="311">
      </td></tr></table>`;
  }

  const navLinks = useTextNextButton
    ? `<div id="page_controller"><a class="a-move-page" page_number="1" href="?page=1">1</a><a class="a-move-page" page_number="2" href="?page=2">2</a><a class="a-move-page" page_number="3" href="?page=3">3</a></div>
       <div class="quiz-footer-nav">${Number(page) < 3 ? `<button type="button" class="btn-next-page" onclick="moveToPage(${Number(page) + 1})">次のページへ進む</button>` : `<button type="button" class="btn-submit" onclick="window.__submitted = true">提出する</button>`}</div>`
    : `<div id="page_controller">
         <a class="a-move-page" page_number="1" href="?page=1" onclick="event.preventDefault();moveToPage(1)">1</a>
         <a class="a-move-page" page_number="2" href="?page=2" onclick="event.preventDefault();moveToPage(2)">2</a>
         <a class="a-move-page" page_number="3" href="?page=3" onclick="event.preventDefault();moveToPage(3)">3</a>
       </div>
       <button type="button" class="btn-submit" onclick="window.__submitted = true">提出する</button>`;

  return `<form id="form-answers" method="post" action="/lms/plugin/quiz/view/900">
    <input type="hidden" name="quiz_id" value="900">
    <input type="hidden" name="content_id" value="500">
    <input type="hidden" name="page_number" value="${page}">
    <input type="hidden" name="prev_page_number" value="${page}">
    ${questionsHtml}
    ${navLinks}
  </form>`;
}

function fullPageHtml(page, answers, { ajaxMode = false, useTextNextButton = false, quizId = "900" } = {}) {
  const form = quizFormHtml(page, answers, { useTextNextButton }).replace('value="900"', `value="${quizId}"`);
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>テスト課題 (${page} / 3) | Quiz</title></head>
  <body class="body-quiz quiz-do">
    <h1>テスト課題</h1>
    <div id="div-questions">${form}</div>
    <script>
      function loadQuestions(){return glexa.ajax({action:'plugin_quiz_student_ajax_page_question_list',params:{quiz_id:${quizId},page_number:${page},content_id:500,plugin_id:99},element:'#div-questions'});}
      function bindEvents() {
        document.querySelectorAll(".x-answer").forEach(el => el.addEventListener("change", function () {
          const time = this.closest(".do_table")?.querySelector(".input-answer-times");
          if (time) time.value = "T" + Date.now();
        }));
      }
      bindEvents();
      function moveToPage(nextPage) {
        if (${ajaxMode ? "true" : "false"}) {
          fetch("/lms/?action=plugin_quiz_student_ajax_page_question_list&quiz_id=${quizId}&content_id=500&plugin_id=99&page_number=" + nextPage)
            .then(r => r.text())
            .then(html => {
              document.getElementById("div-questions").innerHTML = html;
              document.title = "テスト課題 (" + nextPage + " / 3) | Quiz";
              bindEvents();
            });
        } else {
          location.href = "/lms/plugin/quiz/view/${quizId}?page=" + nextPage;
        }
      }
    </script>
  </body></html>`;
}

(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });

  try {
    let savedStore = {};
    const saveRequests = [];
    let ajaxMode = false;
    let useTextNextButton = false;

    await context.route("https://portal.iwasaki.ac.jp/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "POST" && url.pathname === "/lms/") {
        const params = new URLSearchParams(request.postData() || "");
        if (params.get("action") === "plugin_quiz_student_page_view_accept") {
          const p = params.get("page_number");
          const record = {};
          for (const [k, v] of params.entries()) {
            if (!k.startsWith("answers[")) continue;
            if (k.endsWith("[]")) {
              record[k] = [...(record[k] || []), v];
            } else {
              record[k] = v;
            }
          }
          savedStore[p] = record;
          saveRequests.push({ page: p, record });
        }
        return route.fulfill({ contentType: "application/json", body: "{}" });
      }
      if (request.method() === "POST") {
        return route.fulfill({ contentType: "text/html", body: "<p>committed</p>" });
      }
      if (url.pathname === "/lms/" && url.searchParams.get("action") === "plugin_quiz_student_ajax_page_question_list") {
        const p = url.searchParams.get("page_number") || "1";
        return route.fulfill({
          contentType: "text/html",
          body: quizFormHtml(p, savedStore[p] || {}, { useTextNextButton }) + `<script>function loadQuestions(){return glexa.ajax({action:'plugin_quiz_student_ajax_page_question_list',params:{quiz_id:900,page_number:${p},content_id:500,plugin_id:99},element:'#div-questions'});}</script>`
        });
      }
      if (url.pathname.startsWith("/lms/plugin/quiz/view/")) {
        const quizId = url.pathname.split("/").filter(Boolean).pop();
        const p = url.searchParams.get("page") || "1";
        return route.fulfill({
          contentType: "text/html",
          body: fullPageHtml(p, savedStore[p] || {}, { ajaxMode, useTextNextButton, quizId })
        });
      }
      return route.fulfill({ status: 404, body: "" });
    });

    const tab = await context.newPage();
    const errors = [];
    tab.on("pageerror", (error) => errors.push(error.message));

    // --- テスト1: 貼り付け（Markdown表）+ 確認画面編集 + 手動ページ移動で続き自動入力 ---
    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/900?page=1");
    const importBtn = tab.getByRole("button", { name: "CSV・Excel読込", exact: true });
    const exportBtn = tab.getByRole("button", { name: "CSV・Excel保存", exact: true });
    await importBtn.waitFor();
    await exportBtn.waitFor();

    // CSV・Excel保存ボタンがツールバー右端のまま並んでいること
    const pos = await tab.evaluate(() => {
      const imp = document.getElementById("studylog-quiz-import-button").getBoundingClientRect();
      const exp = document.getElementById("studylog-quiz-export-button").getBoundingClientRect();
      return { impRight: imp.right, expLeft: exp.left, sameRow: Math.abs(imp.top - exp.top) < 4 };
    });
    assert(pos.sameRow && pos.impRight <= pos.expLeft, "CSV・Excel読込ボタンはCSV・Excel保存の左隣に並ぶ");

    await importBtn.click();
    const dialog = tab.locator("#studylog-quiz-import");
    await dialog.waitFor();

    // 開いた直後はステップ1だけが表示され、確認テーブル・詳細設定・複数ページ選択は隠れている
    assert.equal(await dialog.locator('[data-step-panel="0"]').isVisible(), true);
    assert.equal(await dialog.locator('[data-step-panel="1"]').isVisible(), false);
    assert.equal(await dialog.locator("[data-back]").isVisible(), false);
    assert(await dialog.evaluate((el) => el.getBoundingClientRect().width <= 600), "ステップ1はコンパクト幅で開く");

    // 「表を貼り付ける」に切り替えてMarkdown表を貼り付け、「内容を確認する」でステップ2へ進む
    await dialog.locator('[name="studylog-quiz-import-source"][value="paste"]').check();

    const mdTable = [
      "| 問題文 | 答え |",
      "| --- | --- |",
      "| 今日の目標は達成できた？ | 目標達成しました<br>2行目もバッチリ |",
      "| 使っていたSNSを挙げてください | Discord<br>Slack |",
      "| 割合は？ | 40<br>60 |",
      "| 好きな色を選んでください | 黄色（不一致になる例） |",
      "| 使用OSを複数選んでください | Linux<br>3 |",
      "| 都道府県を選んでください | 大阪府 |",
      "| 最後の感想を書いてください | とても分かりやすかった |"
    ].join("\n");

    await dialog.locator("[data-paste]").fill(mdTable);
    await dialog.locator("[data-next]").click();
    await dialog.locator("tr[data-index]").first().waitFor();
    assert.equal(await dialog.locator('[data-step-panel="1"]').isVisible(), true);
    assert.equal(await dialog.locator("[data-advanced]").evaluate((el) => el.open), false, "一致があるときは詳細設定を折りたたむ");
    assert.equal(await dialog.locator("[data-sheet-wrap]").isVisible(), false, "貼り付け時はシート欄を出さない");

    // 戻るボタンでステップ1へ戻り、もう一度ステップ2へ進めること
    await dialog.locator("[data-back]").click();
    assert.equal(await dialog.locator('[data-step-panel="0"]').isVisible(), true);
    await dialog.locator("[data-next]").click();
    assert.equal(await dialog.locator('[data-step-panel="1"]').isVisible(), true);

    // 4問目の選択肢不一致を画面のプルダウンで修正
    const q4Row = dialog.locator("tr[data-index]").nth(3);
    assert.match(await q4Row.locator(".studylog-quiz-import-badge").textContent(), /選択肢不一致/);
    await q4Row.locator("select").selectOption("1"); // B. 青
    assert.match(await q4Row.locator(".studylog-quiz-import-badge").textContent(), /一致/);

    // 1問目の記述を画面上で少し書き換える
    const q1Area = dialog.locator("tr[data-index]").nth(0).locator("textarea");
    await q1Area.fill("編集後の目標達成");

    // モード1（手動で移動したら自動入力）で実行
    await dialog.getByRole("button", { name: "入力を実行する", exact: true }).click();
    await tab.locator("#studylog-quiz-import-banner").waitFor();
    assert.match(await tab.locator("#studylog-quiz-import-banner").innerText(), /ページ 2, 3/);

    // ページ1が正しく入力され、quiz-assistのミラー・GLEXA解答時刻も更新されたこと
    assert.equal(await tab.locator('[name="answers[11]"]').inputValue(), "編集後の目標達成");
    assert.equal(await tab.locator('[name="answers[12]"]').inputValue(), "Discord Slack");
    assert.equal(await tab.locator('[name="answers[12]"] ~ .studylog-quiz-mirror').inputValue(), "Discord Slack");
    assert.equal(await tab.locator('[name="answers[13][1]"]').inputValue(), "40");
    assert.equal(await tab.locator('[name="answers[13][2]"]').inputValue(), "60");
    assert(await tab.locator('[name="answers[14]"][value="blue"]').isChecked());
    assert.match(await tab.locator('[name="answer_times[11]"]').inputValue(), /^T\d+/);

    // 手動でページ2へ移動すると、ページ2の選択式・プルダウンが自動入力される
    await tab.locator('.a-move-page[page_number="2"]').click();
    await tab.waitForURL(/page=2/);
    await tab.waitForFunction(() => document.querySelector('[name="answers[22]"]')?.value === "27");
    assert(await tab.locator('[name="answers[21][]"][value="linux"]').isChecked());
    assert(!await tab.locator('[name="answers[21][]"][value="win"]').isChecked());
    assert(await tab.locator('[name="answers[21][]"][value="mac"]').isChecked());
    assert.equal(await tab.locator('[name="answers[22]"]').inputValue(), "27");

    // 手動でページ3へ移動すると、ページ3が自動入力され、完了後に sessionStorage が消去される
    await tab.locator('.a-move-page[page_number="3"]').click();
    await tab.waitForURL(/page=3/);
    await tab.waitForFunction(() => document.querySelector('[name="answers[31]"]')?.value === "とても分かりやすかった");
    await tab.locator("#studylog-quiz-import-banner").filter({ hasText: "予定していた全ページの入力が完了しました" }).waitFor();
    assert.equal(await tab.evaluate(() => sessionStorage.getItem("studylogQuizImportJobV1")), null, "完了後は一時データを残さない");

    // --- テスト2: Excel (.xlsx) ファイル読込 + 自動ページめくり（リロード遷移 + 次のページへ進むボタン併用） ---
    savedStore = {};
    saveRequests.length = 0;
    useTextNextButton = true; // ページ2への .a-move-page が disabled で、「次のページへ進む」ボタンで進む本番再現！

    const xlsxBytes = await Sheet.xlsx([
      {
        name: "1シート目",
        rows: [["メモ"], ["別シート"]]
      },
      {
        name: "解答",
        rows: [
          ["ページ", "番号", "問題文", "回答群", "記述した解答"],
          ["1", "1", "Q2. 今日の目標は達成できた？", "記述式", "Excelからの回答1"],
          ["1", "2", "Q3. 使っていたSNSを挙げてください", "記述式", "Teams"],
          ["1", "3", "割合は？", "記述式", "30\n70"],
          ["1", "4", "好きな色を選んでください", "A. 赤\nB. 青", "1"],
          ["2", "1", "使用OSを複数選んでください", "1. Linux\n2. Windows\n3. macOS", "2\n3"],
          ["2", "2", "都道府県を選んでください", "東京都\n大阪府", "東京都"],
          ["3", "1", "最後の感想を書いてください", "記述式", "Excelで全自動入力完了"]
        ]
      }
    ]);
    const xlsxPath = path.join(profile, "answers.xlsx");
    fs.writeFileSync(xlsxPath, xlsxBytes);

    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/900?page=1");
    await importBtn.click();
    await dialog.waitFor();
    await dialog.locator("[data-file-input]").setInputFiles(xlsxPath);
    await dialog.locator('[data-step-panel="1"]').waitFor();
    await dialog.locator("[data-sheet-wrap]").waitFor();
    assert.equal(await dialog.locator("[data-sheet]").isVisible(), true);
    // 2シート目「解答」へ切り替え
    await dialog.locator("[data-sheet]").selectOption("1");
    await dialog.locator("tr[data-index]").first().waitFor();
    assert.equal(await dialog.locator("tr[data-index]").nth(0).locator("textarea").inputValue(), "Excelからの回答1");

    // モード2（自動でページをめくりながら全ページに入力）を選択して開始
    await dialog.locator('[name="studylog-quiz-import-mode"][value="auto"]').check();
    await dialog.getByRole("button", { name: "入力を実行する", exact: true }).click();

    // 自動でページ1 -> ページ2 -> ページ3へ進み、完了バナーが出るまで待つ
    await tab.waitForURL(/page=3/, { timeout: 15000 });
    await tab.locator("#studylog-quiz-import-banner").filter({ hasText: "入力・保存が完了しました" }).waitFor({ timeout: 15000 });

    assert.equal(savedStore["1"]?.["answers[11]"], "Excelからの回答1");
    assert.equal(savedStore["1"]?.["answers[12]"], "Teams");
    assert.equal(savedStore["1"]?.["answers[14]"], "red");
    assert.deepEqual(savedStore["2"]?.["answers[21][]"], ["win", "mac"]);
    assert.equal(savedStore["2"]?.["answers[22]"], "13");
    assert.equal(savedStore["3"]?.["answers[31]"], "Excelで全自動入力完了");
    assert.equal(await tab.evaluate(() => window.__submitted), undefined, "提出ボタンは絶対に押さない");
    assert.equal(await tab.evaluate(() => sessionStorage.getItem("studylogQuizImportJobV1")), null);

    // --- テスト3: Ajax差し替え（ページリロードなし）でも自動ページめくりが完了すること ---
    savedStore = {};
    ajaxMode = true;
    useTextNextButton = false;
    const csvPath = path.join(profile, "ajax.csv");
    fs.writeFileSync(csvPath, "\ufeff番号,答え\n1,Ajax1\n2,Ajax2\n3,10\n20\n4,B\n", "utf8");
    // テスト用に3ページ目の質問も含めたCSVを作成
    const ajaxCsv = [
      "ページ,番号,答え",
      "1,1,Ajaxページ1",
      "2,2,大阪府",
      "3,1,Ajaxページ3"
    ].join("\n");
    fs.writeFileSync(csvPath, "\ufeff" + ajaxCsv, "utf8");

    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/900?page=1");
    await importBtn.click();
    await dialog.locator("[data-file-input]").setInputFiles(csvPath);
    await dialog.locator("tr[data-index]").first().waitFor();
    await dialog.locator('[name="studylog-quiz-import-mode"][value="auto"]').check();
    await dialog.getByRole("button", { name: "入力を実行する", exact: true }).click();
    await tab.locator("#studylog-quiz-import-banner").filter({ hasText: "入力・保存が完了しました" }).waitFor({ timeout: 15000 });
    assert.equal(savedStore["1"]?.["answers[11]"], "Ajaxページ1");
    assert.equal(savedStore["2"]?.["answers[22]"], "27");
    assert.equal(savedStore["3"]?.["answers[31]"], "Ajaxページ3");

    // --- テスト4: 別クイズへ移動したら待機ジョブが誤爆せず破棄されること ---
    savedStore = {};
    ajaxMode = false;
    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/900?page=1");
    await importBtn.click();
    await dialog.locator('[name="studylog-quiz-import-source"][value="paste"]').check();
    await dialog.locator("[data-paste]").fill("ページ\t番号\t答え\n3\t1\t他クイズには入らない値");
    await dialog.locator("[data-next]").click();
    await dialog.locator("tr[data-index]").last().locator("textarea").waitFor();
    await dialog.getByRole("button", { name: "入力を実行する", exact: true }).click();
    await tab.locator("#studylog-quiz-import-banner").waitFor();

    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/901?page=3");
    await tab.waitForTimeout(400);
    assert.equal(await tab.locator('[name="answers[31]"]').inputValue(), "", "別のクイズIDでは自動入力しない");
    assert.equal(await tab.evaluate(() => sessionStorage.getItem("studylogQuizImportJobV1")), null, "別クイズでジョブを破棄する");

    // --- テスト5: Shift_JIS CSV + 詳細設定を開いて上書きしないオプションを切り替え ---
    savedStore = {};
    const sjisBytes = Uint8Array.from([
      0x31, 0x2c, 0x89, 0xf0, 0x93, 0x9a, 0x0a // "1,解答\n"
    ]);
    const sjisPath = path.join(profile, "sjis.csv");
    fs.writeFileSync(sjisPath, sjisBytes);
    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/900?page=1");
    await importBtn.click();
    await dialog.locator("[data-file-input]").setInputFiles(sjisPath);
    await dialog.locator("tr[data-index]").first().waitFor();
    // 詳細設定を開いて「空欄だけ入力する」を選ぶ
    await dialog.locator("[data-advanced] summary").click();
    await dialog.locator("[data-overwrite]").selectOption("keep");
    assert.equal(await dialog.locator("tr[data-index]").nth(0).locator("input[data-row-check]").isChecked(), false);
    assert.match(await dialog.locator("tr[data-index]").nth(0).locator(".studylog-quiz-import-badge").textContent(), /既存を保持/);
    await dialog.locator("[data-overwrite]").selectOption("overwrite");
    assert.equal(await dialog.locator("tr[data-index]").nth(0).locator("textarea").inputValue(), "解答");

    assert.deepEqual(errors, [], `browser errors:\n${errors.join("\n")}`);
    console.log("quiz import browser smoke test: ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
