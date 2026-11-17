const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync("rules/task-rules.js", "utf8"), context);
vm.runInContext(fs.readFileSync("report-feedback.js", "utf8"), context);
const rules = context.StudylogReportFeedback;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.parse("2026-11-09T09:00:00Z");
const report = (id, status, title = `課題${id}`) => ({ classId: "10", directoryId: String(100 + id), kind: "レポート", title, status, href: `/lms/class/10/${100 + id}/`, academicYear: 2026 });
const parsed = (comment, score = 100, evaluatedAt = "2026-11-08T03:00:00.000Z") => ({ title: "課題", classId: "10", submissions: [{ index: 1, submittedAt: null, evaluations: [{ evaluatedAt, comment, score }] }] });

assert.deepEqual({ ...rules.gradeState("提出済 (100点)") }, { state: "graded", score: 100 });
assert.deepEqual({ ...rules.gradeState("提出済 (未採点)") }, { state: "waiting", score: null });
assert.equal(rules.gradeState("未提出").state, "none");
assert.equal(rules.gradeState("完了 (60/100点)").state, "none", "quiz scores are not report feedback");
assert.equal(new Date(rules.parseJapaneseDateTime("t1 先生 2026年4月7日(火) 11:42")).getHours(), 11);
assert.equal(rules.parseJapaneseDateTime("日付なし"), null);

const baselineReport = report(1, "提出済 (100点)");
const snapshot = { academicYear: 2026, reports: [baselineReport, report(2, "提出済 (未採点)"), { ...report(3, "完了 (100/100点)"), kind: "クイズ" }, { ...report(4, "提出済 (90点)"), academicYear: 2025 }] };
const store = rules.emptyStore(now, snapshot);
assert.equal(store.baselineKeys.length, 1, "only current-year graded reports are the baseline");
assert.equal(rules.waitingReports(snapshot).length, 1);

// 初回に採点済みだったものは、読んでも新着にしない。
let queue = rules.plan(snapshot, store, now);
assert.deepEqual(queue.map((entry) => entry.kind), ["new"]);
let saved = rules.applyResult(store, baselineReport, parsed("提出ありがとうございます"), now, "35015");
assert.equal(saved.change, "baseline");
assert.equal(rules.isUnread(saved, {}), false);
assert.equal(rules.plan(snapshot, store, now).length, 0, "nothing is due right after reading");

// 新しく採点されたものは、その場で最優先に読む。
const graded = report(2, "提出済 (80点)");
snapshot.reports[1] = graded;
queue = rules.plan(snapshot, store, now + HOUR);
assert.equal(queue[0].kind, "new");
assert.equal(queue[0].key, context.StudylogTaskRules.reportKey(graded));
saved = rules.applyResult(store, graded, parsed("ここを直してください", 80), now + HOUR, "35016");
assert.equal(saved.change, "new");
assert.equal(rules.isUnread(saved, {}), true);
let read = rules.markRead({}, [saved]);
assert.equal(rules.isUnread(store.items[saved.key], read), false);

// 評価から14日以内は24時間ごと、それより前は7日ごとに読み直す。
assert.equal(rules.plan(snapshot, store, now + 23 * HOUR).length, 0);
queue = rules.plan(snapshot, store, now + HOUR + 25 * HOUR);
assert.deepEqual(queue.map((entry) => entry.kind).sort(), ["recent", "recent"]);
store.items[saved.key].evaluatedAt = new Date(now - 30 * DAY).toISOString();
store.items[context.StudylogTaskRules.reportKey(baselineReport)].evaluatedAt = new Date(now - 30 * DAY).toISOString();
assert.equal(rules.plan(snapshot, store, now + 3 * DAY).length, 0, "old feedback waits a week");
queue = rules.plan(snapshot, store, now + 8 * DAY);
assert.deepEqual(queue.map((entry) => entry.kind), ["old", "old"]);
assert.ok(queue[0].checkedAt <= queue[1].checkedAt, "the longest-unchecked item goes first");

// 点数が同じでもコメントが変わったら「コメント更新」として未読に戻す。
saved = rules.applyResult(store, graded, parsed("ここを直してください。修正を確認しました", 80), now + 8 * DAY);
assert.equal(saved.change, "updated");
assert.equal(saved.previousComment, "ここを直してください");
assert.equal(rules.isUnread(saved, read), true);
const unchanged = rules.applyResult(store, baselineReport, parsed("提出ありがとうございます"), now + 8 * DAY);
assert.equal(unchanged.change, "baseline", "an unchanged baseline stays read");
const baselineEdit = rules.applyResult(store, baselineReport, parsed("提出ありがとうございます。追記です"), now + 9 * DAY);
assert.equal(baselineEdit.change, "updated");
assert.equal(rules.isUnread(baselineEdit, read), true, "an edit to old feedback is still news");

// 利用者のチェックで既読・未読を自由に切り替えられる。初回からある既読扱いの返信も未読に戻せる。
const baselineOnly = { key: "b", signature: "s1", change: "baseline", baselineSignature: "s1" };
assert.equal(rules.isUnread(baselineOnly, {}), false);
assert.equal(rules.isUnread(baselineOnly, rules.markUnread({}, [baselineOnly])), true, "a baseline reply can be flagged unread");
assert.equal(rules.isUnread(baselineOnly, rules.markRead(rules.markUnread({}, [baselineOnly]), [baselineOnly])), false);
// チェックは中身に対して付く。中身が変わると記録は外れ、自動の判定（変わったものは未読）に戻る。
const flaggedUnread = rules.markUnread({}, [baselineOnly]);
assert.equal(rules.isUnread({ ...baselineOnly, signature: "s2", change: "updated" }, rules.markRead({}, [baselineOnly])), true);
assert.equal(rules.readFlag({ ...baselineOnly, signature: "s2" }, flaggedUnread), null);
// 以前の形式（キー → 署名の文字列）は既読として読む。
assert.equal(rules.isUnread({ key: "n", signature: "x", change: "new" }, { n: "x" }), false);

// 並び順: 未読を先に、新しく変わったものから。
const entries = rules.feedbackEntries(store, read);
assert.equal(entries[0].key, baselineEdit.key);
assert.ok(entries.every((entry) => entry.unread));

// 失敗は保存済みの返信を消さず、1日後に再試行する。
const failed = rules.applyFailure(store, graded, "形式違い", now + 10 * DAY);
assert.equal(failed.comment, "ここを直してください。修正を確認しました");
assert.equal(rules.plan(snapshot, store, now + 10 * DAY + HOUR).filter((entry) => entry.key === failed.key).length, 0);
assert.equal(rules.plan(snapshot, store, now + 11 * DAY + HOUR).find((entry) => entry.key === failed.key)?.kind, "retry");

assert.equal(rules.uniqueMatch({ title: "コピー課題" }, [{ title: "コピー課題", resultId: "1" }, { title: "コピー課題", resultId: "2" }]), "", "ambiguous titles are not guessed");
assert.equal(rules.uniqueMatch({ title: "(K)課題　HelloJava" }, [{ title: "(K)課題 HelloJava", resultId: "7" }]), "7");
console.log("report feedback rule smoke test: ok");
