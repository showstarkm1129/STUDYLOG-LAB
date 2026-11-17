const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require("@playwright/test");

const root = path.resolve(__dirname, "..");
const scripts = new Set(["rules/task-rules.js", "report-feedback.js"]);
const server = { comments: {}, loggedOut: false, calls: [] };

// 実際の結果ページと同じ入れ子（提出ごとの fieldset の中に評価ごとの fieldset）。
function resultPage(id) {
  const comment = server.comments[id] ?? "提出ありがとうございます！<br>お疲れ様でした。";
  return `<!doctype html><html><body><div class="modal"><div class="panel-heading">別のパネル</div></div><div class="main"><div class="container"><div class="panel panel-default">
    <div class="panel-heading list_body"><i class="mark"></i>レポートの評価 <a href="/lms/class/10/" class="btn">クラスへ戻る</a></div>
    <div class="panel-body form_box"><div class="row"><div class="col-sm-6"><h3>課題${id}</h3></div></div>
      <div><fieldset><legend><b>1.</b> 2026年11月2日(月) 10:12 平均点: 100</legend><div class="row"><div class="col-sm-6"><fieldset><legend> t1200045 先生 2026年11月4日(水) 09:52 </legend><table class="table-horizontal"><tbody><tr><th>評価コメント</th><td> ${comment} </td></tr><tr><th>得点</th><td> 100 </td></tr></tbody></table></fieldset></div></div></fieldset></div>
    </div></div></div></div></body></html>`;
}

function gradeList(count) {
  const rows = Array.from({ length: count }, (_, index) => `<tr><td>第${index + 1}回</td><td><a href="/lms/plugin/report/result/${index + 1}/"> 課題${index + 1} </a></td><td></td><td>100</td></tr>`).join("");
  // 同じ名前のレポートが2つある場合は、授業回の教材一覧で特定する。
  return `<table>${rows}<tr><td>第9回</td><td><a href="/lms/plugin/report/result/901/">同名課題</a></td></tr><tr><td>第10回</td><td><a href="/lms/plugin/report/result/902/">同名課題</a></td></tr></table>`;
}

// 実際のログイン切れの応答と同じく、200でログイン画面の枠だけを返す。
const loginShell = '<!doctype html><html><body><div class="v2-screen"><div class="login"><div class="panel panel-login"><div class="panel-heading">岩崎学園スタログ</div><div class="panel-body"><div id="div-login-form" redirect="plugin/report/result/1/"></div></div></div></div></div></body></html>';

const http_ = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/lms/" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const params = new URLSearchParams(body);
    server.calls.push(params.get("action"));
    if (server.loggedOut) return res.end(loginShell);
    if (params.get("action") === "glexa_ajax_class_grade_list") return res.end(JSON.stringify({ success: true, html: gradeList(Number(server.gradeCount || 2)) }));
    if (params.get("action") === "glexa_ajax_class_content_list") {
      assert.equal(params.get("directory_id"), "209");
      return res.end(JSON.stringify({ success: true, html: '<table><tr><td><b> 同名課題 </b></td></tr><tr class="toggle-area"><td><a href="/lms/content/1/report/x/">受講</a><a href="/lms/plugin/report/result/902/">結果</a></td></tr></table>' }));
    }
    res.statusCode = 400;
    return res.end();
  }
  const result = url.pathname.match(/^\/lms\/plugin\/report\/result\/(\d+)\/$/);
  if (result) {
    server.calls.push(`result:${result[1]}`);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(server.loggedOut ? loginShell : resultPage(result[1]));
  }
  if (url.pathname === "/page.html") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(`<!doctype html><html><body><script src="/rules/task-rules.js"></script><script src="/report-feedback.js"></script></body></html>`);
  }
  const file = url.pathname.slice(1);
  if (!scripts.has(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader("Content-Type", "text/javascript");
  res.end(fs.readFileSync(path.join(root, file)));
});

const report = (id, status = "提出済 (100点)", extra = {}) => ({ classId: "10", directoryId: String(200 + id), kind: "レポート", title: `課題${id}`, status, href: `/lms/class/10/${200 + id}/`, academicYear: 2026, ...extra });

(async () => {
  await new Promise((resolve) => http_.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${http_.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`${base}/page.html`);
    await page.evaluate(() => {
      const data = {};
      window.memoryStorage = {
        data,
        get: async (key) => ({ [key]: data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key])) }),
        set: async (values) => Object.entries(values).forEach(([key, value]) => { data[key] = JSON.parse(JSON.stringify(value)); })
      };
      window.clock = Date.parse("2026-11-09T09:00:00Z");
      window.sleeps = [];
      window.makeRunner = () => StudylogReportFeedback.createRunner({
        storage: window.memoryStorage,
        fetchText: (path) => fetch(path).then((response) => response.text()),
        fetchAjaxHtml: (action, params) => fetch("/lms/", { method: "POST", body: new URLSearchParams({ action, ...params }) }).then((response) => response.text()).then((text) => { try { return JSON.parse(text).html; } catch { return text; } }),
        sleep: async (ms) => { window.sleeps.push(ms); },
        now: () => window.clock
      });
      window.visit = (snapshot) => window.makeRunner().runVisit(snapshot);
      window.store = () => window.memoryStorage.data[StudylogReportFeedback.STORE_KEY];
    });

    // 1. 初回: すでに採点済みのものは読み取るが新着にしない。成績一覧1回＋結果ページ2回。
    const first = { academicYear: 2026, reports: [report(1), report(2), report(3, "提出済 (未採点)")] };
    let summary = await page.evaluate((snapshot) => window.visit(snapshot), first);
    assert.equal(summary.read, 2);
    assert.equal(summary.requests, 3);
    assert.deepEqual(server.calls, ["glexa_ajax_class_grade_list", "result:1", "result:2"]);
    let entries = await page.evaluate(() => StudylogReportFeedback.feedbackEntries(window.store(), {}));
    assert.equal(entries.length, 2);
    assert.ok(entries.every((entry) => !entry.unread), "feedback that already existed is not news");
    assert.equal(entries[0].comment, "提出ありがとうございます！\nお疲れ様でした。", "line breaks survive");
    assert.equal(entries[0].score, 100);
    assert.equal(new Date(entries[0].evaluatedAt).getDate(), 4);
    assert.ok((await page.evaluate(() => window.sleeps)).every((ms) => ms === 1500), "requests are spaced out");
    assert.equal(await page.evaluate((snapshot) => window.makeRunner().hasWork(snapshot), first), false);

    // 2. 新しく採点されたものは、同じ訪問のうちに読み、IDは保存済みでも成績一覧から引く。
    server.calls = [];
    const graded = { ...first, reports: [report(1), report(2), report(3, "提出済 (90点)")] };
    server.gradeCount = 3;
    summary = await page.evaluate((snapshot) => { window.clock += 60 * 60 * 1000; return window.visit(snapshot); }, graded);
    assert.deepEqual(server.calls, ["glexa_ajax_class_grade_list", "result:3"], "only the newly graded report is read");
    entries = await page.evaluate(() => StudylogReportFeedback.feedbackEntries(window.store(), {}));
    assert.equal(entries.filter((entry) => entry.unread).length, 1);
    assert.equal(entries[0].change, "new");

    // 3. 点数は同じでコメントだけ直された場合、24時間後の読み直しで「コメント更新」になる。結果IDは保存済みなので一覧は読まない。
    server.calls = [];
    server.comments["1"] = "修正を確認しました。";
    summary = await page.evaluate((snapshot) => { window.clock += 25 * 60 * 60 * 1000; return window.visit(snapshot); }, graded);
    assert.ok(server.calls.every((call) => call.startsWith("result:")), "saved result IDs avoid list requests");
    entries = await page.evaluate(() => StudylogReportFeedback.feedbackEntries(window.store(), {}));
    const edited = entries.find((entry) => entry.resultId === "1");
    assert.equal(edited.change, "updated");
    assert.equal(edited.unread, true);
    assert.equal(edited.comment, "修正を確認しました。");

    // 4. 同名のレポートは教材一覧で特定する。
    server.calls = [];
    const duplicate = { ...graded, reports: [...graded.reports, { ...report(9), title: "同名課題" }] };
    summary = await page.evaluate((snapshot) => window.visit(snapshot), duplicate);
    assert.deepEqual(server.calls, ["glexa_ajax_class_grade_list", "glexa_ajax_class_content_list", "result:902"]);

    // 5. 1回の訪問は40リクエストまで。残りは保存し、次の訪問で続きから読む。
    server.calls = [];
    server.gradeCount = 60;
    const many = { academicYear: 2026, reports: Array.from({ length: 60 }, (_, index) => report(index + 1, "提出済 (95点)")) };
    summary = await page.evaluate((snapshot) => window.visit(snapshot), many);
    assert.equal(summary.requests, 40);
    assert.equal(summary.stoppedBy, "limit");
    const remaining = await page.evaluate(() => window.store().lastVisit.remaining);
    assert.ok(remaining > 0);
    summary = await page.evaluate((snapshot) => window.visit(snapshot), many);
    assert.equal(summary.planned, remaining, "the next visit continues where the last one stopped");

    // 6. ログイン切れでは止まり、保存済みの返信を消さない。
    server.loggedOut = true;
    const before = await page.evaluate(() => Object.keys(window.store().items).length);
    summary = await page.evaluate((snapshot) => { window.clock += 8 * 24 * 60 * 60 * 1000; return window.visit(snapshot); }, many);
    assert.equal(summary.stoppedBy, "logged-out");
    assert.equal(summary.requests, 1);
    assert.equal(await page.evaluate(() => Object.keys(window.store().items).length), before);
    assert.equal(await page.evaluate(() => window.store().items[Object.keys(window.store().items)[0]].comment.length > 0), true);
    server.loggedOut = false;

    // 7. 結果ページを開いたときは、表示中の内容を通信なしで保存する。
    server.calls = [];
    server.comments["2"] = "ページで見たコメント";
    const html = resultPage("2");
    const captured = await page.evaluate(({ html, snapshot }) => window.makeRunner().captureResultPage(new DOMParser().parseFromString(html, "text/html"), "/lms/plugin/report/result/2/", snapshot), { html, snapshot: graded });
    assert.equal(captured.comment, "ページで見たコメント");
    assert.equal(captured.change, "updated");
    assert.deepEqual(server.calls, []);

    assert.deepEqual(errors, []);
    console.log("report feedback browser smoke test: ok");
  } finally {
    await browser.close();
    http_.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
  http_.close();
});
