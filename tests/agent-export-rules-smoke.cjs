const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const context = { JSON, Date, Number, TextEncoder };
context.globalThis = context;
for (const file of ["rules/backup-rules.js", "rules/task-rules.js", "rules/digest-rules.js", "rules/agent-export-rules.js"]) {
  vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
}
const rules = context.StudylogAgentExportRules;
const Backup = context.StudylogBackupRules;
const Tasks = context.StudylogTaskRules;
const plain = (value) => JSON.parse(JSON.stringify(value));

const SLACK = "https://hooks.slack.com/services/T000/B000/xxxxxxxxxxxxxxxxxxxxxxxx";
const DISCORD = "https://discord.com/api/webhooks/123/abc";
const pending = { academicYear: 2026, classId: "10", directoryId: "100", kind: "課題", title: "課題1", href: "/lms/report/1/", status: "未提出" };
const manual = { ...pending, directoryId: "101", title: "課題2", href: "/lms/report/2/" };
const skipped = { ...pending, directoryId: "102", title: "課題3", href: "/lms/report/3/" };
const done = { ...pending, directoryId: "103", title: "課題4", href: "/lms/report/4/", status: "提出済 (80点)" };
const digestH = { ...pending, directoryId: "104", title: "(H) 演習", href: "/lms/report/5/" };
const digestD = { ...pending, directoryId: "104", title: "(D) ダイジェスト", href: "/lms/report/6/", kind: "テスト", status: "完了 (9/10点)" };
const storage = {
  studylogBridgeSnapshotV1: {
    academicYear: 2026,
    collectedAt: "2026-12-10T00:00:00.000Z",
    freshnessByYear: { 2026: { reportStatusCollectedAt: "2026-12-10T00:00:00.000Z", subjectStatusCollectedAt: "2026-12-09T00:00:00.000Z" } },
    courses: [{ academicYear: 2026, classId: "10", name: "情報" }, { academicYear: 2026, classId: "11", name: "数学" }],
    reports: [pending, manual, skipped, done, digestH, digestD],
    directories: [{ academicYear: 2026, classId: "10", directoryId: "100", lessonDate: "12月1日" }],
    directoryItems: [],
    timetableSlots: [{ date: "2026-12-08", period: 1, classId: "10" }, { date: "2026-12-10", period: 2, classId: "11" }, { period: 3 }]
  },
  studylogDashboardPreferencesV1: {
    manualCompleted: [Tasks.reportKey(manual)],
    notRequired: [Tasks.reportKey(skipped)],
    attendanceWatch: { enabled: true, channels: { slack: true, discord: true }, slack: { webhookUrl: SLACK, accessToken: "xoxe-secret" }, slackWebhookUrl: SLACK, discord: { webhookUrl: DISCORD }, discordWebhookUrl: DISCORD }
  },
  studylogBridgeAutoCollectV1: { years: { 2026: { directoriesByClass: { 10: "2026-12-08T00:00:00.000Z" } } } },
  studylogBridgeAutoCollectionLeaseV1: { leaseId: "x" },
  "studylogQuickMemoV1:course:10": "持ち物",
  studylogLessonPagesV1: { version: 1, pages: { "2026:10:100": { academicYear: 2026, classId: "10", directoryId: "100", capturedAt: "2026-12-09T05:00:00.000Z", sections: [{ id: "contents", label: "教材一覧", heading: "第1回 - 教材一覧", text: "★学生用★" }] } } },
  studylogReportFeedbackV1: { version: 1, baselineKeys: [], items: { [Tasks.reportKey(done)]: { comment: "よくできました", checkedAt: "2026-12-09T03:00:00.000Z" } } },
  unrelated: "他の拡張機能のデータ"
};
const before = plain(storage);
const result = plain(rules.buildExport(storage, { now: Date.parse("2026-12-10T01:00:00Z"), extensionVersion: "1.7.2" }));
assert.deepEqual(plain(storage), before, "the stored data must not be changed");

// 形式・書き出した日時
assert.equal(result.format, "studylog-lab-agent-export");
assert.equal(result.formatVersion, 1);
assert.equal(result.exportedAt, "2026-12-10T01:00:00.000Z");
assert.equal(result.extensionVersion, "1.7.2");
assert.ok(result.readme.length > 0);

// 秘密の値・一時的なキー・ほかのデータは入らない
const text = JSON.stringify(result);
for (const secret of [SLACK, DISCORD, "xoxe-secret"]) assert.ok(!text.includes(secret), `secret ${secret} must not be exported`);
for (const key of ["studylogBridgeAutoCollectV1", "studylogBridgeAutoCollectionLeaseV1", "unrelated"]) assert.ok(!Object.hasOwn(result.data, key), `${key} must not be exported`);
assert.equal(result.data["studylogQuickMemoV1:course:10"], "持ち物");

// 生データ＋課題の状態
const reports = result.data.studylogBridgeSnapshotV1.reports;
assert.equal(reports.length, 6);
assert.equal(reports[0].status, "未提出", "raw fields stay as they are");
assert.deepEqual(reports.map((report) => report.taskState), ["pending", "manual-complete", "not-required", "done", "digest-complete", "done"]);
assert.equal(reports[3].reportKey, Tasks.reportKey(done));
assert.ok(result.data.studylogReportFeedbackV1.items[reports[3].reportKey], "feedback joins on reportKey");

// インデックス
const byId = Object.fromEntries(result.index.datasets.map((item) => [item.id, item]));
assert.equal(byId.reports.status, "collected");
assert.equal(byId.reports.count, 6);
assert.equal(byId.reports.path, "data.studylogBridgeSnapshotV1.reports");
assert.equal(byId.reports.collectedAt, "2026-12-10T00:00:00.000Z");
assert.equal(byId.materials.status, "empty", "an empty list is empty, not missing");
assert.equal(byId.attendanceWatch.status, "not-collected", "a missing key is not collected");
assert.equal(byId.feedback.collectedAt, "2026-12-09T03:00:00.000Z");
assert.deepEqual(plain(byId.timetable.coverage.dateRange), { from: "2026-12-08", to: "2026-12-10" });
assert.equal(byId.timetable.coverage.slotsWithoutDate, 1);
assert.deepEqual(byId.lessons.coverage.notCollectedClassIdsInCurrentYear, ["11"], "course 11 has no lesson list yet");
assert.equal(byId.lessons.coverage.collectedAtByYearAndClass["2026:10"], "2026-12-08T00:00:00.000Z");
assert.equal(byId.memos.count, 1);
assert.equal(byId.lessonPages.status, "collected");
assert.equal(byId.lessonPages.path, "data.studylogLessonPagesV1.pages");
assert.equal(byId.lessonPages.collectedAt, "2026-12-09T05:00:00.000Z");
assert.deepEqual(plain(byId.lessonPages.coverage.lessons), [{ academicYear: 2026, classId: "10", directoryId: "100", capturedAt: "2026-12-09T05:00:00.000Z" }]);
assert.equal(result.data.studylogLessonPagesV1.pages["2026:10:100"].sections[0].text, "★学生用★");
for (const item of result.index.datasets) {
  assert.ok(["collected", "empty", "not-collected"].includes(item.status), `${item.id} status`);
  assert.ok(item.path.startsWith("data"), `${item.id} path`);
}
assert.ok(result.index.keys.every((item) => item.known), "every exported key is described");
assert.ok(Object.keys(result.index.taskStates).includes("pending"));

// 何も取得していないとき
const empty = plain(rules.buildExport({}, { now: 0 }));
assert.ok(empty.index.datasets.every((item) => item.status === "not-collected"));

// 書き直しの要る変更
assert.equal(rules.affectsExport(["studylogBridgeSnapshotV1"]), true);
assert.equal(rules.affectsExport(["studylogDashboardPreferencesV1"]), true);
assert.equal(rules.affectsExport(["studylogReportFeedbackReadV1"]), true);
assert.equal(rules.affectsExport(["studylogBridgeAutoCollectionLeaseV1", "studylogSavePermissionV1"]), false, "transient keys alone do not rewrite");
assert.equal(rules.affectsExport(["other"]), false);

// ソースに出てくる保存キーは、すべてインデックスの説明か一時的なキーに載っている。
const sources = fs.readdirSync(".").filter((file) => file.endsWith(".js")).concat(fs.readdirSync("rules").map((file) => path.join("rules", file)));
const found = new Set();
for (const file of sources) {
  for (const match of fs.readFileSync(file, "utf8").matchAll(/["'`](studylog[A-Z][A-Za-z]*V\d+:?)["'`]/g)) found.add(match[1]);
}
assert.ok(found.size >= 10, `storage keys found in source: ${[...found].join(", ")}`);
const missing = [...found].filter((key) => !rules.knownKey(key) && !Backup.isTransientKey(key) && !rules.NOT_LOCAL_KEYS.includes(key));
assert.deepEqual(missing, [], `storage keys missing from the agent export index (add to KEY_DESCRIPTIONS, TRANSIENT_KEYS or NOT_LOCAL_KEYS): ${missing.join(", ")}`);

console.log("agent export rules smoke test: ok");
