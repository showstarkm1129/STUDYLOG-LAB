const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium, expect } = require("@playwright/test");
const root = path.resolve(__dirname, "..");
const files = new Set(["mail-api.js", "iportal-api.js", "iportal.js", "iportal-inline.js", "iportal-inline.css"]);
const state = { calls: [], read: new Set(), ignoreRead: false, failList: false, failDetail: false, login: false, malformed: false };
const mails = [
  { id: "101", title: "教室変更のお知らせ", sender: "Webフレームワーククラス" },
  { id: "102", title: "次回の持ち物", sender: "クラウドクラス" },
  { id: "103", title: "既読メール", sender: "先生" }
];
function listHtml(params) {
  const unread = params.get("unread") === "1";
  const items = mails.filter((mail) => !unread || (mail.id !== "103" && !state.read.has(mail.id)));
  const page = Number(params.get("p"));
  // 一覧・未読一覧の双方を複数ページに分ける。
  const rows = items.slice(page - 1, page).map((mail) => `<tr><td class="title"><a class="a-mail-view" mail_id="${mail.id}">${mail.title}</a></td><td class="td-thumbnail">${mail.sender}</td><td><span class="date">2026年10月8日(木) 10:00</span></td></tr>`).join("");
  return `<form id="form-mails"><table><tbody>${rows || '<tr><td>受信メールはありません</td></tr>'}</tbody></table></form>` +
    (page < items.length ? `<a class="a-exec-pager" page="${page + 1}">次へ</a>` : "");
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname === "/lms/" && (req.method === "POST" || url.searchParams.has("action"))) {
    let body = "";
    for await (const chunk of req) body += chunk;
    const params = req.method === "POST" ? new URLSearchParams(body) : url.searchParams;
    state.calls.push(Object.fromEntries(params));
    if (state.login) return res.end('<form id="login">ログイン</form>');
    if (params.get("action") === "glexa_ajax_mail_receive_list") {
      assert.equal(params.get("mode"), "99");
      if (state.failList) { res.statusCode = 503; return res.end(); }
      if (state.malformed) return res.end(JSON.stringify({ success: true, html: '<form id="form-mails"><table><tbody><tr><td>形式変更</td></tr></tbody></table></form>' }));
      return res.end(JSON.stringify({ success: true, html: listHtml(params) }));
    }
    assert.equal(params.get("action"), "glexa_modal_mail_view");
    assert.equal(req.method, "GET");
    const mail = mails.find((mail) => mail.id === params.get("mail_id"));
    assert.ok(mail);
    if (state.failDetail) { res.statusCode = 503; return res.end(); }
    if (!state.ignoreRead) state.read.add(mail.id);
    return res.end(`<script>window.mailScriptExecuted = true</script><h4 class="modal-title">${mail.title}</h4><div class="modal-body"><div><a href="#" class="a-reopen-mail">次へ</a></div><div class="margin-top-lg td-thumbnail"><b>担当の先生</b></div><div class="margin-top-lg"><p>授業は601教室です。</p><p>次の行<br>持ち物を確認してください。</p><a href="https://example.com/guide">詳細を見る</a><script>window.mailScriptExecuted = true</script><img src="/tracking" onerror="window.mailScriptExecuted=true"><a href="javascript:alert(1)">危険なリンク</a></div><div><a href="/lms/file/test123/">案内.pdf</a><a href="javascript:alert(1)">無効な添付</a></div></div>`);
  }
  if (url.pathname === "/lms/" || url.pathname === "/lms/mails/") {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.end(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/iportal-inline.css"><style>body{margin:0;font:14px sans-serif;background:#f6f7f5}header{display:flex;gap:32px;padding:20px;background:white}header a{padding:10px;color:#176b4d}.badge{background:red;color:white;border-radius:12px;padding:3px 6px}main{padding:24px}</style><script>const nativeFetch=fetch;window.fetch=(url,options)=>nativeFetch(String(url).replace('https://portal.iwasaki.ac.jp',''),options)</script><script src="/iportal-api.js"></script><script src="/mail-api.js"></script><script src="/iportal.js"></script><script src="/iportal-inline.js"></script></head><body><header><a href="/lms/mails/">メール<span class="badge span-mail-count">2</span></a><a id="toportal" href="/portal/index.php">iポータルへ</a></header><main><h1>スタログ · 動作確認</h1><p>架空のメールで簡易パネルを確認しています。</p></main></body></html>`);
  }
  const file = url.pathname.slice(1);
  if (!files.has(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader("Content-Type", file.endsWith(".css") ? "text/css" : "text/javascript");
  res.end(fs.readFileSync(path.join(root, file)));
});
(async () => {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    const unwantedLoads = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => { if (request.url().endsWith("/tracking")) unwantedLoads.push(request.url()); });
    await page.goto(base + "/lms/");
    const mailLink = page.locator('header a[href="/lms/mails/"]');
    const badge = mailLink.locator(".span-mail-count");
    const panel = page.getByRole("dialog");
    assert.deepEqual(state.calls, [], "開くまで通信しない");
    await mailLink.click({ button: "right" });
    await expect(panel.getByRole("status")).toContainText("未読 2件 / 全 3件");
    assert.equal(state.read.size, 0, "一覧・全ページの取得では既読にならない");
    assert.deepEqual(state.calls.map(({ action, p, unread }) => [action, p, unread]), [
      ...["1", "2", "3"].map((p) => ["glexa_ajax_mail_receive_list", p, ""]),
      ...["1", "2"].map((p) => ["glexa_ajax_mail_receive_list", p, "1"])
    ]);
    await panel.getByRole("searchbox").fill("クラウド");
    await expect(panel.locator(".portal-item")).toHaveCount(1);
    await panel.getByRole("searchbox").fill("");
    state.failDetail = true;
    await panel.getByRole("button", { name: /教室変更/ }).click();
    await expect(panel.getByRole("status")).toContainText("通信に失敗");
    await expect(badge).toHaveText("2");
    state.failDetail = false;
    state.ignoreRead = true;
    await panel.getByRole("button", { name: "既読にする", exact: true }).click();
    await expect(panel.getByRole("status")).toContainText("反映を確認できません");
    await expect(panel.locator(".portal-body")).toContainText("授業は601教室です。\n次の行\n持ち物を確認してください。");
    await expect(panel.getByRole("link", { name: "案内.pdf" })).toHaveAttribute("href", "https://portal.iwasaki.ac.jp/lms/file/test123/");
    await expect(panel.getByRole("link", { name: /example.com/ })).toHaveAttribute("href", "https://example.com/guide");
    assert.equal(await page.evaluate(() => window.mailScriptExecuted), undefined);
    assert.equal(await panel.locator('a[href^="javascript:"], img, script').count(), 0);
    await expect(badge).toHaveText("2");
    state.ignoreRead = false;
    await panel.getByRole("button", { name: "既読にする", exact: true }).click();
    await expect(panel.getByRole("status")).toContainText("未読 1件");
    await expect(badge).toHaveText("1");
    await expect(panel.locator(".portal-body")).toContainText("601教室");
    state.failList = true;
    await panel.getByRole("button", { name: "再取得" }).click();
    await expect(panel.getByRole("status")).toContainText("通信に失敗");
    await expect(badge).toHaveText("1");
    state.failList = false;
    await panel.getByRole("button", { name: /次回の持ち物/ }).click();
    await expect(panel.getByRole("status")).toContainText("未読 0件");
    await expect(badge).toBeHidden();
    await panel.getByLabel("未読のみ").uncheck();
    await expect(panel.locator(".portal-item")).toHaveCount(3);
    await panel.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(mailLink).not.toBeFocused();
    const beforeHover = state.calls.length;
    await mailLink.hover();
    assert.equal(await mailLink.evaluate((node) => getComputedStyle(node, "::after").visibility), "visible");
    await expect(mailLink).toHaveAttribute("data-studylog-unread-hint", "右クリックで未読メールを表示");
    await expect(mailLink).not.toHaveAttribute("title");
    await page.waitForTimeout(1100);
    await expect(panel).toHaveCount(0);
    assert.equal(state.calls.length, beforeHover);
    await page.mouse.move(2, 2);
    assert.equal(await mailLink.evaluate((node) => getComputedStyle(node, "::after").visibility), "hidden");
    await mailLink.press("Alt+ArrowDown");
    await expect(panel).toBeVisible();
    await panel.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(mailLink).toBeFocused();
    await mailLink.click();
    await expect(page).toHaveURL(base + "/lms/mails/");
    state.login = true;
    await mailLink.click({ button: "right" });
    await expect(panel.getByRole("status")).toContainText("ログイン");
    await expect(badge).toHaveText("2");
    state.login = false;
    state.malformed = true;
    await panel.getByRole("button", { name: "再取得" }).click();
    await expect(panel.getByRole("status")).toContainText("内容を確認できません");
    state.malformed = false;
    await panel.getByRole("button", { name: "再取得" }).click();
    await expect(panel.getByRole("status")).toContainText("未読 0件");
    await panel.press("Escape");
    await page.setViewportSize({ width: 390, height: 844 });
    await mailLink.click({ button: "right" });
    await expect(panel.getByRole("status")).toContainText("未読 0件");
    await panel.getByLabel("未読のみ").uncheck();
    await panel.getByRole("button", { name: /教室変更/ }).click();
    await expect(panel.locator(".portal-body")).toContainText("601教室");
    const bounds = await panel.boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 844);
    await page.mouse.click(2, 2);
    await expect(panel).toHaveCount(0);
    await expect(mailLink).not.toBeFocused();
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    const scripts = manifest.content_scripts[0].js;
    assert.ok(scripts.indexOf("mail-api.js") < scripts.indexOf("iportal-inline.js"));
    assert.deepEqual(errors, []);
    assert.deepEqual(unwantedLoads, [], "本文を安全なテキストに変換し、画像の追跡通信を発生させない");
    console.log("Mail reader browser smoke passed");
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
