import "./rules/attendance-watch-rules.js";
import "./rules/download-rules.js";
import "./save-folder.js";
import "./rules/notice-rules.js";
import "./rules/backup-rules.js";
import "./rules/task-rules.js";
import "./rules/digest-rules.js";
import "./rules/agent-export-rules.js";

function isQuizUrl(value) {
  try {
    const url = new URL(value);
    return /\/quiz(?:\/|\.php(?:\/|$)|$)/i.test(url.pathname) || /quiz/i.test(url.search);
  }
  catch { return false; }
}

async function openDashboard(view, { notices = false } = {}) {
  const url = new URL(chrome.runtime.getURL("dashboard.html"));
  if (["home", "tasks", "attendance", "courses"].includes(view)) url.searchParams.set("view", view);
  if (notices) url.searchParams.set("notices", "1");
  await chrome.tabs.create({ url: url.href });
}

const AUTO_COLLECTION_LEASE_KEY = "studylogBridgeAutoCollectionLeaseV1";
let activeAutoCollectionLease;

async function acquireAutoCollectionLease(requestedMs) {
  const now = Date.now();
  const leaseMs = Math.min(Math.max(Number(requestedMs) || 5 * 60 * 1000, 60 * 1000), 10 * 60 * 1000);
  if (activeAutoCollectionLease?.expiresAt > now) return { granted: false };
  const candidate = { leaseId: `${now}-${crypto.randomUUID()}`, expiresAt: now + leaseMs };
  activeAutoCollectionLease = candidate;
  const stored = (await chrome.storage.local.get(AUTO_COLLECTION_LEASE_KEY))[AUTO_COLLECTION_LEASE_KEY];
  if (stored?.expiresAt > now && stored.leaseId !== candidate.leaseId) {
    activeAutoCollectionLease = undefined;
    return { granted: false };
  }
  await chrome.storage.local.set({ [AUTO_COLLECTION_LEASE_KEY]: candidate });
  return { granted: true, leaseId: candidate.leaseId };
}

async function releaseAutoCollectionLease(leaseId) {
  if (!leaseId || activeAutoCollectionLease?.leaseId !== leaseId) return { released: false };
  activeAutoCollectionLease = undefined;
  await chrome.storage.local.set({ [AUTO_COLLECTION_LEASE_KEY]: null });
  return { released: true };
}

const ATTENDANCE_NOTIFICATION_PREFIX = "studylog-attendance-";
const OFFSCREEN_DOCUMENT = "offscreen.html";
const attendanceNotificationUrls = new Map();

const PORTAL_ORIGIN = "https://portal.iwasaki.ac.jp";
const ATTENDANCE_ALARM = "studylog-attendance-watch";
const ATTENDANCE_SESSION_KEY = "studylogAttendanceWatchSessionV1";
const ATTENDANCE_STATE_KEY = "studylogAttendanceWatchStateV1";
const SNAPSHOT_KEY = "studylogBridgeSnapshotV1";
const PREFS_KEY = "studylogDashboardPreferencesV1";
const watchRules = globalThis.StudylogAttendanceWatchRules;
let attendanceWork = Promise.resolve();
function queueAttendanceWork(run) {
  const next = attendanceWork.then(run);
  attendanceWork = next.catch(() => {});
  return next;
}

async function attendanceSession() {
  return (await chrome.storage.session.get(ATTENDANCE_SESSION_KEY))[ATTENDANCE_SESSION_KEY] || null;
}

async function ensureAttendanceWatchAlarm(delayMs) {
  const session = await attendanceSession();
  const stored = await chrome.storage.local.get(PREFS_KEY);
  const settings = watchRules.settings(stored[PREFS_KEY]);
  if (!session || !settings.enabled || settings.mode === "screen") {
    await chrome.alarms.clear(ATTENDANCE_ALARM);
    return;
  }
  if (delayMs !== undefined || !(await chrome.alarms.get(ATTENDANCE_ALARM))) {
    // 繰り返しも残し、通信途中にWorkerが終了しても次回の確認を失わない。
    await chrome.alarms.create(ATTENDANCE_ALARM, {
      when: Date.now() + Math.max(30 * 1000, delayMs || 60 * 1000),
      periodInMinutes: 1
    });
  }
}

async function startAttendanceWatch(sender) {
  const url = new URL(sender.url || sender.tab?.url || "about:blank");
  if (!sender.tab || sender.frameId !== 0 || url.origin !== PORTAL_ORIGIN || !/^\/lms\/?$/.test(url.pathname)) {
    return { ok: false };
  }
  const previous = await attendanceSession();
  if (previous?.error) {
    const stored = await chrome.storage.local.get(ATTENDANCE_STATE_KEY);
    const state = stored[ATTENDANCE_STATE_KEY];
    if (state?.blocks) {
      for (const block of Object.values(state.blocks)) {
        block.failures = 0;
        block.backoffUntil = 0;
      }
      await chrome.storage.local.set({ [ATTENDANCE_STATE_KEY]: state });
    }
  }
  await chrome.storage.session.set({ [ATTENDANCE_SESSION_KEY]: { startedAt: previous?.startedAt || new Date().toISOString() } });
  await ensureAttendanceWatchAlarm(30 * 1000);
  return { ok: true };
}

async function requestBackgroundAttendance(classId) {
  if (!/^\d+$/.test(String(classId || ""))) throw new Error("科目を特定できませんでした。");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 16 * 1000);
  try {
    const response = await fetch(`${PORTAL_ORIGIN}/lms/`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest"
      },
      body: new URLSearchParams({ action: "glexa_modal_entry_form", class_id: String(classId), is_ajax: "1" }).toString(),
      signal: controller.signal
    });
    if (!response.ok || response.redirected) throw new Error("受付状態を取得できません。スタログのトップページでログインを確認してください。");
    let result;
    try { result = await response.json(); }
    catch { throw new Error("想定と違う応答です。スタログのトップページでログインを確認してください。"); }
    // ログインHTML、失敗応答、配列などを空の受付状態として扱わない。
    if (![true, 1, "1"].includes(result?.success) || !result.data || typeof result.data !== "object" || Array.isArray(result.data)
      || (result.data.is_accepted !== null && typeof result.data.is_accepted === "object")) {
      throw new Error("受付状態を確認できません。スタログのトップページでログインを確認してください。");
    }
    const isAccepted = String(result.data.is_accepted ?? "");
    return { isAccepted, screenState: watchRules.classifyEntry({ isAccepted, hasData: true }) };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("受付状態の問い合わせが時間切れになりました。");
    if (error instanceof TypeError) throw new Error("スタログに接続できません。通信環境を確認してください。");
    throw error;
  } finally { clearTimeout(timeout); }
}

async function viewingAttendanceCourse(classId) {
  try {
    const tabs = await chrome.tabs.query({ active: true, url: `${PORTAL_ORIGIN}/lms/class/*` });
    for (const tab of tabs) {
      const match = new URL(tab.url).pathname.match(/^\/lms\/class\/(?:grade\/)?(\d+)(?:\/|$)/);
      if (match?.[1] === String(classId) && (await chrome.windows.get(tab.windowId)).focused) return true;
    }
  } catch { /* 確認中にタブが閉じられても、通知そのものは止めない。 */ }
  return false;
}

function attendanceCourseName(snapshot, classId) {
  return snapshot?.courses?.find((course) => String(course.classId) === String(classId))?.name
    || snapshot?.timetableSlots?.find((slot) => String(slot.classId) === String(classId))?.courseName
    || `科目 ${classId}`;
}

async function recordBackgroundAttendanceProbe(state, entry) {
  // 診断の記録も残しながら、本番の通知済み状態を保存する。
  const stored = await chrome.storage.local.get(ATTENDANCE_STATE_KEY);
  const latest = stored[ATTENDANCE_STATE_KEY] || {};
  await chrome.storage.local.set({
    [ATTENDANCE_STATE_KEY]: {
      ...latest,
      blocks: state.blocks,
      probes: [...(latest.probes || []), { at: new Date().toISOString(), ...entry }].slice(-60)
    }
  });
}

async function runBackgroundAttendanceWatch() {
  let lease;
  try {
    const session = await attendanceSession();
    const stored = await chrome.storage.local.get([SNAPSHOT_KEY, PREFS_KEY, ATTENDANCE_STATE_KEY]);
    const settings = watchRules.settings(stored[PREFS_KEY]);
    if (!session || !settings.enabled || settings.mode === "screen") {
      await ensureAttendanceWatchAlarm();
      return;
    }
    const snapshot = stored[SNAPSHOT_KEY] || {};
    const state = { blocks: watchRules.prune(stored[ATTENDANCE_STATE_KEY]?.blocks, watchRules.isoDay(new Date())) };
    const plan = watchRules.plan({ slots: snapshot.timetableSlots, periodTimes: watchRules.periodTimes, state: state.blocks, snoozedUntil: settings.snoozedUntil });
    if (!plan.watching) return;
    lease = await acquireAutoCollectionLease(60 * 1000);
    if (!lease.granted) return;
    const block = plan.block;
    let result;
    try {
      result = await requestBackgroundAttendance(block.classId);
      state.blocks[block.key] = watchRules.afterCheck(state.blocks[block.key], { ok: true });
    } catch (error) {
      state.blocks[block.key] = watchRules.afterCheck(state.blocks[block.key], { ok: false });
      const detail = String(error.message).slice(0, 160);
      await recordBackgroundAttendanceProbe(state, { classId: block.classId, blockKey: block.key, mode: "entry", outcome: "error", detail });
      await chrome.storage.session.set({ [ATTENDANCE_SESSION_KEY]: { ...session, error: detail } });
      return;
    }
    // 問い合わせ中の設定変更・今日の停止も通知前に反映する。
    const latestPrefs = await chrome.storage.local.get(PREFS_KEY);
    const current = watchRules.settings(latestPrefs[PREFS_KEY]);
    const stillEnabled = current.enabled && current.mode === "entry" && current.snoozedUntil <= Date.now();
    const open = result.screenState === "open" && stillEnabled;
    if (open) {
      const decision = watchRules.notification({
        blockState: state.blocks[block.key],
        viewingClass: await viewingAttendanceCourse(block.classId),
        notifyWhileViewing: current.notifyWhileViewing,
        channels: current.channels,
        snoozedUntil: current.snoozedUntil
      });
      state.blocks[block.key].detectedAt = new Date().toISOString();
      if (decision.notify) state.blocks[block.key].notifiedAt = state.blocks[block.key].detectedAt;
      // 送信より先に保存し、Worker再起動やタブ再表示による二重通知を防ぐ。
      await recordBackgroundAttendanceProbe(state, { classId: block.classId, blockKey: block.key, mode: "entry", screenState: result.screenState, outcome: "open" });
      if (decision.notify) await announceAttendance({
        channels: decision.channels,
        courseName: attendanceCourseName(snapshot, block.classId),
        periodLabel: `${block.periods.join("・")}限`,
        url: `${PORTAL_ORIGIN}/lms/class/${block.classId}/`,
        slackWebhookUrl: current.slackWebhookUrl,
        discordWebhookUrl: current.discordWebhookUrl
      });
    } else {
      await recordBackgroundAttendanceProbe(state, { classId: block.classId, blockKey: block.key, mode: "entry", screenState: result.screenState, outcome: "quiet" });
    }
    await chrome.storage.session.set({ [ATTENDANCE_SESSION_KEY]: { startedAt: session.startedAt } });
    await ensureAttendanceWatchAlarm(Math.max(plan.intervalMs, plan.nextDelayMs));
  } finally {
    if (lease?.granted) await releaseAutoCollectionLease(lease.leaseId);
  }
}

async function backgroundAttendanceProbe(classId) {
  const result = await requestBackgroundAttendance(classId);
  return { classId, background: true, entryCheck: { ok: true, state: result.screenState, isAccepted: result.isAccepted } };
}

async function rehearseBackgroundAttendance(classId) {
  const probe = await requestBackgroundAttendance(classId);
  const stored = await chrome.storage.local.get([SNAPSHOT_KEY, PREFS_KEY, ATTENDANCE_STATE_KEY]);
  const snapshot = stored[SNAPSHOT_KEY] || {};
  const settings = watchRules.settings(stored[PREFS_KEY]);
  const scheduled = watchRules.blocks(snapshot.timetableSlots, watchRules.periodTimes, watchRules.isoDay(new Date())).find((block) => block.classId === String(classId));
  const courseName = attendanceCourseName(snapshot, classId);
  const decision = watchRules.notification({
    viewingClass: await viewingAttendanceCourse(classId),
    notifyWhileViewing: settings.notifyWhileViewing,
    channels: settings.channels,
    snoozedUntil: settings.snoozedUntil
  });
  if (decision.notify) await announceAttendance({
    courseName: `【予行演習】${courseName}`,
    periodLabel: scheduled ? `${scheduled.periods.join("・")}限` : "予行演習",
    url: `${PORTAL_ORIGIN}/lms/class/${classId}/`,
    channels: decision.channels,
    slackWebhookUrl: settings.slackWebhookUrl,
    discordWebhookUrl: settings.discordWebhookUrl
  });
  await recordBackgroundAttendanceProbe({ blocks: stored[ATTENDANCE_STATE_KEY]?.blocks || {} }, { classId, mode: "entry", screenState: probe.screenState, outcome: "rehearsal" });
  return { ...probe, ...decision, courseName, scheduledToday: Boolean(scheduled) };
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ATTENDANCE_ALARM) queueAttendanceWork(runBackgroundAttendanceWatch).catch(() => {});
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[PREFS_KEY]) queueAttendanceWork(() => ensureAttendanceWatchAlarm(30 * 1000)).catch(() => {});
  if (globalThis.StudylogAgentExportRules?.affectsExport(Object.keys(changes))) scheduleAgentExport();
});
// ── Agent向けの書き出し ─────────
// 学習データ・手動完了・既読などが変わったら、少し待ってから Native Messaging ホスト（studylog-lab）へ送り、
// CLI（studylog-lab setup）で指定されたパスへ 1つの JSON を書き直す。
// ホストが未登録なら何も出さずにやめる。同期中の細かい書き込みは1回にまとめる。
const AGENT_NATIVE_HOST = "com.studyloglab.cli";
const AGENT_EXPORT_DELAY_MS = 3000;
let agentExportTimer = null;
let agentExportRunning = Promise.resolve();
async function exportForAgents() {
  const Export = globalThis.StudylogAgentExportRules;
  const all = await chrome.storage.local.get(null);
  const payload = Export.buildExport(all, { extensionVersion: chrome.runtime.getManifest().version });
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(AGENT_NATIVE_HOST, { type: "export", data: payload }, (response) => {
        const error = chrome.runtime.lastError;
        resolve(error ? { ok: false, reason: "native-host-unavailable", error: error.message } : (response || { ok: true }));
      });
    } catch (error) {
      resolve({ ok: false, reason: "native-host-error", error: String(error?.message || error) });
    }
  });
}
function scheduleAgentExport(delay = AGENT_EXPORT_DELAY_MS) {
  clearTimeout(agentExportTimer);
  agentExportTimer = setTimeout(() => {
    agentExportTimer = null;
    agentExportRunning = agentExportRunning.then(exportForAgents).catch(() => {});
  }, delay);
}
// sessionはブラウザ終了時に消える。前の起動のalarmが残っていても監視を再開しない。
queueAttendanceWork(ensureAttendanceWatchAlarm).catch(() => {});

async function hasPermission(query) {
  try {
    return await chrome.permissions.contains(query);
  } catch {
    return false;
  }
}

async function showAttendanceBadge() {
  try {
    await chrome.action.setBadgeText({ text: "出席" });
    await chrome.action.setBadgeBackgroundColor({ color: "#d92d20" });
    await chrome.action.setTitle({ title: "出席確認の受付を検知しました" });
  } catch {
    // バッジを出せない環境でも、ほかの通知手段は続ける。
  }
}

async function clearAttendanceBadge() {
  try {
    await chrome.action.setBadgeText({ text: "" });
    await chrome.action.setTitle({ title: "STUDYLOG-LAB Dashboard を開く" });
  } catch {
    // 表示を戻せなくても処理は続ける。
  }
}

async function showAttendanceNotification({ courseName, periodLabel, url, silent, test }) {
  if (!chrome.notifications || !(await hasPermission({ permissions: ["notifications"] }))) return false;
  const notificationId = `${ATTENDANCE_NOTIFICATION_PREFIX}${crypto.randomUUID()}`;
  attendanceNotificationUrls.set(notificationId, url);
  try {
    await chrome.storage.session.set({ [notificationId]: url });
    await chrome.notifications.create(notificationId, {
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/studylog-lab-128.png"),
      title: test ? "通知のテストです" : "出席確認の受付を検知しました",
      message: test ? "この知らせ方で受付開始をお伝えします。" : `${courseName}（${periodLabel}）\nスタログを開いて出席確認を行ってください。`,
      priority: 2,
      requireInteraction: true,
      silent: Boolean(silent)
    });
    return true;
  } catch {
    attendanceNotificationUrls.delete(notificationId);
    await chrome.storage.session.remove(notificationId);
    return false;
  }
}

// Service Worker では音を再生できないため、音声再生専用の非表示ページを一時的に開く。
async function playAttendanceSound() {
  if (!chrome.offscreen) return false;
  try {
    const existing = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!existing.length) {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT,
        reasons: ["AUDIO_PLAYBACK"],
        justification: "出席確認の受付を検知したことを音で知らせます。"
      });
    }
    await chrome.runtime.sendMessage({ type: "studylog-bridge:play-alert", target: "offscreen" });
    return true;
  } catch {
    return false;
  }
}

// Webhook で知らせるサービス。宛先の形と本文の作り方だけが違い、送る中身は共通である。
const WEBHOOK_TARGETS = Object.freeze({
  slack: {
    pattern: /^https:\/\/hooks\.slack\.com\//,
    origin: "https://hooks.slack.com/*",
    body: (text) => ({ text })
  },
  discord: {
    pattern: /^https:\/\/discord\.com\/api\/webhooks\//,
    origin: "https://discord.com/*",
    // メンションを解釈させない。本文に @everyone のような字面が入っても鳴らさない。
    body: (text) => ({ content: text, allowed_mentions: { parse: [] } })
  }
});

async function postAttendanceWebhook(service, { webhookUrl, courseName, periodLabel, url, test }) {
  const target = WEBHOOK_TARGETS[service];
  if (!target) return false;
  if (!target.pattern.test(String(webhookUrl || ""))) return false;
  if (!(await hasPermission({ origins: [target.origin] }))) return false;
  const text = test
    ? "STUDYLOG-LAB の通知テストです。この知らせ方で出席確認の受付開始をお伝えします。"
    : `出席確認の受付を検知しました\n${courseName}（${periodLabel}）\n${url}`;
  try {
    // 送るのは科目名・時限・検知時刻とリンクだけで、成績や課題の情報は含めない。
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(target.body(text))
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function announceAttendance(message, { test = false } = {}) {
  const channels = new Set(Array.isArray(message.channels) ? message.channels : []);
  const delivered = { badge: false, desktop: false, sound: false, slack: false, discord: false };
  if (channels.has("badge")) {
    // テストで「出席」バッジを残さない。
    if (!test) await showAttendanceBadge();
    delivered.badge = true;
  }
  if (channels.has("desktop")) {
    delivered.desktop = await showAttendanceNotification({
      courseName: message.courseName,
      periodLabel: message.periodLabel,
      url: message.url,
      silent: !channels.has("sound"),
      test
    });
  }
  if (channels.has("sound")) delivered.sound = await playAttendanceSound();
  const notice = { courseName: message.courseName, periodLabel: message.periodLabel, url: message.url, test };
  if (channels.has("slack")) {
    delivered.slack = await postAttendanceWebhook("slack", { ...notice, webhookUrl: message.slackWebhookUrl });
  }
  if (channels.has("discord")) {
    delivered.discord = await postAttendanceWebhook("discord", { ...notice, webhookUrl: message.discordWebhookUrl });
  }
  if (test) return delivered;
  await chrome.storage.local.set({
    studylogAttendanceLastNoticeV1: { at: new Date().toISOString(), courseName: message.courseName, periodLabel: message.periodLabel, delivered }
  });
  return delivered;
}

if (chrome.notifications) {
  chrome.notifications.onClicked.addListener((notificationId) => {
    if (!notificationId.startsWith(ATTENDANCE_NOTIFICATION_PREFIX)) return;
    chrome.storage.session.get(notificationId).then(async (stored) => {
      const url = stored[notificationId] || attendanceNotificationUrls.get(notificationId);
      if (!url) return;
      await chrome.tabs.create({ url });
      await chrome.notifications.clear(notificationId);
      await clearAttendanceBadge();
      attendanceNotificationUrls.delete(notificationId);
      await chrome.storage.session.remove(notificationId);
    }).catch(() => {});
  });
  chrome.notifications.onClosed.addListener((notificationId) => {
    attendanceNotificationUrls.delete(notificationId);
    if (notificationId.startsWith(ATTENDANCE_NOTIFICATION_PREFIX)) chrome.storage.session.remove(notificationId).catch(() => {});
  });
}

chrome.action.onClicked.addListener((tab) => {
  if (isQuizUrl(tab?.url)) return;
  clearAttendanceBadge().catch(() => {});
  openDashboard().catch(() => {});
});

// 配布物の一括保存・小テストのCSV保存は、Chromeの既定のダウンロードフォルダーの下へ chrome.downloads で保存する。
// 1件ずつ順に処理し、Chrome が決めた名前（Content-Disposition）に命名規則を当ててから保存する。
const DownloadRules = globalThis.StudylogDownloadRules;
let downloadTail = Promise.resolve();
let activeDownload = null;

function queueDownload(task) {
  const run = downloadTail.then(task, task);
  downloadTail = run.catch(() => {});
  return run;
}

async function runDownload(request) {
  const directory = DownloadRules.joinPath(request.directory || []);
  const fixedName = request.filename ? DownloadRules.limitName(DownloadRules.safeName(request.filename)) : "";
  const job = { id: null, error: "", canceled: false };
  activeDownload = job;
  const terminal = new Map();
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const onChanged = (delta) => {
    const state = delta.state?.current;
    const danger = delta.danger?.current;
    let result = null;
    if (state === "complete") result = { state };
    else if (state === "interrupted") result = { state, error: delta.error?.current || "" };
    // 危険なファイルとして保留されると完了しないため、利用者に任せて次へ進む。
    else if (danger && !["safe", "accepted"].includes(danger)) result = { state: "dangerous", error: danger };
    if (!result) return;
    terminal.set(delta.id, result);
    if (delta.id === job.id) finish(result);
  };
  const onDetermine = (item, suggest) => {
    if (item.byExtensionId !== chrome.runtime.id || job.named || (job.id !== null && item.id !== job.id)) { suggest(); return; }
    job.named = true;
    if (request.rejectHtml && DownloadRules.isUnexpectedHtml({ mime: item.mime, fallback: request.fallbackName })) {
      job.error = DownloadRules.HTML_ERROR;
      suggest();
      chrome.downloads.cancel(item.id).catch(() => {});
      return;
    }
    const name = fixedName || DownloadRules.withPrefix(request.prefix, DownloadRules.chooseName({ suggested: item.filename, url: item.finalUrl || item.url, fallback: request.fallbackName }));
    suggest({ filename: [directory, name].filter(Boolean).join("/"), conflictAction: "uniquify" });
  };
  chrome.downloads.onChanged.addListener(onChanged);
  chrome.downloads.onDeterminingFilename.addListener(onDetermine);
  try {
    job.id = await chrome.downloads.download({
      url: request.url,
      ...(fixedName ? { filename: [directory, fixedName].filter(Boolean).join("/") } : {}),
      conflictAction: "uniquify",
      saveAs: false
    });
    if (job.canceled) chrome.downloads.cancel(job.id).catch(() => {});
    if (terminal.has(job.id)) finish(terminal.get(job.id));
    const result = await done;
    if (result.state === "complete") {
      const [item] = await chrome.downloads.search({ id: job.id });
      return { ok: true, id: job.id, filename: String(item?.filename || "").split(/[\\/]/).pop() };
    }
    if (result.state === "dangerous") return { ok: false, id: job.id, error: "Chromeが確認待ちにしました。Chromeのダウンロード一覧で保存を許可してください。" };
    return { ok: false, id: job.id, canceled: job.canceled, error: job.error || DownloadRules.errorMessage(result.error) };
  } catch (error) {
    return { ok: false, error: `保存を開始できませんでした。${error?.message || error}` };
  } finally {
    chrome.downloads.onChanged.removeListener(onChanged);
    chrome.downloads.onDeterminingFilename.removeListener(onDetermine);
    if (activeDownload === job) activeDownload = null;
  }
}

function cancelDownload() {
  const job = activeDownload;
  if (!job) return;
  job.canceled = true;
  if (job.id !== null) chrome.downloads.cancel(job.id).catch(() => {});
}

// File System Access API で保存していたころの共有状態は使わないため消す。
chrome.runtime.onInstalled?.addListener(() => {
  chrome.storage.local.remove("studylogSavePermissionV1").catch(() => {});
  scheduleAgentExport(500);
});
chrome.runtime.onStartup?.addListener(() => {
  scheduleAgentExport(500);
});

// お知らせ（リポジトリの notices.json）を取りに行く。スタログやダッシュボードを開くたびに頼まれるが、
// 実際に取りに行くのは前回から6時間（失敗した後は30分）たったときだけ。取得結果は storage に置き、
// 各ページは storage の変化を見てポップアップを出す。
const NoticeRules = globalThis.StudylogNoticeRules;
let noticeRefresh = null;

async function refreshNotices({ manual = false } = {}) {
  const cache = (await chrome.storage.local.get(NoticeRules.CACHE_KEY))[NoticeRules.CACHE_KEY] || {};
  const now = Date.now();
  if (!NoticeRules.shouldFetch(cache, now, { manual })) return { ok: true, fetched: false };
  await chrome.storage.local.set({ [NoticeRules.CACHE_KEY]: { ...cache, lastAttemptAt: now } });
  try {
    const response = await fetch(NoticeRules.SOURCE_URL, { cache: "no-cache", credentials: "omit", signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = NoticeRules.parse(JSON.parse(await response.text()));
    if (!data) throw new Error("notices.json の形が違います");
    // 取得している間にページ側が通知済みを書き込んでいることがあるので、読み直してから合わせる。
    const latestState = (await chrome.storage.local.get(NoticeRules.STATE_KEY))[NoticeRules.STATE_KEY];
    await chrome.storage.local.set({
      [NoticeRules.CACHE_KEY]: { data, fetchedAt: now, lastAttemptAt: now, error: "" },
      [NoticeRules.STATE_KEY]: NoticeRules.reconcileState(latestState, data)
    });
    return { ok: true, fetched: true };
  } catch (error) {
    // 取れなかったときは前回の内容を残し、画面には何も出さない。
    await chrome.storage.local.set({ [NoticeRules.CACHE_KEY]: { ...cache, lastAttemptAt: now, error: String(error?.message || error) } });
    return { ok: false, fetched: false };
  }
}

function queueNoticeRefresh(options) {
  noticeRefresh ||= refreshNotices(options).finally(() => { noticeRefresh = null; });
  return noticeRefresh;
}

// Microsoft サインインの中断画面から登録画面へ移るとき、「スタログのサインインだった」ことを
// タブ単位で引き継ぐ。ホストが変わるため sessionStorage では渡せず、他のタブと混ざらないよう
// タブ ID ごとに分けて持つ。印はスキップを押した時点で消し、押さなくても短時間で失効する。
const MS_SIGNIN_MARKS_KEY = "studylogMsSigninTabMarksV1";
const MS_SIGNIN_MARK_TTL_MS = 2 * 60 * 1000;
const MS_SIGNIN_INTERRUPT_HOSTS = ["login.microsoftonline.com", "login.microsoft.com", "login.windows.net"];
const MS_SIGNIN_REGISTRATION_HOSTS = ["mysignins.microsoft.com", "account.activedirectory.windowsazure.com"];

async function handleMsSigninMark(message, sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || sender.frameId !== 0) return { ok: false, marked: false };
  let host = "";
  try { host = new URL(sender.url || "").hostname.toLowerCase(); } catch { /* 判定できなければ扱わない */ }
  const now = Date.now();
  const stored = (await chrome.storage.session.get(MS_SIGNIN_MARKS_KEY))[MS_SIGNIN_MARKS_KEY] || {};
  const marks = Object.fromEntries(Object.entries(stored).filter(([, at]) => now - Number(at) < MS_SIGNIN_MARK_TTL_MS));
  let marked = false;
  if (message.action === "set" && MS_SIGNIN_INTERRUPT_HOSTS.includes(host)) {
    marks[tabId] = now;
    marked = true;
  } else if (message.action === "check" && MS_SIGNIN_REGISTRATION_HOSTS.includes(host)) {
    // 登録画面は内部で読み込み直すことがあるため、確かめるだけでは消さない。
    marked = tabId in marks;
  } else if (message.action === "clear") {
    delete marks[tabId];
  }
  await chrome.storage.session.set({ [MS_SIGNIN_MARKS_KEY]: marks });
  return { ok: true, marked };
}

const SaveFolder = globalThis.StudylogSaveFolder;

// 「保存先を指定」の許可は、拡張機能のページでしか確認できない。スタログの画面からは、小さなウィンドウで開く。
// 許可は拡張機能のタブを閉じると取り消されることがあるため、保存の画面を閉じるまで開いたままにする。
// 記録するのは { windowId, tabId, returnWindowId }（開いたウィンドウと、開くよう頼んだスタログのタブ）。
const SAVE_PERMISSION_WINDOW_KEY = "studylogSavePermissionWindowV1";
const SAVE_PERMISSION_SIZE = { width: 420, height: 320 };
let savePermissionOpening = Promise.resolve();

async function savePermissionWindow() {
  const stored = (await chrome.storage.session.get(SAVE_PERMISSION_WINDOW_KEY))[SAVE_PERMISSION_WINDOW_KEY];
  const info = Number.isInteger(stored) ? { windowId: stored } : stored;
  if (Number.isInteger(info?.windowId) && await chrome.windows.get(info.windowId).then(() => true, () => false)) return info;
  await chrome.storage.session.remove(SAVE_PERMISSION_WINDOW_KEY);
  return null;
}

// 頼んだスタログのウィンドウの真ん中に置く。ウィンドウの位置が分からなければ Chrome に任せる。
async function savePermissionPlacement(sender) {
  const parent = Number.isInteger(sender.tab?.windowId) ? await chrome.windows.get(sender.tab.windowId).catch(() => null) : null;
  if (![parent?.left, parent?.top, parent?.width, parent?.height].every(Number.isFinite)) return {};
  return {
    left: Math.round(parent.left + (parent.width - SAVE_PERMISSION_SIZE.width) / 2),
    top: Math.round(parent.top + (parent.height - SAVE_PERMISSION_SIZE.height) / 2)
  };
}

// 開いていればそれを前に出し、無ければ開く。続けて呼ばれても1つしか開かない。
function openSavePermissionWindow(sender) {
  const opening = savePermissionOpening.then(async () => {
    const place = await savePermissionPlacement(sender);
    const info = await savePermissionWindow();
    let windowId = info?.windowId;
    // 画面の外にかかる位置は Chrome が受け付けないため、そのときは位置を Chrome に任せる。
    if (windowId !== undefined) await chrome.windows.update(windowId, { ...place, focused: true }).catch(() => chrome.windows.update(windowId, { focused: true }));
    else {
      const options = { url: chrome.runtime.getURL("save-permission.html"), type: "popup", ...SAVE_PERMISSION_SIZE, focused: true };
      windowId = (await chrome.windows.create({ ...options, ...place }).catch(() => chrome.windows.create(options))).id;
    }
    await chrome.storage.session.set({ [SAVE_PERMISSION_WINDOW_KEY]: { windowId, tabId: sender.tab?.id, returnWindowId: sender.tab?.windowId } });
  });
  savePermissionOpening = opening.catch(() => {});
  return opening;
}

async function closeSavePermissionWindow() {
  const info = await savePermissionWindow();
  if (info) await chrome.windows.remove(info.windowId).catch(() => {});
  await chrome.storage.session.remove(SAVE_PERMISSION_WINDOW_KEY);
}

// 許可が出たら、ウィンドウは開いたまま（後ろに回して）スタログのタブへ戻す。
async function returnFromSavePermissionWindow() {
  const info = await savePermissionWindow();
  if (Number.isInteger(info?.returnWindowId)) await chrome.windows.update(info.returnWindowId, { focused: true }).catch(() => {});
  if (Number.isInteger(info?.tabId)) await chrome.tabs.update(info.tabId, { active: true }).catch(() => {});
}

// 頼んだタブが閉じられたり、別のページへ移ったりしたら、ウィンドウも閉じる。
async function closeSavePermissionWindowFor(tabId) {
  if ((await savePermissionWindow())?.tabId === tabId) await closeSavePermissionWindow();
}
chrome.tabs.onRemoved.addListener((tabId) => { closeSavePermissionWindowFor(tabId).catch(() => {}); });
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => { if (changeInfo.status === "loading") closeSavePermissionWindowFor(tabId).catch(() => {}); });

// 書き込みの依頼はスタログのページからだけ受け、取りに行く先もスタログに限る。
function isPortalRequest(message, sender) {
  const portal = (value) => { try { return new URL(value).origin === PORTAL_ORIGIN; } catch { return false; } };
  return portal(sender.url) && Boolean(message.item) && (message.item.filename ? true : portal(message.item.url));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "studylog-bridge:ms-signin-mark") {
    handleMsSigninMark(message, sender).then(sendResponse, () => sendResponse({ ok: false, marked: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:download") {
    queueDownload(() => runDownload(message)).then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "studylog-bridge:download-cancel") cancelDownload();
  if (message?.type === "studylog-bridge:download-show") {
    (Number.isInteger(message.id) ? Promise.resolve(chrome.downloads.show(message.id)) : Promise.resolve(chrome.downloads.showDefaultFolder())).catch(() => {});
  }
  if (message?.type === "studylog-bridge:download-settings") chrome.tabs.create({ url: "chrome://settings/downloads" }).catch(() => {});
  // スタログの画面で「保存先を指定」を使うための依頼。フォルダーと許可は拡張機能の中にだけ置く。
  if (message?.type === "studylog-bridge:folder-status") {
    // pending は、許可用のウィンドウがまだ開いていること（開いている間は、利用者の許可を待てる）。
    Promise.all([SaveFolder.status(), savePermissionWindow().catch(() => null)])
      .then(([status, info]) => sendResponse({ ...status, pending: info !== null }), () => sendResponse({ name: "", granted: false, pending: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:folder-write") {
    if (!isPortalRequest(message, sender)) {
      sendResponse({ ok: false, error: "この画面からは保存できません。" });
      return false;
    }
    SaveFolder.handleWrite(message).then(sendResponse, (error) => sendResponse({ ok: false, error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === "studylog-bridge:folder-cancel") SaveFolder.cancel(message.requestId);
  if (message?.type === "studylog-bridge:save-settings") {
    openSavePermissionWindow(sender).then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:folder-granted" && sender.url?.startsWith(chrome.runtime.getURL("save-permission.html"))) returnFromSavePermissionWindow().catch(() => {});
  if (message?.type === "studylog-bridge:agent-export") { scheduleAgentExport(0); return; }
  if (message?.type === "studylog-bridge:folder-release") closeSavePermissionWindow().catch(() => {});
  if (message?.type === "studylog-bridge:attendance-start") {
    queueAttendanceWork(() => startAttendanceWatch(sender)).then(sendResponse, () => sendResponse({ ok: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-status") {
    attendanceSession().then((session) => sendResponse({ active: Boolean(session), error: session?.error || "" }), () => sendResponse({ active: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-background-probe") {
    backgroundAttendanceProbe(message.classId).then((result) => sendResponse({ ok: true, result }), (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-background-rehearse") {
    queueAttendanceWork(() => rehearseBackgroundAttendance(message.classId)).then((result) => sendResponse({ ok: true, result }), (error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message?.type === "studylog-bridge:open-dashboard") openDashboard(message.view, { notices: message.notices === true }).catch(() => {});
  if (message?.type === "studylog-bridge:notices-refresh") {
    queueNoticeRefresh({ manual: message.manual === true }).then(sendResponse, () => sendResponse({ ok: false, fetched: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:page-mode" && sender.tab?.id) {
    const action = message.quiz ? chrome.action.disable(sender.tab.id) : chrome.action.enable(sender.tab.id);
    action.catch(() => {});
  }
  if (message?.type === "studylog-bridge:auto-collection-acquire") {
    acquireAutoCollectionLease(message.leaseMs).then(sendResponse, () => sendResponse({ granted: false }));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-open") {
    announceAttendance(message).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-test") {
    announceAttendance(message, { test: true }).then(sendResponse, () => sendResponse(null));
    return true;
  }
  if (message?.type === "studylog-bridge:attendance-clear") {
    clearAttendanceBadge().catch(() => {});
  }
  if (message?.type === "studylog-bridge:auto-collection-release") {
    releaseAutoCollectionLease(message.leaseId).then(sendResponse, () => sendResponse({ released: false }));
    return true;
  }
});
