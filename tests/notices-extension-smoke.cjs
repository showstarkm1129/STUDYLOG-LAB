// お知らせ（notices.json → background の取得 → スタログ・ダッシュボードのポップアップと一覧）を、
// 本物の Chromium に拡張機能を読み込んで確かめる。GitHub への通信は差し替える。
//   - 初めての取得ではポップアップを出さない（その時点のお知らせは既読にする）
//   - 6時間以内は取りに行かない
//   - 新しいお知らせは1回だけ出し、重要なものは閉じるまで出し続ける
//   - 受験中の画面では出さない
//   - 新しいバージョンの案内と、ダッシュボードの一覧・未読数
// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダで同じ確認を行う。
// STUDYLOG_SCREENSHOT_DIR を指定すると、見た目の確認用に画面を保存する。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-notices-"));
const shots = process.env.STUDYLOG_SCREENSHOT_DIR || "";
const SOURCE = "https://raw.githubusercontent.com/showstarkm1129/STUDYLOG-LAB/main/notices.json";
const version = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8")).version;

const portalPage = (title) => `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:14px sans-serif;margin:0;padding:20px;background:#f5f5f5}</style></head>
<body><h1>${title}</h1><p>スタログの画面（テスト用）</p></body></html>`;

(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  let json = { latestVersion: version, downloadUrl: "https://github.com/showstarkm1129/STUDYLOG-LAB/releases/latest", notices: [{ id: "2026-11-01", title: "前からあるお知らせ", body: "入れる前のもの" }] };
  let fetches = 0;
  try {
    await context.route(SOURCE, (route) => {
      fetches += 1;
      return route.fulfill({ contentType: "text/plain; charset=utf-8", headers: { "access-control-allow-origin": "*" }, body: typeof json === "string" ? json : JSON.stringify(json) });
    });
    await context.route("https://portal.iwasaki.ac.jp/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/lms/")) return route.fulfill({ contentType: "text/html", body: portalPage(url.pathname.includes("quiz") ? "クイズ受験中" : "マイページ") });
      return route.fulfill({ status: 404, body: "" });
    });

    let [worker] = context.serviceWorkers();
    worker ||= await context.waitForEvent("serviceworker");
    const extensionId = new URL(worker.url()).host;
    const storage = (keys) => worker.evaluate((k) => chrome.storage.local.get(k), keys);
    // 6時間待つ代わりに、前回の取得時刻を消して次の訪問で取りに行かせる。
    const expire = () => worker.evaluate(async () => {
      const key = "studylogNoticesCacheV1";
      const cache = (await chrome.storage.local.get(key))[key] || {};
      await chrome.storage.local.set({ [key]: { ...cache, lastAttemptAt: 0 } });
    });
    const waitFetches = async (count) => {
      for (let i = 0; i < 50 && fetches < count; i += 1) await new Promise((r) => setTimeout(r, 100));
      assert.equal(fetches, count, "取得の回数");
    };

    const tab = await context.newPage();
    const errors = [];
    tab.on("pageerror", (error) => errors.push(error.message));
    const toast = tab.locator("#studylog-notice-root .sl-notice-toast");
    const visit = async (pathName = "/lms/") => {
      await tab.goto(`https://portal.iwasaki.ac.jp${pathName}`);
      await tab.waitForTimeout(600);
    };

    // 1. 初めての取得: 既存のお知らせは既読にし、ポップアップは出さない。
    await visit();
    await waitFetches(1);
    await tab.waitForTimeout(300);
    assert.equal(await toast.count(), 0, "初回の取得ではポップアップを出さない");
    const first = await storage(["studylogNoticesStateV1"]);
    assert.deepEqual(first.studylogNoticesStateV1.read, ["2026-11-01"], "既存のお知らせは既読");

    // 2. 6時間以内は取りに行かない。
    await visit("/lms/class/1/");
    await tab.waitForTimeout(300);
    assert.equal(fetches, 1, "間隔内は取りに行かない");

    // 3. 新しいお知らせ → 次の訪問でポップアップ。1回だけ。
    json = { ...json, notices: [{ id: "2026-12-02", title: "お知らせ機能を追加しました", body: "新しいバージョンや大事な変更があると、右下でお知らせします。\n見逃したものはダッシュボードから読めます。" }, ...json.notices] };
    await expire();
    await visit();
    await waitFetches(2);
    await toast.waitFor();
    assert.equal(await toast.locator(".sl-notice-title").textContent(), "お知らせ機能を追加しました");
    assert.equal(await toast.locator(".sl-notice-label").textContent(), "お知らせ");
    assert.equal(await toast.locator(".sl-notice-date").textContent(), "2026年12月2日");
    assert.equal(await toast.locator(".sl-notice-timer").count(), 1, "重要でないものは時間で消える");
    if (shots) {
      await tab.waitForTimeout(400);
      await tab.screenshot({ path: path.join(shots, "notice-portal-single.png") });
    }
    await visit("/lms/class/2/");
    assert.equal(await toast.count(), 0, "通知済みのお知らせは次のページで出さない");

    // 4. 自動で消える（カーソルを乗せている間は止まる）。
    json = { ...json, notices: [{ id: "2026-12-03", title: "時間で消えるお知らせ", body: "" }, ...json.notices] };
    await expire();
    await visit();
    await toast.waitFor();
    await toast.hover();
    await tab.waitForTimeout(8600);
    assert.equal(await toast.count(), 1, "カーソルを乗せている間は消えない");
    await tab.mouse.move(5, 5);
    await toast.waitFor({ state: "detached", timeout: 10_000 });

    // 5. 重要なお知らせは閉じるまで出し続ける。受験中の画面では出さない。
    json = { ...json, notices: [{ id: "2026-12-04", title: "ログインの仕様が変わります", body: "12月10日から、サインインの画面が変わります。", important: true }, ...json.notices] };
    await expire();
    await visit("/lms/plugin/quiz/view/1");
    await waitFetches(4);
    await tab.waitForTimeout(300);
    assert.equal(await toast.count(), 0, "受験中の画面では出さない");
    await visit();
    await toast.waitFor();
    assert.equal(await toast.locator(".sl-notice-label").textContent(), "重要なお知らせ");
    assert.equal(await toast.locator(".sl-notice-timer").count(), 0, "重要なものは自動で消えない");
    await visit("/lms/class/3/");
    await toast.waitFor();
    assert.equal(await toast.locator(".sl-notice-title").textContent(), "ログインの仕様が変わります", "閉じるまで出し続ける");
    await toast.locator(".sl-notice-close").click();
    assert.equal(await toast.count(), 0);
    await visit("/lms/class/4/");
    assert.equal(await toast.count(), 0, "閉じたら出さない");

    // 6. 複数のお知らせと新しいバージョン → 1つにまとめる。
    json = { ...json, latestVersion: "99.0.0", notices: [{ id: "2026-12-05-2", title: "冬休みの課題の締切に注意", body: "" }, { id: "2026-12-05", title: "出席の見張りを改善しました", body: "" }, ...json.notices] };
    await expire();
    await visit();
    await toast.waitFor();
    assert.equal(await toast.locator(".sl-notice-title").textContent(), "新しいお知らせが3件あります");
    assert.deepEqual(await toast.locator(".sl-notice-list li").allTextContents(), ["新しいバージョン 99.0.0 があります", "冬休みの課題の締切に注意", "出席の見張りを改善しました"]);
    if (shots) await tab.screenshot({ path: path.join(shots, "notice-portal-multiple.png") });

    // 7. 「一覧で読む」→ ダッシュボードの一覧が開き、開いたものは既読になる。
    const [dashboard] = await Promise.all([context.waitForEvent("page"), toast.locator(".sl-notice-button", { hasText: "一覧で読む" }).click()]);
    await dashboard.waitForLoadState();
    const dialog = dashboard.locator("#notices-dialog");
    await dialog.waitFor({ state: "visible" });
    assert.equal(new URL(dashboard.url()).searchParams.has("notices"), false, "URL から開く指定を消す");
    const items = dialog.locator(".notice-item");
    assert.deepEqual((await items.locator("h3").allTextContents()), ["新しいバージョン 99.0.0 があります", "冬休みの課題の締切に注意", "出席の見張りを改善しました", "ログインの仕様が変わります", "時間で消えるお知らせ", "お知らせ機能を追加しました", "前からあるお知らせ"]);
    // 自動で消えたもの（通知済みだが読んでいない）も未読のまま。閉じた重要なお知らせは既読。
    assert.deepEqual(await dialog.locator(".notice-item.is-unread h3").allTextContents(), ["新しいバージョン 99.0.0 があります", "冬休みの課題の締切に注意", "出席の見張りを改善しました", "時間で消えるお知らせ", "お知らせ機能を追加しました"], "開いた時点の未読に印を付ける");
    assert.equal(await dialog.locator(".notice-link").first().getAttribute("href"), json.downloadUrl);
    assert.match(await dashboard.locator("#notices-status").textContent(), /^最終確認: /);
    if (shots) await dashboard.screenshot({ path: path.join(shots, "notice-dashboard-list.png") });
    await dashboard.waitForTimeout(300);
    assert.equal(await dashboard.locator("#notices-badge").isHidden(), true, "開いたら未読は0件");
    assert.equal(await dashboard.locator("#studylog-notice-root .sl-notice-toast").count(), 0, "既読になったらダッシュボードのポップアップも出さない");
    await dashboard.locator("[data-close-dialog=notices-dialog]").click();

    // 8. ダッシュボードでのポップアップと未読数。スタログのタブが先に通知済みにしないよう閉じておく。
    await tab.goto("about:blank");
    json = { ...json, notices: [{ id: "2026-12-06", title: "ダッシュボードで出るお知らせ", body: "本文" }, ...json.notices] };
    await expire();
    await dashboard.reload();
    const dashToast = dashboard.locator("#studylog-notice-root .sl-notice-toast");
    await dashToast.waitFor();
    await dashboard.locator("#notices-badge").waitFor();
    assert.equal(await dashboard.locator("#notices-badge").textContent(), "1");
    if (shots) {
      await dashboard.waitForTimeout(400);
      await dashboard.screenshot({ path: path.join(shots, "notice-dashboard-toast.png") });
    }
    await dashToast.locator(".sl-notice-button", { hasText: "お知らせ一覧" }).click();
    await dialog.waitFor({ state: "visible" });
    assert.equal(await dialog.locator(".notice-item.is-unread h3").textContent(), "ダッシュボードで出るお知らせ");
    await dialog.locator("[data-close-dialog=notices-dialog]").click();

    // 9. 書き間違えた JSON は無視し、前回の内容を残す。
    json = '{ "notices": [ { "id": "x", "title": "壊れた", }, ] }';
    await expire();
    await visit();
    await tab.waitForTimeout(500);
    const cache = (await storage(["studylogNoticesCacheV1"])).studylogNoticesCacheV1;
    assert.ok(cache.error, "失敗を記録する");
    assert.equal(cache.data.notices[0].id, "2026-12-06", "前回の内容を残す");
    assert.equal(await toast.count(), 0);

    assert.deepEqual(errors, []);
    console.log("notices extension smoke: ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
