const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { stubFolderPicker, readFolder } = require("./opfs-folder.cjs");
const { readXlsx, fromDataUrl } = require("./xlsx-read.cjs");

// 課題ページの「クイズの解答をまとめて保存」: 科目の成績一覧からクイズを選び、最新の受験の解答を
// 1つのCSV、クイズごとのCSV、または Excel 形式（1つのシート／クイズごとのシート）に保存する。結果を読めないクイズは選べない。
// 一覧には授業の実施日を出す（授業回の名前、なければ取得済みの課題からたどる）。
const snapshot = {
  schemaVersion: 3, collectedAt: "2026-11-30T08:00:00+09:00", academicYear: 2026,
  courses: [{ classId: "10175", name: "データベース" }, { classId: "2", name: "Linux I" }],
  reports: [
    { classId: "10175", directoryId: "1", title: "クイズ1", status: "受験済", kind: "クイズ", href: "/lms/class/10175/1/", academicYear: 2026 },
    { classId: "10175", directoryId: "3", title: "クイズ3 補講", status: "未受験", kind: "クイズ", href: "/lms/class/10175/3/", academicYear: 2026 },
    { classId: "10175", directoryId: "4", title: "非公開クイズ", status: "受験済", kind: "クイズ", href: "/lms/class/10175/4/", academicYear: 2026 },
    { classId: "2", directoryId: "9", title: "Linux課題", status: "未提出", kind: "レポート", href: "/lms/class/2/9/", academicYear: 2026 }
  ],
  directories: [
    { classId: "10175", directoryId: "1", title: "第1回", lessonDate: "2026-04-07", academicYear: 2026 },
    { classId: "10175", directoryId: "2", title: "第2回", lessonDate: "2026-04-14", academicYear: 2026 },
    { classId: "10175", directoryId: "3", title: "第3回", academicYear: 2026 },
    { classId: "10175", directoryId: "4", title: "第4回（演習）", lessonDate: "2026-04-28", academicYear: 2026 }
  ],
  timetableSlots: []
};

const gradeList = `<div class="table-responsive"><table class="table-default"><thead><tr>
  <th><a href="#" id="a-order-1">ディレクトリ</a><script>$("#a-order-1").on("click", function(e) { loadGrades(10175, 'directory_name DESC'); });</script></th><th><a href="#" id="a-order-2">教材名</a><script>$("#a-order-2").on("click", function(e) { loadGrades(10175, 'content_name DESC'); });</script></th><th>必須</th><th colspan="3">得点</th><th>最後まで解答</th><th>完了</th><th>解答回数</th><th>平均</th><th>最高</th><th>最低</th><th>コメント</th></tr></thead><tbody>
  <tr><td>第1回</td><td><a href="/lms/plugin/quiz/result/501/"> クイズ1 </a></td><td></td><td>10</td><td>/ 20</td><td>50%</td><td></td><td></td><td> 1 </td><td>--</td><td>--</td><td>--</td><td></td></tr>
  <tr><td>第1回</td><td><a href="/lms/plugin/report/result/900/"> レポート1 </a></td><td></td><td>100</td><td>/ 100</td><td>100%</td><td></td><td></td><td> 1 </td><td>--</td><td>--</td><td>--</td><td></td></tr>
  <tr><td>第2回</td><td><a href="/lms/plugin/quiz/result/502/"> クイズ2 </a></td><td></td><td>100</td><td>/ 100</td><td>100%</td><td></td><td></td><td> 2 </td><td>85</td><td>100</td><td>70</td><td></td></tr>
  <tr><td>第2回</td><td><a href="/lms/plugin/board/result/800/"> 掲示板 </a></td><td></td><td>5</td><td>/ 5</td><td>100%</td><td></td><td></td><td> 1 </td><td>--</td><td>--</td><td>--</td><td></td></tr>
  <tr><td>第3回</td><td> クイズ3 補講 </td><td></td><td colspan="3">--</td><td></td><td>--</td><td> 0 </td><td>--</td><td>--</td><td>--</td><td>--</td></tr>
  <tr><td>第3回</td><td> 未提出のレポート </td><td></td><td colspan="3">--</td><td></td><td>--</td><td> 0 </td><td>--</td><td>--</td><td>--</td><td>--</td></tr>
  <tr><td>第4回</td><td><a href="/lms/plugin/quiz/result/503/"> 非公開クイズ </a></td><td></td><td>5</td><td>/ 5</td><td>100%</td><td></td><td></td><td> 1 </td><td>--</td><td>--</td><td>--</td><td></td></tr>
</tbody></table></div>`;

const resultPage = (id) => `<html><head><title>結果 | Quiz</title></head><body><div class="container"><script>
  $(function() { getResult("${id}", "10175", "${id}0", "153340", "4${id}", "0", 0); });
  function getResult(pluginId, classId, id, directoryId, attendId, result, page) { params = { plugin_id: pluginId }; }
</script><div id="div-results"></div></div></body></html>`;

const attempts = {
  501: [`<div class="row"><div class="col-sm-2">1件中 1 〜 1件</div></div><table><thead><tr><th>ページ</th><th>問題番号</th><th>問題</th><th>解答</th><th>正誤</th><th>得点</th></tr></thead><tbody>
    <tr><td rowspan="2">1</td><td>1</td><td class="col-question"><div class="div-instructions"><div>SQLの "SELECT" とは？</div><div>1つ選ぶ</div></div></td><td>A.検索, 抽出</td><td><img src="/lms/common/images/icons/point_good.png"></td><td>10 点</td></tr>
    <tr><td>2</td><td>正規化の目的</td><td>重複を減らす</td><td><img src="/lms/common/images/icons/point_worst.png"></td><td></td></tr>
  </tbody></table>`],
  502: [
    `<div class="col-sm-2">2件中 1 〜 1件</div><ul class="pagination"><li><a class="a-exec-pager" page="2">2</a></li></ul><table><thead><tr><th>ページ</th><th>問題番号</th><th>問題</th><th>正解</th><th>解答</th><th>正誤</th><th>得点</th><th>先生からのコメント</th></tr></thead><tbody>
      <tr><td>1</td><td>1</td><td>最小単位は？</td><td>A.項目</td><td>A.項目</td><td><img src="/lms/common/images/icons/point_good.png"></td><td>10 点</td><td>よくできました</td></tr></tbody></table>`,
    `<div class="col-sm-2">2件中 2 〜 2件</div><table><thead><tr><th>ページ</th><th>問題番号</th><th>問題</th><th>正解</th><th>解答</th><th>正誤</th><th>得点</th><th>先生からのコメント</th></tr></thead><tbody>
      <tr><td>1</td><td>1</td><td>最小単位は？</td><td>A.項目</td><td>B.セル</td><td><img src="/lms/common/images/icons/point_worst.png"></td><td></td><td></td></tr></tbody></table>`
  ],
  503: [`<div class="text-center">この小テストの結果は公開されていません。</div>`]
};

const server = http.createServer((req, res) => {
  const file = path.join(process.cwd(), new URL(req.url, "http://localhost").pathname);
  if (!fs.existsSync(file)) return res.writeHead(404).end();
  res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    const requests = [];
    let loggedOut = false;
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("https://portal.iwasaki.ac.jp/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      requests.push(`${request.method()} ${url.pathname}${url.search}${request.postData() ? ` ${request.postData()}` : ""}`);
      const html = (body) => route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body, headers: { "Access-Control-Allow-Origin": request.headers().origin || "*", "Access-Control-Allow-Credentials": "true" } });
      if (loggedOut) return html('<form id="div-login-form"><input name="login_id"><input name="password" type="password"></form>');
      if (request.method() === "POST") return html(new URLSearchParams(request.postData()).get("class_id") === "10175" ? gradeList : "<table><thead><tr><th>教材名</th></tr></thead><tbody></tbody></table>");
      const result = url.pathname.match(/\/plugin\/quiz\/result\/(\d+)\//)?.[1];
      if (result) return html(resultPage(result));
      if (url.searchParams.get("action") === "plugin_quiz_ajax_result_list") {
        const list = attempts[url.searchParams.get("plugin_id")];
        return html(list[Number(url.searchParams.get("p")) - 1] || list[0]);
      }
      return route.fulfill({ status: 404, body: "" });
    });
    await page.addInitScript((snapshot) => {
      if (!localStorage.getItem("seeded")) {
        localStorage.setItem("seeded", "1");
        localStorage.setItem("studylogBridgeSnapshotV1", JSON.stringify(snapshot));
      }
      // background.js の chrome.downloads の代わり。保存したファイルを window.__files に残す（.xlsx は base64 のまま）。
      window.__files = {};
      window.chrome = { runtime: { async sendMessage(message) {
        if (message?.type !== "studylog-bridge:download") return undefined;
        const comma = message.url.indexOf(",");
        const text = message.url.slice(0, comma).endsWith(";base64") ? message.url : decodeURIComponent(message.url.slice(comma + 1));
        const key = [window.StudylogDownloadRules.joinPath(message.directory), message.filename].filter(Boolean).join("/");
        window.__files[key] = text;
        return { ok: true, filename: message.filename };
      } } };
    }, snapshot);
    await page.goto(`http://127.0.0.1:${server.address().port}/dashboard.html?view=tasks&now=2026-11-30T08:00:00`);

    // 課題ページの絞り込みで選んだ科目を初期値にして開く。
    await page.selectOption('[data-task-view-select="course"]', "10175");
    await page.click("[data-quiz-bulk-export]");
    const dialog = page.locator("#studylog-quiz-bulk-export");
    await dialog.locator(".quiz-bulk-item").first().waitFor();
    assert.equal(await dialog.locator("[data-course]").inputValue(), "10175");
    const items = await dialog.locator(".quiz-bulk-item").evaluateAll((nodes) => nodes.map((node) => ({
      text: node.innerText.replace(/\s+/g, " ").trim(),
      disabled: node.querySelector("input").disabled,
      checked: node.querySelector("input").checked
    })));
    // レポート・掲示板・クイズと分からないリンク無しの行は出さない。リンクの無いクイズは理由つきで選べない。
    assert.deepEqual(items, [
      { text: "4/7(火) 第1回 クイズ1", disabled: false, checked: true },
      { text: "4/14(火) 第2回 クイズ2 2回中の最新", disabled: false, checked: true },
      { text: "日付不明 第3回 クイズ3 補講 未受験", disabled: true, checked: false },
      // 授業回の名前が成績一覧と違っても、取得済みの課題から授業回をたどる。
      { text: "4/28(火) 第4回 非公開クイズ", disabled: false, checked: true }
    ]);
    assert.equal(await dialog.locator("[data-count]").innerText(), "3 / 3件を選択");
    assert.equal(requests.filter((line) => line.startsWith("POST")).length, 1, "the grade list is read once");
    assert.match(requests[0], /action=glexa_ajax_class_grade_list&class_id=10175/);

    // 1つのCSVにまとめる。結果を表示できないクイズは除いて、その旨を知らせる。
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /保存しました/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    const status = await dialog.locator("[data-status]").innerText();
    assert.match(status, /2件のクイズ（3行）を「ダウンロード \/ データベース_クイズ解答\.csv」に保存しました。/);
    assert.match(status, /読み込めなかった1件（「非公開クイズ」）は含めていません。/);
    assert.match(await dialog.locator(".quiz-bulk-item", { hasText: "非公開クイズ" }).innerText(), /解答を表示できません/);
    const merged = await page.evaluate(() => window.__files["データベース_クイズ解答.csv"]);
    assert.ok(merged.startsWith("﻿"), "CSV has a BOM for Excel");
    assert.equal(merged.slice(1), [
      '"授業回","授業日","クイズ名","ページ","問題番号","問題","正解","解答","正誤","得点","解説","先生からのコメント"',
      '"第1回","2026-04-07","クイズ1","1","1","SQLの ""SELECT"" とは？\n1つ選ぶ","","A.検索, 抽出","○","10","",""',
      '"第1回","2026-04-07","クイズ1","1","2","正規化の目的","","重複を減らす","×","","",""',
      // 受講履歴の1ページ目が最新の受験。最新だけを出力する。
      '"第2回","2026-04-14","クイズ2","1","1","最小単位は？","A.項目","A.項目","○","10","","よくできました"'
    ].join("\r\n") + "\r\n");
    const listRequests = requests.filter((line) => line.includes("plugin_quiz_ajax_result_list"));
    assert.deepEqual(listRequests.map((line) => new URL(line.split(" ")[1], "https://x").searchParams.get("p")), ["1", "1", "1"], "only the latest attempt is read");
    assert.ok(listRequests.every((line) => line.startsWith("GET ")), "results are only read");

    // クイズごとに別のCSVにする。科目名のフォルダーに分ける。
    await dialog.locator('.quiz-bulk-item:has-text("非公開クイズ") input').uncheck();
    await dialog.locator('[name="quiz-bulk-mode"][value="split"]').check();
    assert.match(await dialog.locator("[data-hint]").innerText(), /「ダウンロード \/ データベース」に「授業回_クイズ名_解答\.csv」を1件ずつ保存します。/);
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /2件のCSVを/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    const files = await page.evaluate(() => Object.keys(window.__files).sort());
    assert.deepEqual(files, ["データベース/第1回_クイズ1_解答.csv", "データベース/第2回_クイズ2_解答.csv", "データベース_クイズ解答.csv"]);
    const split = await page.evaluate(() => window.__files["データベース/第2回_クイズ2_解答.csv"]);
    assert.equal(split.slice(1).split("\r\n")[0], '"ページ","問題番号","問題","正解","解答","正誤","得点","解説","先生からのコメント"');

    // Excel 形式で「クイズごと」を選ぶと、クイズごとのシートを持つ1つのファイルにする。
    await dialog.locator('[name="quiz-bulk-format"][value="xlsx"]').check();
    assert.equal(await dialog.locator("[data-export]").innerText(), "Excelで保存");
    assert.equal(await dialog.locator('[data-mode-label="split"]').innerText(), "クイズごとにシートを分ける");
    assert.match(await dialog.locator("[data-hint]").innerText(), /「ダウンロード」に「データベース_クイズ別解答\.xlsx」を1つ保存し/);
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /シートに分けて/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    const splitBook = readXlsx(fromDataUrl(await page.evaluate(() => window.__files["データベース_クイズ別解答.xlsx"])));
    assert.deepEqual(splitBook.names, ["第1回_クイズ1", "第2回_クイズ2"]);
    assert.deepEqual(splitBook.sheets[1], [
      ["ページ", "問題番号", "問題", "正解", "解答", "正誤", "得点", "解説", "先生からのコメント"],
      ["1", "1", "最小単位は？", "A.項目", "A.項目", "○", "10", "", "よくできました"]
    ]);

    // 「1つのシートにまとめる」は、CSVの「1つにまとめる」と同じ表を1シートに入れる。
    await dialog.locator('[name="quiz-bulk-mode"][value="merge"]').check();
    assert.equal(await dialog.locator('[data-mode-label="merge"]').innerText(), "1つのシートにまとめる");
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /データベース_クイズ解答\.xlsx」に保存しました/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    const mergedBook = readXlsx(fromDataUrl(await page.evaluate(() => window.__files["データベース_クイズ解答.xlsx"])));
    assert.deepEqual(mergedBook.names, ["データベース"]);
    assert.equal(mergedBook.sheets[0].length, 4);
    assert.deepEqual(mergedBook.sheets[0][1], ["第1回", "2026-04-07", "クイズ1", "1", "1", 'SQLの "SELECT" とは？\n1つ選ぶ', "", "A.検索, 抽出", "○", "10", "", ""]);

    // 「保存先を指定」では、選んだフォルダーに直接書き込む。配布物のフォルダー名は挟まない。
    await page.evaluate(stubFolderPicker);
    const downloadsRadio = dialog.locator('[value="downloads"]');
    assert(await downloadsRadio.isChecked(), "Chrome's downloads are the default");
    await dialog.locator('[value="folder"]').check();
    assert(await dialog.locator("[data-export]").isDisabled(), "saving waits for a folder");
    await dialog.locator("[data-pick-folder]").click();
    await page.waitForFunction(() => /「指定先」に/.test(document.querySelector("#studylog-quiz-bulk-export [data-hint]").textContent));
    const downloadCount = await page.evaluate(() => Object.keys(window.__files).length);
    await dialog.locator('[name="quiz-bulk-format"][value="csv"]').check();
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /「指定先 \/ データベース_クイズ解答\.csv」に保存しました/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    await dialog.locator('[name="quiz-bulk-mode"][value="split"]').check();
    assert.match(await dialog.locator("[data-hint]").innerText(), /「指定先 \/ データベース」に/);
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /2件のCSVを「指定先 \/ データベース」に保存しました/.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    await dialog.locator('[name="quiz-bulk-format"][value="xlsx"]').check();
    await dialog.locator("[data-export]").click();
    await page.waitForFunction(() => /シートに分けて「指定先 \//.test(document.querySelector("#studylog-quiz-bulk-export [data-status]").textContent));
    const written = await readFolder(page);
    assert.deepEqual(Object.keys(written).sort(), [
      "指定先/データベース/第1回_クイズ1_解答.csv",
      "指定先/データベース/第2回_クイズ2_解答.csv",
      "指定先/データベース_クイズ別解答.xlsx",
      "指定先/データベース_クイズ解答.csv"
    ]);
    assert.ok(written["指定先/データベース_クイズ解答.csv"].startsWith("\ufeff"), "CSV has a BOM for Excel");
    assert.deepEqual(readXlsx(fromDataUrl(written["指定先/データベース_クイズ別解答.xlsx"])).names, ["第1回_クイズ1", "第2回_クイズ2"]);
    assert.equal(await page.evaluate(() => Object.keys(window.__files).length), downloadCount, "chrome.downloads is not used");
    await downloadsRadio.check();
    await dialog.locator('[name="quiz-bulk-mode"][value="merge"]').check();

    // 科目を変えると、その科目の成績一覧を読み直す。クイズが無ければ案内を出す。
    await dialog.locator("[data-course]").selectOption("2");
    await page.waitForFunction(() => /結果を読めるクイズがありません/.test(document.querySelector("#studylog-quiz-bulk-export [data-list]").textContent));
    assert.equal(await dialog.locator("[data-export]").isDisabled(), true);

    // ログインが切れていれば、ログインを促す。
    loggedOut = true;
    await dialog.locator("[data-course]").selectOption("10175");
    await page.waitForFunction(() => /ログインしていません/.test(document.querySelector("#studylog-quiz-bulk-export [data-list]").textContent));

    await dialog.locator("[data-close]").click();
    await page.locator("#studylog-quiz-bulk-export").waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
    console.log("quiz bulk export browser smoke: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
