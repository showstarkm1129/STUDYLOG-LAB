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
