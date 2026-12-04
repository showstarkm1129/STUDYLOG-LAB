const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const context = { JSON, Date, Number, TextEncoder };
context.globalThis = context;
vm.runInNewContext(fs.readFileSync("rules/backup-rules.js", "utf8"), context);
const rules = context.StudylogBackupRules;
const plain = (value) => JSON.parse(JSON.stringify(value));

const SLACK = "https://hooks.slack.com/services/T000/B000/xxxxxxxxxxxxxxxxxxxxxxxx";
const DISCORD = "https://discord.com/api/webhooks/123/abc";
const prefs = {
  manualCompleted: ["a"],
  startPageId: "home",
  attendanceWatch: {
    enabled: true,
    channels: { desktop: true, sound: true, slack: true, discord: true },
    slack: { webhookUrl: SLACK, accessToken: "xoxe-secret" },
    slackClientId: "123.456",
    slackWebhookUrl: SLACK,
    discord: { webhookUrl: DISCORD },
    discordWebhookUrl: DISCORD
  }
};
const storage = {
  studylogBridgeSnapshotV1: { courses: [{ id: "c1" }], reports: [] },
  studylogCourseSectionsV1: { c1: [] },
  studylogDashboardPreferencesV1: prefs,
  "studylogQuickMemoV1:course:c1": "持ち物",
  "studylogQuickMemoV1:weekday:1": "月曜",
  studylogReportFeedbackV1: { entries: {} },
  studylogAttendanceWatchStateV1: { probes: [] },
  studylogDownloadSettingsV1: { folder: "Studylog" },
  studylogMsSigninV1: { skipSecurityInfo: true },
  studylogFutureFeatureV1: { x: 1 },
  // 一時的なキーと、他の拡張機能のキーは扱わない
  studylogBridgeAutoCollectV1: { running: true },
  studylogAttendanceWatchSessionV1: { active: true },
  studylogMsSigninSeenV1: { at: 1 },
  unrelatedKey: 1
};

// 分類
assert.equal(rules.categoryOfKey("studylogBridgeSnapshotV1"), "learning");
assert.equal(rules.categoryOfKey("studylogQuickMemoV1:course:c1"), "memos");
assert.equal(rules.categoryOfKey("studylogFutureFeatureV1"), "other");
assert.equal(rules.categoryOfKey("studylogBridgeAutoCollectV1"), "", "一時的なキーは扱わない");
assert.equal(rules.categoryOfKey("unrelatedKey"), "");

// 既定の書き出しには秘密の値が入らない
const defaults = rules.CATEGORIES.filter((category) => category.defaultSelected).map((category) => category.id);
assert.ok(!defaults.includes("connections"), "連携情報は既定で書き出さない");
const safe = plain(rules.buildBackup(storage, { categories: defaults, now: Date.parse("2026-11-17T00:00:00Z"), extensionVersion: "1.7.2" }));
assert.equal(safe.format, "studylog-backup");
assert.equal(safe.formatVersion, 1);
assert.equal(safe.includesSecrets, false);
assert.deepEqual(safe.categories, ["learning", "dashboard", "memos", "feedback", "attendance", "tools", "other"]);
const safeText = JSON.stringify(safe);
assert.ok(!safeText.includes(SLACK) && !safeText.includes(DISCORD) && !safeText.includes("xoxe-secret"), "秘密の値がファイルに残らない");
assert.equal(safe.data.dashboard.studylogDashboardPreferencesV1.attendanceWatch.slackClientId, "123.456", "Client ID は秘密ではないので残す");
assert.equal(safe.data.dashboard.studylogDashboardPreferencesV1.attendanceWatch.channels.slack, false);
assert.ok(!("studylogBridgeAutoCollectV1" in safe.data.learning));
assert.ok(!safeText.includes("unrelatedKey"));
assert.equal(prefs.attendanceWatch.slackWebhookUrl, SLACK, "書き出しで元の設定を書き換えない");

// 選んだときだけ秘密の値を入れる
const full = plain(rules.buildBackup(storage, { categories: rules.CATEGORY_IDS }));
assert.equal(full.includesSecrets, true);
assert.equal(full.data.connections.slack.accessToken, "xoxe-secret");
assert.equal(full.data.connections.discordWebhookUrl, DISCORD);
const summary = rules.summarizeStorage(storage);
assert.equal(summary.find((item) => item.id === "connections").count, 2);
assert.equal(summary.find((item) => item.id === "memos").count, 2);

// 読み込みの検査
assert.equal(rules.parseBackup("{").ok, false);
assert.equal(rules.parseBackup({ courses: [] }).ok, false, "以前の形式はバックアップとして扱わない");
assert.match(rules.parseBackup({ ...full, formatVersion: 99 }).message, /新しい版/);
const tampered = rules.parseBackup({ ...full, data: { ...full.data, memos: { studylogBridgeSnapshotV1: { courses: [], reports: [] }, "studylogQuickMemoV1:x": "ok" } } });
assert.equal(tampered.ok, true);
assert.ok(!("studylogBridgeSnapshotV1" in tampered.backup.data.memos), "分類と食い違うキーは落とす");
assert.ok(tampered.dropped.includes("studylogBridgeSnapshotV1"));
assert.equal(rules.parseBackup({ ...full, data: { learning: { studylogBridgeSnapshotV1: { nope: 1 } } } }).ok, false);
const smuggled = rules.parseBackup({ ...safe, data: { ...safe.data, dashboard: { studylogDashboardPreferencesV1: prefs } } });
assert.equal(smuggled.backup.includesSecrets, false, "設定に紛れた秘密は連携情報として扱わない");
assert.equal(smuggled.backup.data.dashboard.studylogDashboardPreferencesV1.attendanceWatch.slackWebhookUrl, "");

// 復元：選んだ分類だけ置き換える
const parsed = rules.parseBackup(JSON.stringify(full)).backup;
const current = {
  studylogDashboardPreferencesV1: { startPageId: "tasks", attendanceWatch: { slack: { webhookUrl: "https://hooks.slack.com/services/T1/B1/current" }, slackWebhookUrl: "https://hooks.slack.com/services/T1/B1/current", channels: { slack: true } } },
  "studylogQuickMemoV1:course:old": "消える",
  "studylogQuickMemoV1:course:c1": "上書き",
  studylogReportFeedbackV1: { keep: true }
};
const memosOnly = plain(rules.planRestore(current, parsed, ["memos"]));
assert.deepEqual(memosOnly.remove, ["studylogQuickMemoV1:course:old"]);
assert.equal(memosOnly.set["studylogQuickMemoV1:course:c1"], "持ち物");
assert.ok(!("studylogDashboardPreferencesV1" in memosOnly.set), "選ばなかった設定には触れない");
assert.ok(!("studylogReportFeedbackV1" in memosOnly.set));

const dashboardOnly = plain(rules.planRestore(current, parsed, ["dashboard"]));
const restoredPrefs = dashboardOnly.set.studylogDashboardPreferencesV1;
assert.equal(restoredPrefs.startPageId, "home");
assert.equal(restoredPrefs.attendanceWatch.slackWebhookUrl, "https://hooks.slack.com/services/T1/B1/current", "連携を選ばなければ今の連携を残す");
assert.equal(restoredPrefs.attendanceWatch.channels.slack, true);
assert.equal(dashboardOnly.needs.slack, false);

const withConnections = plain(rules.planRestore(current, parsed, ["dashboard", "connections", "learning"]));
assert.equal(withConnections.set.studylogDashboardPreferencesV1.attendanceWatch.slack.accessToken, "xoxe-secret");
assert.equal(withConnections.set.studylogDashboardPreferencesV1.attendanceWatch.discordWebhookUrl, DISCORD);
assert.equal(withConnections.set.studylogBridgeAutoCollectV1, null, "取得の途中経過は引き継がない");
assert.deepEqual(withConnections.needs, { slack: true, discord: true });

const connectionsOnly = plain(rules.planRestore(current, parsed, ["connections"]));
assert.equal(connectionsOnly.set.studylogDashboardPreferencesV1.startPageId, "tasks", "連携だけなら今の設定に重ねる");
assert.equal(connectionsOnly.set.studylogDashboardPreferencesV1.attendanceWatch.slackWebhookUrl, SLACK);

assert.deepEqual(plain(rules.planRestore(current, parsed, ["missing"])).categories, []);
assert.equal(rules.fileName(new Date(2026, 10, 7).getTime()), "studylog-lab-backup-2026-11-07.json");

console.log("backup rules smoke: ok");
