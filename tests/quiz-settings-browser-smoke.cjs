const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

require("../rules/backup-rules.js");
require("../rules/quiz-settings-rules.js");
const Backup = globalThis.StudylogBackupRules;
const QuizRules = globalThis.StudylogQuizSettingsRules;

const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-quiz-settings-"));

const quizHtml = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>確認クイズ (1 / 1) | Quiz</title></head>
<body class="body-quiz quiz-do">
  <h1>確認クイズ</h1>
  <div id="div-questions">
    <form id="form-answers" method="post" action="/lms/plugin/quiz/view/1">
      <input type="hidden" name="quiz_id" value="1">
      <input type="hidden" name="content_id" value="2">
      <input type="hidden" name="page_number" value="1">
      <input type="hidden" name="prev_page_number" value="1">
      <table class="table-quiz"><tr><td class="do_table"><strong>1</strong></td>
      <td class="do_table question_1">
        <div class="div-instructions">Q1. 説明を入力してください</div>
        <input type="text" class="form-control x-answer text-middle" name="answers[11]" size="50" value="初期値">
        <input type="hidden" name="question_ids[11]" value="111">
      </td></tr></table>
      <table class="table-quiz"><tr><td class="do_table"><strong>2</strong></td>
      <td class="do_table question_2">
        <div class="div-instructions">Q2. 選んでください</div>
        <label><input type="radio" class="x-answer" name="answers[12]" value="a">A. 選択肢A</label>
        <label><input type="radio" class="x-answer" name="answers[12]" value="b">B. 選択肢B</label>
        <input type="hidden" name="question_ids[12]" value="112">
      </td></tr></table>
    </form>
  </div>
</body></html>`;

(async () => {
  // 1. バックアップ・復元ルール単体の確認
  const customPrefs = {
    manualCompleted: ["k1"],
    quizFeatures: QuizRules.examDisableAll()
  };
  const backup = Backup.buildBackup({ [QuizRules.PREFS_KEY]: customPrefs });
  const parsed = Backup.parseBackup(JSON.stringify(backup));
  assert.equal(parsed.ok, true);
  const plan = Backup.planRestore({}, parsed.backup, ["dashboard"]);
  assert.deepEqual(plan.set[QuizRules.PREFS_KEY].quizFeatures, QuizRules.examDisableAll());

  // 2. 実拡張機能でのクイズ画面・ダッシュボード連携テスト
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });

  try {
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent("serviceworker");
    const extensionId = worker.url().split("/")[2];
    const extensionOrigin = `chrome-extension://${extensionId}`;
    const saves = [];

    await context.route("https://portal.iwasaki.ac.jp/**", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "POST" && url.pathname === "/lms/") {
        saves.push(new URLSearchParams(req.postData() || "").get("action"));
        return route.fulfill({ contentType: "application/json", body: "{}" });
      }
      if (req.method() === "POST") return route.fulfill({ contentType: "text/html", body: "<p>ok</p>" });
      if (url.pathname.startsWith("/lms/plugin/quiz/view/")) return route.fulfill({ contentType: "text/html", body: quizHtml });
      return route.fulfill({ status: 404, body: "" });
    });

    const quizTab = await context.newPage();
    const dashTab = await context.newPage();
    const errors = [];
    quizTab.on("pageerror", (e) => errors.push(`quiz: ${e.message}`));
    dashTab.on("pageerror", (e) => errors.push(`dash: ${e.message}`));

    await quizTab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/1");
    const settingsBtn = quizTab.getByRole("button", { name: "表示設定", exact: true });
    const importBtn = quizTab.getByRole("button", { name: "CSV・Excel読込", exact: true });
    const exportBtn = quizTab.getByRole("button", { name: "CSV・Excel保存", exact: true });

    await settingsBtn.waitFor();
    await importBtn.waitFor();
    await exportBtn.waitFor();
    await quizTab.waitForSelector(".studylog-quiz-mirror");

    // 並び順: [表示設定] [CSV・Excel読込] [CSV・Excel保存]
    const order = await quizTab.evaluate(() => [...document.getElementById("studylog-quiz-export-toolbar").children].map((el) => el.id));
    assert.deepEqual(order, ["studylog-quiz-settings-button", "studylog-quiz-import-button", "studylog-quiz-export-button"]);

    // クイズ画面で個別にオフにして即反映されるか確認
    await settingsBtn.click();
    const qDialog = quizTab.locator("#studylog-quiz-settings-dialog");
    await qDialog.waitFor();
    assert(await qDialog.locator("[data-all]").isChecked());
    assert(await qDialog.locator('[data-feature-id="review"]').isChecked());

    // 閉じるボタンがヘッダの × 用スタイル（透明背景・25px）に上書きされず、ボタンとして表示されていること
    const doneStyle = await qDialog.locator(".studylog-quiz-settings-done").evaluate((el) => {
      const style = getComputedStyle(el);
      return { bg: style.backgroundColor, color: style.color, fontSize: style.fontSize, radius: style.borderRadius };
    });
    assert.equal(doneStyle.bg, "rgb(23, 107, 77)", "閉じるボタンが緑背景のボタンになっていること");
    assert.equal(doneStyle.color, "rgb(255, 255, 255)", "閉じるボタンの文字が白であること");
    assert.equal(doneStyle.fontSize, "13px", "閉じるボタンの文字サイズが×の25pxになっていないこと");
    assert.equal(doneStyle.radius, "8px");

    // 記述補助をオフ -> ミラー・文字数・wrapper が即消えて元の input に戻る
    await qDialog.locator('[data-feature-id="assist"]').uncheck();
    await quizTab.waitForFunction(() => !document.querySelector(".studylog-quiz-field") && !document.querySelector(".studylog-quiz-mirror"));
    assert.equal(await quizTab.locator('[name="answers[11]"]').inputValue(), "初期値");
    assert.equal(await quizTab.locator('[name="answers[11]"]').getAttribute("tabindex"), null);
    assert(await qDialog.locator("[data-all]").evaluate((el) => el.indeterminate), "一部オフで全選択は中間状態");

    // CSV・Excel保存 と CSV・Excel読込 もオフ -> ボタンだけ消えて表示設定ボタンは残る
    await qDialog.locator('[data-feature-id="export"]').uncheck();
    await qDialog.locator('[data-feature-id="import"]').uncheck();
    await quizTab.waitForFunction(() => !document.querySelector("#studylog-quiz-export-button") && !document.querySelector("#studylog-quiz-import-button"));
    assert.equal(await settingsBtn.count(), 1);

    // 自動保存をオフ -> ラジオ選択しても自動保存通信が飛ばない
    await qDialog.locator('[data-feature-id="autosave"]').uncheck();
    await qDialog.locator(".studylog-quiz-settings-done").click();
    const savesBefore = saves.length;
    await quizTab.locator('[name="answers[12]"][value="a"]').check();
    await quizTab.waitForTimeout(500);
    assert.equal(saves.length, savesBefore, "自動保存オフ時は通信しない");

    // すべて選択で一括オンに戻す -> ミラーやボタンがすべて即復活する
    await settingsBtn.click();
    await qDialog.locator("[data-all]").check();
    await quizTab.waitForSelector(".studylog-quiz-mirror");
    await exportBtn.waitFor();
    await importBtn.waitFor();
    assert.equal(await quizTab.locator('[name="answers[11]"] ~ .studylog-quiz-mirror').inputValue(), "初期値");

    // 「すべて無効にして隠す」 -> ツールバーもボタンも補助UIも完全消滅し、リロードしても出ない
    await qDialog.locator("[data-exam-off]").click();
    await quizTab.waitForFunction(() => !document.querySelector("#studylog-quiz-export-toolbar") && !document.querySelector(".studylog-quiz-field"));
    await quizTab.reload();
    await quizTab.waitForSelector("#form-answers");
    await quizTab.waitForTimeout(300);
    assert.equal(await quizTab.locator("#studylog-quiz-export-toolbar").count(), 0, "再読み込み後もボタンは出ない");
    assert.equal(await quizTab.locator(".studylog-quiz-field").count(), 0, "再読み込み後も記述補助は出ない");

    // ダッシュボードの表示設定画面からオンに戻すと、開いているクイズ画面に即座に復活する
    await dashTab.goto(`${extensionOrigin}/dashboard.html`);
    await dashTab.click("#open-settings-menu");
    await dashTab.click("#open-display-settings-dialog");
    const dDialog = dashTab.locator("#display-settings-dialog");
    await dDialog.waitFor();
    assert.equal(await dDialog.locator("#quiz-features-all").isChecked(), false);
    assert.equal(await dDialog.locator("#quiz-features-hide-controls").isChecked(), true);
    assert.equal(await dDialog.locator('[data-quiz-feature="review"]').isChecked(), false);

    // ダッシュボード上で「すべて選択」が「すべて無効にして隠す」と同じ見出し行（隣）に配置されていること
    const headAlignment = await dDialog.evaluate(() => {
      const allBox = document.querySelector(".display-settings-all-check").getBoundingClientRect();
      const examBox = document.getElementById("quiz-features-exam-off").getBoundingClientRect();
      return { sameRow: Math.abs(allBox.top - examBox.top) < 6, leftOfExam: allBox.right <= examBox.left + 1 };
    });
    assert(headAlignment.sameRow && headAlignment.leftOfExam, "すべて選択はすべて無効にして隠すの隣に並ぶ");

    await dDialog.locator("#quiz-features-hide-controls").uncheck();
    await dDialog.locator("#quiz-features-all").check();

    await quizTab.waitForSelector("#studylog-quiz-settings-button");
    await quizTab.waitForSelector("#studylog-quiz-export-button");
    await quizTab.waitForSelector("#studylog-quiz-import-button");
    await quizTab.waitForSelector(".studylog-quiz-mirror");

    // ダッシュボードからバックアップファイル書き出しに quizFeatures が含まれること
    await dDialog.locator('[data-close-dialog="display-settings-dialog"]').click();
    await dashTab.click("#open-settings-menu");
    await dashTab.click("#open-data-dialog");
    const [download] = await Promise.all([
      dashTab.waitForEvent("download"),
      dashTab.click("#backup-export")
    ]);
    const exportedPath = await download.path();
    const exported = JSON.parse(fs.readFileSync(exportedPath, "utf8"));
    assert.deepEqual(exported.data.dashboard[QuizRules.PREFS_KEY].quizFeatures, QuizRules.DEFAULT_QUIZ_FEATURES);

    // いったん全部オフ＆隠す状態へ変えたあと、先ほどのバックアップを復元して全オンに戻ることを確認
    await dashTab.click('[data-close-dialog="data-dialog"], #data-dialog button[value="cancel"]');
    await dashTab.click("#open-settings-menu");
    await dashTab.click("#open-display-settings-dialog");
    await dDialog.locator("#quiz-features-exam-off").click();
    await quizTab.waitForFunction(() => !document.querySelector("#studylog-quiz-export-toolbar"));
    await dDialog.locator('[data-close-dialog="display-settings-dialog"]').click();
    await dashTab.click("#open-settings-menu");
    await dashTab.click("#open-data-dialog");
    await dashTab.setInputFiles("#backup-import", exportedPath);
    await dashTab.waitForSelector("#backup-restore-run");
    await dashTab.click("#backup-restore-run");
    await dashTab.waitForFunction(() => document.querySelector("#backup-restore").hidden);
    await quizTab.waitForSelector("#studylog-quiz-settings-button");
    await quizTab.waitForSelector("#studylog-quiz-export-button");
    await quizTab.waitForSelector("#studylog-quiz-import-button");

    assert.deepEqual(errors, [], `errors:\n${errors.join("\n")}`);
    console.log("quiz settings browser smoke test: ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
