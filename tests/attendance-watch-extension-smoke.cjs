const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const https = require("node:https");
const { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");

// STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダ（dist/studylog-lab）で同じ確認を行う。
const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-attendance-test-"));
const origin = "https://portal.iwasaki.ac.jp";
const stateKey = "studylogAttendanceWatchStateV1";
let context;
let server;
let open = false;
let loginExpired = false;
const requests = [];
let workerRequests = 0;

async function startServer() {
  const gitOpenSSL = path.join(process.env.ProgramFiles || "C:/Program Files", "Git/usr/bin/openssl.exe");
  const openssl = process.platform === "win32" && fs.existsSync(gitOpenSSL) ? gitOpenSSL : "openssl";
  execFileSync(openssl, ["req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1", "-subj", "/CN=portal.iwasaki.ac.jp", "-keyout", path.join(profile, "test.key"), "-out", path.join(profile, "test.pem")], { windowsHide: true, stdio: "ignore" });
  server = https.createServer({ key: fs.readFileSync(path.join(profile, "test.key")), cert: fs.readFileSync(path.join(profile, "test.pem")) }, (request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      if (body.includes("action=glexa_modal_entry_form")) {
        requests.push({ headers: request.headers, body });
        const loggedIn = /test_login=mock-session/.test(request.headers.cookie || "");
        response.setHeader("Content-Type", loginExpired || !loggedIn ? "text/html" : "application/json");
        response.end(loginExpired || !loggedIn ? '<html><input type="password"></html>' : JSON.stringify({ success: true, data: { is_accepted: open ? "0" : "1" } }));
        return;
      }
      const today = new Date().toLocaleDateString("sv-SE");
      response.setHeader("Content-Type", "text/html; charset=utf-8");
      response.end(request.url === "/lms/" && request.method === "GET"
        ? `<!doctype html><html><head><meta charset="utf-8"></head><body><select id="select-year"><option value="${new Date().getFullYear()}">${new Date().getFullYear()}</option></select><table id="div-top-timetable1" data-start-date="${today}"><thead><tr><th>時限</th><th data-date="${today}">今日</th></tr></thead><tbody><tr><th>1限</th><td class="top-timetable-table-td" data-date="${today}"><a href="/lms/class/10175/">データベース</a></td></tr></tbody></table></body></html>`
        : "<html><body><table></table></body></html>");
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`, `--host-resolver-rules=MAP portal.iwasaki.ac.jp 127.0.0.1:${server.address().port}`, "--ignore-certificate-errors", "--no-proxy-server"]
  });
  // 実際に送信するが、宛先はlocalhostの模擬サーバーだけ。Cookieは受信側で検証する。
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.protocol === "chrome-extension:") return route.continue();
    if (url.origin !== origin) return route.abort();
    if (request.postData()?.includes("action=glexa_modal_entry_form")) {
      if (request.serviceWorker()) workerRequests++;
    }
    return route.continue();
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  return { worker, extensionId: new URL(worker.url()).hostname };
}

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`timed out: ${label}`);
}

async function trigger(worker) {
  await worker.evaluate(async () => {
    // テストだけ全日を監視窓にする。alarmは実際のChrome APIで動かす。
    const period = globalThis.StudylogAttendanceWatchRules.periodTimes[1];
    period.start = "00:00";
    period.end = "23:59";
    await chrome.alarms.create("studylog-attendance-watch", { when: Date.now() + 200, periodInMinutes: 1 });
  });
}

(async () => {
  await startServer();
  let { worker, extensionId } = await launch();
  await context.addCookies([{ name: "test_login", value: "mock-session", domain: "portal.iwasaki.ac.jp", path: "/", secure: true, httpOnly: true, sameSite: "Strict", expires: Date.now() / 1000 + 3600 }]);
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      studylogDashboardPreferencesV1: { attendanceWatch: { enabled: true, channels: { desktop: false, sound: false } } },
      studylogBridgeSnapshotV1: { schemaVersion: 1, academicYear: new Date().getFullYear(), collectedAt: new Date().toISOString(), courses: [{ classId: "10175", name: "データベース", academicYear: new Date().getFullYear() }], reports: [], directories: [], timetableSlots: [] }
    });
  });
  const dashboard = await context.newPage();
  dashboard.on("pageerror", (error) => console.log("[extension UI error]", error.message));
  await dashboard.goto(`chrome-extension://${extensionId}/dashboard.html`);
  const top = await context.newPage();
  await top.goto(`${origin}/lms/`);
  await waitFor(() => worker.evaluate(async () => Boolean((await chrome.storage.session.get("studylogAttendanceWatchSessionV1")).studylogAttendanceWatchSessionV1)), "opening the top arms the actual extension");
  await waitFor(() => worker.evaluate(async () => !(await chrome.storage.local.get("studylogBridgeAutoCollectionLeaseV1")).studylogBridgeAutoCollectionLeaseV1), "automatic collection releases its lease");
  await top.close();
  assert.equal(context.pages().filter((page) => page.url().startsWith(origin)).length, 0);
  await trigger(worker);
  await waitFor(() => worker.evaluate(async (key) => (await chrome.storage.local.get(key))[key]?.probes?.length > 0, stateKey), "alarm performs a check with no LMS tab");
  assert.equal(requests.length, 1);
  assert.equal(workerRequests, 1);
  assert.match(requests[0].headers.cookie || "", /test_login=mock-session/, "host permission plus credentials sends the login cookie without a tab");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[0].body)), { action: "glexa_modal_entry_form", class_id: "10175", is_ajax: "1" });
  await dashboard.click("#open-settings-menu");
  await dashboard.click("#open-attendance-watch-dialog");
  try { await dashboard.waitForSelector("#attendance-watch-dialog[open]", { timeout: 10000 }); }
  catch (error) {
    console.log("[extension UI state]", await dashboard.locator("body").innerText());
    throw error;
  }
  await dashboard.click("#attendance-probe-run");
  await dashboard.waitForFunction(() => document.querySelector("#attendance-probe-output").textContent.includes("タブなし方式で受付状態を確認できました"));

  open = true;
  await worker.evaluate(async (key) => {
    const state = (await chrome.storage.local.get(key))[key];
    for (const block of Object.values(state.blocks)) block.lastCheckedAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await chrome.storage.local.set({ [key]: state });
  }, stateKey);
  await trigger(worker);
  await waitFor(() => worker.evaluate(async (key) => Object.values((await chrome.storage.local.get(key))[key]?.blocks || {}).some((block) => block.notifiedAt), stateKey), "the tabless alarm detects reception");
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), "出席");
  assert.equal(context.pages().filter((page) => page.url().startsWith(origin)).length, 0, "detection did not create a monitoring tab");

  loginExpired = true;
  await dashboard.click("#attendance-probe-run");
  await dashboard.waitForFunction(() => document.querySelector("#attendance-probe-output").textContent.includes("ログインを確認してください"));
  await context.close();
  ({ worker, extensionId } = await launch());
  const afterRestart = await context.newPage();
  await afterRestart.goto(`chrome-extension://${extensionId}/dashboard.html`);
  assert.equal(await worker.evaluate(async () => Boolean((await chrome.storage.session.get("studylogAttendanceWatchSessionV1")).studylogAttendanceWatchSessionV1)), false, "Chrome restart clears the armed session");
  await waitFor(() => worker.evaluate(async () => !(await chrome.alarms.get("studylog-attendance-watch"))), "old alarms are cleared after Chrome restart");
  await afterRestart.click("#open-settings-menu");
  await afterRestart.click("#open-attendance-watch-dialog");
  assert.match(await afterRestart.locator(".attendance-watch-status").innerText(), /トップページを開いて/);
  console.log("tabless attendance actual extension smoke test: ok (mock LMS, cookies, alarms, UI, Chrome restart)");
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await context?.close();
  if (server) await new Promise((resolve) => server.close(resolve));
  // この試験が作った、明示的な一時プロファイルだけを消す。
  if (profile.startsWith(path.join(os.tmpdir(), "studylog-attendance-test-"))) fs.rmSync(profile, { recursive: true, force: true });
});
