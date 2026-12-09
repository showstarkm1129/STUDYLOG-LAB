const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { assertStable } = require("./layout-shift.cjs");

// 選んだ・押したときに、案内・状態の文・バーなどが出入りして、周りのUIが押し出されないこと。
// 1) CSS: 状態の文を「空なら display:none」で出し入れしない（場所を取っておく）。
// 2) ダッシュボードの主な操作で、押したものや近くのボタンの位置が変わらない。
const root = path.resolve(__dirname, "..");

// 空のときに消してよいのは、下に何も無い（押し出す相手がいない）か、開いた時点で決まり操作では変わらない欄だけ。
const EMPTY_HIDE_ALLOWED = new Map([
  ["bulk-download.css", ["[data-save-summary]", "[data-status]", "[data-errors]"]],
  ["quiz-export.css", ["[data-status]"]],
  ["quiz-bulk-export.css", [".quiz-bulk-status"]],
  ["save-destination.css", ["small"]],
  ["quiz-assist.css", [".studylog-quiz-preview-note"]]
]);

function checkEmptyHideRules() {
  const files = fs.readdirSync(root).filter((name) => name.endsWith(".css"));
  for (const name of files) {
    const css = fs.readFileSync(path.join(root, name), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const match of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
      if (!/display\s*:\s*none/.test(match[2])) continue;
      for (const selector of match[1].split(",").map((part) => part.trim()).filter((part) => part.endsWith(":empty"))) {
        const allowed = (EMPTY_HIDE_ALLOWED.get(name) || []).some((suffix) => selector.endsWith(`${suffix}:empty`));
        assert(allowed, `${name}: 「${selector} { display: none }」は文が出たときに周りを押し出します。min-height などで場所を取っておいてください。`);
      }
    }
  }
}

const courses = [{ classId: "1", name: "Linux I", period: "2026/10/01〜2027/01/31" }, { classId: "2", name: "Java基礎", period: "2026/10/01〜2027/01/31" }];
const snapshot = {
  schemaVersion: 3, collectedAt: "2026-11-10T08:00:00+09:00", academicYear: 2026, courses,
  directories: [
    { classId: "1", directoryId: "11", title: "第1回 ガイダンス", lessonNumber: 1, lessonDate: "2026-10-01", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "第2回 シェル", lessonNumber: 2, lessonDate: "2026-10-08", academicYear: 2026 },
    { classId: "2", directoryId: "21", title: "第1回 変数", lessonNumber: 1, lessonDate: "2026-11-12", academicYear: 2026 }
  ],
  reports: [
    { classId: "1", directoryId: "11", title: "課題01", status: "提出済 (100点)", kind: "レポート", href: "/lms/class/1/11/", academicYear: 2026 },
    { classId: "1", directoryId: "12", title: "課題02", status: "未提出", kind: "レポート", href: "/lms/class/1/12/", academicYear: 2026 },
    { classId: "2", directoryId: "21", title: "Java課題", status: "未提出", kind: "レポート", href: "/lms/class/2/21/", academicYear: 2026 }
  ],
  timetableSlots: []
};
const prefs = { attendanceWatch: { slackWebhookUrl: "https://hooks.slack.com/services/T000/B000/XXXX", channels: { slack: true } } };

const server = http.createServer((req, res) => {
  const file = path.join(root, new URL(req.url, "http://localhost").pathname);
  if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return res.writeHead(404).end();
  res.setHeader("Content-Type", ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css" })[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});

(async () => {
  checkEmptyHideRules();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(({ snapshot, prefs }) => {
      const data = { studylogBridgeSnapshotV1: snapshot, studylogDashboardPreferencesV1: prefs };
      const pick = (keys) => keys === null || keys === undefined ? { ...data } : Object.fromEntries([keys].flat().filter((key) => key in data).map((key) => [key, data[key]]));
      window.chrome = {
        storage: { local: { async get(keys) { return pick(keys); }, async set(values) { Object.assign(data, values); }, async remove() {} } },
        runtime: { async sendMessage() { return { ok: true }; }, getURL: (name) => name }
      };
    }, { snapshot, prefs });
    await page.goto(`http://127.0.0.1:${server.address().port}/dashboard.html?view=tasks&now=2026-11-10T08:00:00`);
    const inbox = page.locator('[data-dashboard-card="pending-overview"]');
    await inbox.waitFor();

    // 授業回: 1つ目を選ぶと「N回を選択中」のバーが出るが、一覧の行は押し下げない。
    await inbox.locator('[data-task-filter="lessons"]').click();
    await inbox.locator('[data-lesson-select="2:21"]').waitFor();
    await assertStable(page, ['[data-lesson-select="1:11"]', '[data-lesson-select="2:21"]', '[data-dashboard-card="pending-overview"] .widget-task-scroll'],
      () => inbox.locator('[data-lesson-select="1:11"]').check(), "授業回を選ぶ");
    assert.match(await inbox.locator(".lesson-save-bar").innerText(), /1回を選択中/);
    await assertStable(page, ['[data-lesson-select="1:11"]', '[data-lesson-select="2:21"]'],
      () => inbox.locator("[data-lesson-clear]").click(), "授業回の選択を解除する");

    // 未対応: 絞り込みを変えても、一覧の上端は動かない（件数の行は常にある）。
    await inbox.locator('[data-task-filter="pending"]').click();
    await assertStable(page, ['[data-dashboard-card="pending-overview"] .widget-task-scroll'],
      () => page.selectOption('[data-task-view-select="course"]', "1"), "科目で絞り込む");
    await assertStable(page, ['[data-dashboard-card="pending-overview"] .widget-task-scroll'],
      () => inbox.locator("[data-task-view-reset]").click(), "絞り込みを解除する");

    // データ管理: 秘密の値を含む項目を選んで警告が出ても、保存先と書き出すボタンは動かない。
    await page.click("#open-settings-menu");
    await page.click("#open-data-dialog");
    const secret = page.locator('input[name="backup-export-category"][value="connections"]');
    await secret.waitFor();
    // 操作の前に見える位置へ動かしておく（Playwright のスクロールを位置の変化と取り違えないように）。
    await secret.scrollIntoViewIfNeeded();
    await assertStable(page, ["#backup-destination", "#backup-export"],
      () => secret.check(), "連携情報を書き出しに含める");
    assert(await page.locator("#backup-secret-warning").isVisible(), "the warning is shown");
    // 下のほうで折りたたみを開いても、ダイアログの上端（見出し・閉じる）は動かない。
    await page.locator(".legacy-json summary").scrollIntoViewIfNeeded();
    await assertStable(page, ["#data-dialog", ".legacy-json summary"],
      () => page.locator(".legacy-json summary").click(), "以前の形式の欄を開く", { keys: ["x", "y"] });
    await page.keyboard.press("Escape");

    // ページを整理: 左メニューが広がっても、本体は右へ押し出されない。
    await assertStable(page, [".main-content"], async () => {
      await page.click("#open-settings-menu");
      await page.click("#organize-pages");
    }, "ページを整理する");
    await page.click("#finish-organize-pages");

    assert.deepEqual(errors, []);
    console.log("ui stability browser smoke: ok");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
