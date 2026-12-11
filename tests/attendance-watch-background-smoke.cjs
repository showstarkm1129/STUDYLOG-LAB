const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const SESSION = "studylogAttendanceWatchSessionV1";
const STATE = "studylogAttendanceWatchStateV1";
const PREFS = "studylogDashboardPreferencesV1";
const SNAPSHOT = "studylogBridgeSnapshotV1";
const ALARM = "studylog-attendance-watch";
const origin = "https://portal.iwasaki.ac.jp";
const rulesSource = fs.readFileSync("rules/attendance-watch-rules.js", "utf8");
const backgroundSource = fs.readFileSync("background.js", "utf8").replace(/^import .*;\r?\n/gm, "");

function harness(saved) {
  const clock = saved?.clock || { now: new Date(2026, 9, 6, 9, 10).valueOf() };
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock.now])); }
    static now() { return clock.now; }
  }
  const local = saved?.local || {
    [PREFS]: { attendanceWatch: { enabled: true, channels: { desktop: false, sound: false } } },
    [SNAPSHOT]: { courses: [{ classId: "10175", name: "データベース" }], timetableSlots: [{ date: "2026-10-06", period: 1, classId: "10175" }] }
  };
  const session = saved?.session || {};
  const alarms = saved?.alarms || new Map();
  const calls = [], badges = [], tabsCreated = [], notifications = [];
  const events = {};
  let payload = { success: true, data: { is_accepted: "1" } };
  let viewing = false, focused = true, fetchHook;
  const event = (name) => ({ addListener(listener) { events[name] = listener; } });
  const storage = (values, area) => ({
    async get(keys) {
      return structuredClone(Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map((key) => [key, values[key]])));
    },
    async set(updates) {
      Object.assign(values, structuredClone(updates));
      events.storage?.(Object.fromEntries(Object.entries(updates).map(([key, newValue]) => [key, { newValue }])), area);
    },
    async remove(key) { delete values[key]; }
  });
  const chrome = {
    storage: { local: storage(local, "local"), session: storage(session, "session"), onChanged: event("storage") },
    alarms: { onAlarm: event("alarm"), async get(name) { return alarms.get(name); }, async create(name, info) { alarms.set(name, info); }, async clear(name) { alarms.delete(name); } },
    runtime: { onMessage: event("message"), getURL: (path) => `chrome-extension://test/${path}` },
    action: { onClicked: event("clicked"), async setBadgeText({ text }) { badges.push(text); }, async setBadgeBackgroundColor() {}, async setTitle() {} },
    permissions: { async contains() { return true; } },
    notifications: { onClicked: event("notificationClicked"), onClosed: event("notificationClosed"), async create(id, options) { notifications.push({ id, options }); }, async clear() {} },
    tabs: { async query() { return viewing ? [{ url: `${origin}/lms/class/10175/`, windowId: 1 }] : []; }, async create(tab) { tabsCreated.push(tab); }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
    windows: { async get() { return { focused }; } }
  };
  const context = vm.createContext({ chrome, URL, URLSearchParams, AbortController, setTimeout, clearTimeout, Date: ClockDate, crypto, fetch: async (url, options) => {
    calls.push({ url, options });
    if (fetchHook) return fetchHook(url, options);
    return { ok: true, redirected: false, async json() { if (payload === "html") throw new SyntaxError(); return structuredClone(payload); } };
  } });
  vm.runInContext(rulesSource, context);
  vm.runInContext(backgroundSource, context);
  const settle = async () => { for (let i = 0; i < 5; i++) await vm.runInContext("attendanceWork", context); };
  const send = (type, extra = {}, sender = { frameId: 0, url: `${origin}/lms/`, tab: { id: 1 } }) => new Promise((resolve) => events.message({ type: `studylog-bridge:${type}`, ...extra }, sender, resolve));
  const tick = async () => { events.alarm({ name: ALARM }); await settle(); };
  return { clock, local, session, alarms, calls, badges, notifications, tabsCreated, chrome, events, settle, send, tick,
    set payload(value) { payload = value; }, set viewing(value) { viewing = value; }, set focused(value) { focused = value; }, set fetchHook(value) { fetchHook = value; } };
}

(async () => {
  let h = harness();
  await h.settle();
  await h.tick();
  assert.equal(h.calls.length, 0, "a previous snapshot must not start a new browser session");
  assert.equal((await h.send("attendance-start", {}, { frameId: 0, url: `${origin}/lms/class/10175/`, tab: { id: 1 } })).ok, false);
  assert.equal((await h.send("attendance-start", {}, { frameId: 1, url: `${origin}/lms/`, tab: { id: 1 } })).ok, false);
  assert.equal((await h.send("attendance-start")).ok, true);
  assert.ok(h.session[SESSION].startedAt);
  assert.equal(h.alarms.get(ALARM).periodInMinutes, 1, "a repeating alarm survives an interrupted check");
  await h.tick();
  assert.equal(h.calls.length, 1, "the worker queries even with zero LMS tabs");
  assert.equal(h.tabsCreated.length, 0, "monitoring never creates a tab");
  assert.equal(h.calls[0].url, `${origin}/lms/`);
  assert.equal(h.calls[0].options.credentials, "include");
  assert.equal(h.calls[0].options.method, "POST");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(h.calls[0].options.body)), { action: "glexa_modal_entry_form", class_id: "10175", is_ajax: "1" });
  assert.equal(h.calls[0].options.headers["X-Requested-With"], "XMLHttpRequest");
  assert.equal(h.local[STATE].probes.at(-1).screenState, "quiet");
  await h.tick();
  assert.equal(h.calls.length, 1, "interval gating avoids repeated calls");

  h.payload = { success: true, data: { is_accepted: "0" } };
  h.clock.now += 61 * 1000;
  h.events.alarm({ name: ALARM });
  await h.tick();
  assert.equal(h.badges.length, 1, "overlapping events notify only once");
  assert.ok(h.local[STATE].blocks["2026-10-06:10175:1"].notifiedAt);
  const saved = { local: h.local, session: h.session, alarms: h.alarms, clock: h.clock };
  h = harness(saved);
  await h.settle();
  await h.tick();
  assert.equal(h.calls.length, 0, "worker restart retains notification deduplication");
  assert.ok(h.alarms.has(ALARM));
  h.alarms.clear();
  h = harness(saved);
  await h.settle();
  assert.ok(h.alarms.has(ALARM), "a lost alarm is recreated for an armed session");

  h = harness({ ...saved, session: {} });
  await h.settle();
  assert.equal(h.alarms.has(ALARM), false, "browser restart clears an old alarm when session storage is empty");
  await h.tick();
  assert.equal(h.calls.length, 0);
  assert.equal((await h.send("attendance-status")).active, false);

  for (const optIn of [false, true]) {
    h = harness();
    h.viewing = true;
    h.payload = { success: true, data: { is_accepted: "0" } };
    h.local[PREFS].attendanceWatch.channels.desktop = true;
    h.local[PREFS].attendanceWatch.notifyWhileViewing = optIn;
    await h.send("attendance-start");
    await h.tick();
    assert.equal(h.notifications.length, optIn ? 1 : 0, "the viewing-page option is preserved in tabless mode");
  }
  h = harness();
  h.viewing = true;
  h.focused = false;
  h.local[PREFS].attendanceWatch.channels.desktop = true;
  h.payload = { success: true, data: {} };
  await h.send("attendance-start");
  await h.tick();
  assert.equal(h.notifications.length, 1, "a background Chrome window does not suppress notifications");

  h = harness();
  await h.send("attendance-start");
  h.payload = "html";
  for (let failure = 0; failure < 3; failure++) {
    await h.tick();
    const calls = h.calls.length;
    await h.tick();
    assert.equal(h.calls.length, calls, "failure backoff prevents repeated login-page requests");
    h.clock.now += 5 * 60 * 1000 + 1;
  }
  await h.tick();
  assert.equal(h.calls.length, 3, "three failures stop this lesson window");
  assert.equal(h.badges.length, 0, "login HTML never announces attendance");
  assert.match((await h.send("attendance-status")).error, /ログイン/);
  await h.send("attendance-start");
  h.payload = { success: true, data: { is_accepted: "1" } };
  await h.tick();
  assert.equal(h.calls.length, 4, "opening the top again permits recovery after login or network failure");
  assert.equal((await h.send("attendance-status")).error, "");

  for (const payload of [{ success: false, data: {} }, { success: "false", data: {} }, { success: true }, { success: true, data: [] }, { success: true, data: { is_accepted: {} } }]) {
    h = harness();
    h.payload = payload;
    await h.send("attendance-start");
    await h.tick();
    assert.equal(h.badges.length, 0, "malformed and failed answers must not notify");
    assert.equal(h.local[STATE].probes.at(-1).outcome, "error");
  }
  for (const change of [{ enabled: false }, { snoozedUntil: new Date(2026, 9, 7).valueOf() }, { mode: "screen" }]) {
    h = harness();
    Object.assign(h.local[PREFS].attendanceWatch, change);
    await h.send("attendance-start");
    await h.tick();
    assert.equal(h.calls.length, 0, "disabled, snoozed and legacy screen settings perform no background requests");
  }
  h = harness();
  await h.send("attendance-start");
  h.clock.now = new Date(2026, 9, 6, 17).valueOf();
  await h.tick();
  assert.equal(h.calls.length, 0, "outside lesson windows there is no network request");

  h = harness();
  h.local[PREFS].attendanceWatch.enabled = false;
  await h.send("attendance-start");
  assert.equal(h.alarms.has(ALARM), false);
  h.local[PREFS].attendanceWatch.enabled = true;
  await h.chrome.storage.local.set({ [PREFS]: h.local[PREFS] });
  await h.settle();
  assert.ok(h.alarms.has(ALARM), "enabling after opening the top page starts the alarm");
  let release;
  h.fetchHook = () => new Promise((resolve) => { release = resolve; });
  h.events.alarm({ name: ALARM });
  for (let i = 0; i < 30 && !release; i++) await Promise.resolve();
  assert.ok(release, "the query started");
  h.local[PREFS].attendanceWatch.enabled = false;
  await h.chrome.storage.local.set({ [PREFS]: h.local[PREFS] });
  release({ ok: true, async json() { return { success: true, data: { is_accepted: "0" } }; } });
  await h.settle();
  assert.equal(h.badges.length, 0, "disabling while a request runs prevents its notification");
  assert.equal(h.alarms.has(ALARM), false);

  h = harness();
  const probe = await h.send("attendance-background-probe", { classId: "10175" });
  assert.equal(probe.result.entryCheck.state, "quiet", "manual checks use the background request without a tab");
  const drill = await h.send("attendance-background-rehearse", { classId: "10175" });
  assert.equal(drill.result.notify, true);
  assert.deepEqual(h.local[STATE].blocks, {}, "rehearsal leaves real detection and notification flags untouched");
  assert.equal(h.local[STATE].probes.at(-1).outcome, "rehearsal");
  const calls = h.calls.length;
  assert.equal((await h.send("attendance-background-probe", { classId: "../other" })).ok, false);
  assert.equal(h.calls.length, calls, "invalid class IDs cannot alter the target URL");

  h = harness();
  h.payload = { success: true, data: { is_accepted: "0" } };
  h.local[PREFS].attendanceWatch.channels.desktop = true;
  await h.send("attendance-start");
  await h.tick();
  const notificationId = h.notifications[0].id;
  const resumed = harness({ local: h.local, session: h.session, alarms: h.alarms, clock: h.clock });
  await resumed.settle();
  resumed.events.notificationClicked(notificationId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(resumed.tabsCreated[0].url, `${origin}/lms/class/10175/`, "notification links still work after a worker restart");
  console.log("tabless attendance background smoke test: ok");
})().catch((error) => { console.error(error); process.exitCode = 1; });
