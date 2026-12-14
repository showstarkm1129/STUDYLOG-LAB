const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync("rules/date-rules.js", "utf8"), context);
const rules = context.StudylogDateRules;
const lesson = (value, academicYear = 2026) => rules.fromText(value, { academicYear, compact: true });

for (const value of ["2026-09-29", "2026/09/29", "2026年9月29日", "２０２６年９月２９日", "第1回 9/29", "第1回_0929_単位認定試験"]) {
  assert.equal(lesson(value), "2026-09-29", value);
}
for (const value of ["3/0/45", "1/1/45", "2026-02-30", "2026-02-300", "2026-13-01", "2026-00-01", "2026-03-00", "NaN-NaN-NaN", "第1回", "2026/02/29"]) {
  assert.equal(lesson(value), undefined, value);
  assert.equal(rules.validIsoDate(value), false, value);
}
// 授業回フォルダ名の番号（節番号・時限・版・回数）は日付にしない。
for (const value of ["3.2 関数の定義", "11.3 クラス", "第1.5回 補講", "Unit 1201", "第3回 1/2限", "第2回 配布資料 12/15版", "Chapter 10.10", "Ver.1.2"]) {
  assert.equal(lesson(value), undefined, value);
}
for (const [value, expected] of [["第1回_2026_0930", "2026-09-30"], ["第3回(10.15)", "2026-10-15"], ["9/29(火) 1~2限", "2026-09-29"], ["0128_第1回", "2027-01-28"], ["第1回 0930", "2026-09-30"]]) {
  assert.equal(lesson(value), expected, value);
}
const misread = { academicYear: 2026, directories: [{ title: "3.2 関数", lessonDate: "2027-03-02", dateSource: "directoryTitle" }, { title: "第2回", lessonDate: "2026-10-06", dateSource: "getLessonList" }] };
assert.equal(rules.sanitizeSnapshot(misread), true);
assert.equal(misread.directories[0].lessonDate, undefined, "old misreads from folder titles are cleared");
assert.equal(misread.directories[1].lessonDate, "2026-10-06", "dates from the lesson list are kept");
assert.equal(lesson("2024-02-29"), "2024-02-29");
assert.equal(lesson("1月8日"), "2027-01-08");
assert.equal(rules.fromText("1/4", { referenceDate: "2026-12-29" }), "2027-01-04");
assert.equal(rules.fromText("12/31", { referenceDate: "2027-01-01" }), "2026-12-31");
assert.equal(rules.addDays("2026-12-31", 1), "2027-01-01");
assert.equal(rules.addDays("2024-02-28", 1), "2024-02-29");
assert.equal(rules.addDays("2026-03-00", 1), undefined);

const snapshot = {
  academicYear: 2026,
  timetableWeekStart: { startDate: "2026-02-30" },
  timetableSlots: [{ date: "2026-03-00", dateLabel: "3/0/45" }, { date: "NaN-NaN-NaN" }, { date: "2026-09-29" }],
  directories: [
    { title: "第1回 2026年9月29日", lessonDate: "2026-09-02", dateSource: "directoryTitle" },
    { title: "第2回", lessonDate: "2026-03-00", dateSource: "getLessonList" },
    { title: "第3回", lessonDate: "2026-09-30", dateSource: "getLessonList" }
  ]
};
assert.equal(rules.sanitizeSnapshot(snapshot), true);
assert.equal(snapshot.timetableSlots[0].date, undefined);
assert.equal(snapshot.timetableSlots[0].dateLabel, undefined);
assert.equal(snapshot.timetableSlots[1].date, undefined);
assert.equal(snapshot.timetableSlots[2].date, "2026-09-29");
assert.equal(snapshot.timetableWeekStart, undefined);
assert.equal(snapshot.directories[0].lessonDate, "2026-09-29");
assert.equal(snapshot.directories[1].lessonDate, undefined);
assert.equal(snapshot.directories[2].lessonDate, "2026-09-30");
assert.equal(rules.sanitizeSnapshot(snapshot), false, "migration is idempotent");

// 時間割リンク・課題実施日・授業回一覧・起点からの回数推定を一括で授業回データに反映する。
const reconciled = {
  academicYear: 2026,
  timetableSlots: [
    { date: "2026-10-06", period: 1, classId: "100", directoryId: "1002" },
    { date: "2026-10-01", period: 2, classId: "200", directoryId: "2001" },
    { date: "2026-10-08", period: 2, classId: "200", directoryId: "2001" }
  ],
  reports: [
    { academicYear: 2026, classId: "300", directoryId: "3001", scheduledAt: "10/12" }
  ],
  lessonSchedules: {
    "2026:100": {
      updatedAt: "2026-10-13T00:00:00.000Z",
      rows: [
        { date: "2026-09-29", start: 1, end: 2, units: ["01_導入", "02_環境"] },
        { date: "2026-10-06", start: 1, end: 2, units: [] },
        { date: "2026-10-13", start: 1, end: 2, units: [] }
      ],
      directDates: []
    },
    "2026:300": {
      updatedAt: "2026-10-13T00:00:00.000Z",
      rows: [
        { date: "2026-10-12", units: [] },
        { date: "2026-10-19", units: [] }
      ],
      directDates: []
    }
  },
  directories: [
    { academicYear: 2026, classId: "100", directoryId: "1000", title: "01_導入" },
    { academicYear: 2026, classId: "100", directoryId: "1001", title: "02_環境" },
    { academicYear: 2026, classId: "100", directoryId: "1002", title: "03_基本" },
    { academicYear: 2026, classId: "100", directoryId: "1003", title: "04_演習" },
    { academicYear: 2026, classId: "100", directoryId: "1004", title: "05_応用" },
    { academicYear: 2026, classId: "100", directoryId: "1005", title: "06_課題" },
    { academicYear: 2026, classId: "100", directoryId: "1006", parentDirectoryId: "1004", title: "配布資料" },
    { academicYear: 2026, classId: "200", directoryId: "2001", title: "通年演習" },
    { academicYear: 2026, classId: "300", directoryId: "3001", title: "A" },
    { academicYear: 2026, classId: "300", directoryId: "3009", title: "教員用" },
    { academicYear: 2026, classId: "300", directoryId: "3002", title: "B" }
  ]
};
assert.equal(rules.reconcileSnapshot(reconciled), true);
assert.equal(rules.reconcileSnapshot(reconciled), false, "reconcileSnapshot is idempotent");
const byId = Object.fromEntries(reconciled.directories.map((item) => [item.directoryId, item]));
assert.deepEqual([byId["1000"].lessonDate, byId["1000"].dateSource], ["2026-09-29", "getLessonList"]);
assert.deepEqual([byId["1002"].lessonDate, byId["1002"].dateSource], ["2026-10-06", "timetable"]);
// 1回2フォルダの科目で、時間割リンク（10/06 → 03_基本）を起点に次の 10/13 の2フォルダも両方埋まる。
assert.deepEqual([byId["1004"].lessonDate, byId["1004"].dateSource], ["2026-10-13", "lessonSchedule"]);
assert.deepEqual([byId["1005"].lessonDate, byId["1005"].dateSource], ["2026-10-13", "lessonSchedule"]);
assert.equal(rules.resolveLessonDirectory(reconciled, "100", "2026-10-13")?.directoryId, "1004", "opens the first folder of a multi-folder lesson");
assert.equal(rules.resolveLessonDirectory(reconciled, "100", "2026-10-13", undefined, { confirmedOnly: true }), null, "sequence-inferred lessons stay marked unconfirmed");
// 複数日にまたがる時間割リンクは1つの日付に決め打ちしない。
assert.equal(byId["2001"].lessonDate, undefined);
// 課題の実施日とその次の回（教員用を除く並び順）も埋まる。
assert.deepEqual([byId["3001"].lessonDate, byId["3001"].dateSource], ["2026-10-12", "reportDate"]);
assert.deepEqual([byId["3002"].lessonDate, byId["3002"].dateSource], ["2026-10-19", "lessonSchedule"]);
// 子フォルダは自身の日付が無ければ親の日付を受け継ぐ。
const dirMap = new Map(reconciled.directories.map((item) => [`${item.classId}:${item.directoryId}`, item]));
assert.equal(rules.effectiveDirectoryDate(byId["1006"], dirMap, 2026), "2026-10-13");

// 実データで見つかった3パターン:
// 1. 1日に連続番号つきの日付入りフォルダが2つある科目（21_12/17_… と 22_12/17_…）は先頭の番号を開く。
const multiDated = {
  academicYear: 2026,
  lessonSchedules: {
    "2026:400": {
      updatedAt: "2026-12-14T00:00:00.000Z",
      rows: [
        { date: "2026-12-10", start: 1, end: 3, units: ["19_12/10_演習(1)", "20_12/10_演習(2)"] },
        { date: "2026-12-17", start: 1, end: 3, units: [] }
      ],
      directDates: []
    }
  },
  directories: [
    { academicYear: 2026, classId: "400", directoryId: "4019", title: "19_12/10_演習(1)" },
    { academicYear: 2026, classId: "400", directoryId: "4020", title: "20_12/10_演習(2)" },
    { academicYear: 2026, classId: "400", directoryId: "4021", title: "21_12/17_演習(3)" },
    { academicYear: 2026, classId: "400", directoryId: "4022", title: "22_12/17_演習(4)" }
  ]
};
rules.reconcileSnapshot(multiDated);
assert.equal(rules.resolveLessonDirectory(multiDated, "400", "2026-12-17", 1, { confirmedOnly: true })?.directoryId, "4021", "multi-folder dated lesson opens the first numbered folder");

// 2. 同じ回数番号（第10回）が2つある科目は、直前の起点のすぐ後ろに並ぶ方を選ぶ。
const dupNumber = {
  academicYear: 2026,
  lessonSchedules: {
    "2026:500": {
      updatedAt: "2026-12-14T00:00:00.000Z",
      rows: [
        { date: "2026-12-04", units: ["第9回 基礎"] },
        { date: "2026-12-11", units: [] }
      ],
      directDates: []
    }
  },
  directories: [
    { academicYear: 2026, classId: "500", directoryId: "5009", title: "第9回 基礎" },
    { academicYear: 2026, classId: "500", directoryId: "5010", title: "第10回 実践" },
    { academicYear: 2026, classId: "500", directoryId: "5099", title: "第10回 旧予定" },
    { academicYear: 2026, classId: "500", directoryId: "5090", title: "作業用" }
  ]
};
rules.reconcileSnapshot(dupNumber);
assert.equal(rules.resolveLessonDirectory(dupNumber, "500", "2026-12-11")?.directoryId, "5010", "duplicate lesson number picks the folder matching DOM order after the anchor");

// 3. 回数番号つきの科目で、番号の無い課題フォルダ（期末レポート）に実施日があっても、先の回の回数カウントを壊さない。
const reportFolder = {
  academicYear: 2026,
  reports: [{ academicYear: 2026, classId: "600", directoryId: "6099", scheduledAt: "01/20" }],
  lessonSchedules: {
    "2026:600": {
      updatedAt: "2026-12-14T00:00:00.000Z",
      rows: [
        { date: "2026-12-09", units: ["第10回"] },
        { date: "2026-12-16", units: [] },
        { date: "2027-01-13", units: [] },
        { date: "2027-01-20", units: [] },
        { date: "2027-01-27", units: [] }
      ],
      directDates: []
    }
  },
  directories: [
    { academicYear: 2026, classId: "600", directoryId: "6010", title: "第10回" },
    { academicYear: 2026, classId: "600", directoryId: "6011", title: "第11回" },
    { academicYear: 2026, classId: "600", directoryId: "6012", title: "第12回" },
    { academicYear: 2026, classId: "600", directoryId: "6013", title: "第13回" },
    { academicYear: 2026, classId: "600", directoryId: "6014", title: "第14回" },
    { academicYear: 2026, classId: "600", directoryId: "6099", title: "期末レポート" }
  ]
};
rules.reconcileSnapshot(reportFolder);
assert.equal(rules.resolveLessonDirectory(reportFolder, "600", "2027-01-27")?.directoryId, "6014", "an unnumbered report folder does not hijack numbered lesson progression");

// 端末のタイムゾーンが日本以外でも、今日・時限・年度は日本時間で決める。
vm.runInContext(fs.readFileSync("rules/auto-sync-rules.js", "utf8"), context);
vm.runInContext(fs.readFileSync("rules/attendance-watch-rules.js", "utf8"), context);
const watch = context.StudylogAttendanceWatchRules;
const at = (value) => new Date(value).getTime();
for (const zone of ["Asia/Tokyo", "UTC", "America/Los_Angeles", "Pacific/Kiritimati"]) {
  process.env.TZ = zone;
  const morning = rules.schoolParts(at("2026-12-07T08:55:00+09:00"));
  assert.equal(morning.date, "2026-12-07", zone);
  assert.equal(morning.minutes, 8 * 60 + 55, zone);
  assert.equal(rules.schoolParts(at("2026-12-07T23:59:00+09:00")).date, "2026-12-07", zone);
  assert.equal(rules.schoolParts(at("2026-12-08T00:01:00+09:00")).date, "2026-12-08", zone);
  assert.equal(context.StudylogAutoSyncRules.currentAcademicYear(at("2027-04-01T00:30:00+09:00")), 2027, zone);
  assert.equal(context.StudylogAutoSyncRules.currentAcademicYear(at("2027-03-31T23:30:00+09:00")), 2026, zone);
  assert.equal(rules.schoolInstant("2026-12-07", "09:00").toISOString(), "2026-12-07T00:00:00.000Z", zone);
  const slots = [{ date: "2026-12-07", period: 1, classId: "1" }];
  assert.equal(watch.plan({ now: at("2026-12-07T08:55:00+09:00"), slots, periodTimes: watch.periodTimes, state: {} }).watching, true, zone);
  assert.equal(watch.plan({ now: at("2026-12-07T08:54:00+09:00"), slots, periodTimes: watch.periodTimes, state: {} }).watching, false, zone);
}
console.log("date rules smoke test: ok");
