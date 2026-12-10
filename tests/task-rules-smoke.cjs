const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const context = {};
vm.createContext(context);
vm.runInContext(fs.readFileSync("rules/task-rules.js", "utf8"), context);
const rules = context.StudylogTaskRules;

const unnecessary = { classId: "1", directoryId: "10", title: "課題27 SSL 提出先", kind: "課題", status: "未完了", href: "/lms/class/1/10/" };
const similar = { classId: "1", directoryId: "11", title: "課題28 SSL 提出先", kind: "課題", status: "未完了", href: "/lms/class/1/11/" };
const otherCourse = { ...similar, classId: "2" };
const otherKind = { ...similar, kind: "クイズ" };
const preferences = { notRequired: [rules.reportKey(unnecessary)] };

assert.equal(rules.titlePattern(unnecessary.title), rules.titlePattern(similar.title));
assert.equal(rules.similarity(unnecessary, similar), 1);
assert.equal(rules.similarity(unnecessary, otherCourse), 0, "similarity must not leak to another course");
assert.equal(rules.similarity(unnecessary, otherKind), 0, "similarity must not cross task kinds");
assert.equal(rules.notRequiredMatch(similar, [unnecessary, similar], preferences).score, 1);
assert.equal(rules.notRequiredMatch(unnecessary, [unnecessary, similar], preferences), null, "a decided item is a status, not a suggestion");
for (const [status, label] of [
  ["完了 (59/100点)", "完了"],
  ["完了（6.5／10点）", "完了"],
  ["提出済 (100点)", "提出済"],
  ["提出済 (未採点)", "提出済 (未採点)"],
  ["未提出", "未提出"],
  ["", "状態なし"]
]) assert.equal(rules.statusLabel(status), label, `status label of ${status}`);
// 切り出した状態の判定が、ダッシュボードの元の式（未対応・実質完了）と全部の組み合わせで一致する。
{
  const statuses = ["未提出", "未完了", "未受験", "提出済 (未採点)", "提出済 (80点)", "完了 (6/10点)", "回答済", "", "採点待ち"];
  const digests = [undefined, { state: "normal" }, { state: "auto-complete" }, { state: "deferred" }, { state: "required" }];
  let checked = 0;
  for (const status of statuses) for (const manualOn of [false, true]) for (const notRequiredOn of [false, true]) for (const digest of digests) {
    const report = { classId: "1", directoryId: "2", kind: "課題", title: "課題", href: "/x", status };
    const key = rules.reportKey(report);
    const manual = new Set(manualOn ? [key] : []);
    const notRequired = new Set(notRequiredOn ? [key] : []);
    const portalPending = /未完了|未提出|未回答|未受験|未実施/.test(status);
    const portalDone = !portalPending && /完了|提出済|回答済|受験済/.test(status);
    const isNotRequired = portalPending && notRequiredOn;
    const autoComplete = digest?.state === "auto-complete";
    const deferred = digest?.state === "deferred";
    const oldDone = !isNotRequired && (portalDone || manualOn || autoComplete);
    const oldPending = portalPending && !manualOn && !isNotRequired && !autoComplete && !deferred;
    const state = rules.taskState(report, { manual, notRequired, digest });
    assert.ok(Object.hasOwn(rules.TASK_STATES, state), `known state ${state}`);
    assert.equal(rules.DONE_STATES.includes(state), oldDone, `done of ${status}/${manualOn}/${notRequiredOn}/${digest?.state}`);
    assert.equal(state === "pending", oldPending, `pending of ${status}/${manualOn}/${notRequiredOn}/${digest?.state}`);
    assert.equal(state === "not-required", isNotRequired);
    checked++;
  }
  assert.equal(checked, statuses.length * 2 * 2 * digests.length);
}
console.log("task rule smoke test: ok");
