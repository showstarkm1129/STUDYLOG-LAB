(() => {
  "use strict";

  const MATCH_THRESHOLD = 0.72;
  const array = (value) => Array.isArray(value) ? value : [];
  const normalize = (value) => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

  function reportKey(report) {
    return [report?.classId, report?.directoryId, report?.kind, normalize(report?.title), report?.href]
      .map((value) => String(value || ""))
      .join("::");
  }

  function titlePattern(value) {
    return normalize(value)
      .replace(/20\d{2}\s*[年/.\-]\s*\d{1,2}\s*[月/.\-]\s*\d{1,2}\s*日?/g, " #date ")
      .replace(/(?:第\s*)?\d+(?:\.\d+)?\s*(?:回|週|章|限|日|問|点)?/g, " # ")
      .replace(/[\s_\-‐‑‒–—―・:：/\\()[\]{}「」『』【】（）]+/g, " ")
      .trim();
  }

  // 絞り込みに使う状態名。「完了 (59/100点)」「提出済 (80点)」の点数は落とし、「提出済 (未採点)」の区別は残す。
  function statusLabel(status) {
    return String(status || "")
      .normalize("NFKC")
      .replace(/\(\s*-?\d+(?:\.\d+)?(?:\s*\/\s*\d+(?:\.\d+)?)?\s*点\s*\)/g, "")
      .replace(/\s+/g, " ")
      .trim() || "状態なし";
  }

  function comparableKind(value) {
    const normalized = normalize(value);
    if (/課題|レポート|report/.test(normalized)) return "report";
    if (/クイズ|テスト|試験|quiz|test/.test(normalized)) return "test";
    return normalized;
  }

  function bigrams(value) {
    const compact = value.replace(/\s+/g, "");
    if (compact.length < 2) return compact ? [compact] : [];
    return Array.from({ length: compact.length - 1 }, (_, index) => compact.slice(index, index + 2));
  }

  function diceSimilarity(left, right) {
    const leftParts = bigrams(left);
    const rightParts = bigrams(right);
    if (!leftParts.length || !rightParts.length) return 0;
    const available = new Map();
    rightParts.forEach((part) => available.set(part, (available.get(part) || 0) + 1));
    let intersection = 0;
    leftParts.forEach((part) => {
      const count = available.get(part) || 0;
      if (!count) return;
      intersection += 1;
      available.set(part, count - 1);
    });
    return (2 * intersection) / (leftParts.length + rightParts.length);
  }

  function similarity(left, right) {
    if (String(left?.classId || "") !== String(right?.classId || "")) return 0;
    if (comparableKind(left?.kind) !== comparableKind(right?.kind)) return 0;
    const leftPattern = titlePattern(left?.title);
    const rightPattern = titlePattern(right?.title);
    if (!leftPattern || !rightPattern) return 0;
    if (leftPattern === rightPattern) return 1;
    return diceSimilarity(leftPattern, rightPattern);
  }

  function isSimilar(left, right) {
    return similarity(left, right) >= MATCH_THRESHOLD;
  }

  function notRequiredSet(preferences) {
    return new Set(array(preferences?.notRequired));
  }

  function isNotRequired(report, preferences) {
    return notRequiredSet(preferences).has(reportKey(report));
  }

  function notRequiredMatch(report, reports, preferences) {
    const key = reportKey(report);
    const notRequired = notRequiredSet(preferences);
    if (notRequired.has(key)) return null;
    let best = null;
    array(reports).forEach((candidate) => {
      if (!notRequired.has(reportKey(candidate))) return;
      if (candidate?.status && !/未完了|未提出|未回答|未受験|未実施/.test(candidate.status)) return;
      const score = similarity(report, candidate);
      if (score < MATCH_THRESHOLD || score <= (best?.score || 0)) return;
      best = {
        score,
        reference: candidate,
        reason: score === 1
          ? `同じ科目・種別の「${candidate.title || "名称なし"}」と同じ名称パターン`
          : `同じ科目・種別の「${candidate.title || "名称なし"}」と類似`
      };
    });
    return best;
  }

  // スタログ上の状態だけで見た未対応・完了。
  const isPortalPending = (report) => /未完了|未提出|未回答|未受験|未実施/.test(report?.status || "");
  const isPortalDone = (report) => !isPortalPending(report) && /完了|提出済|回答済|受験済/.test(report?.status || "");

  // ダッシュボードと同じ判定で、課題1件の状態を1つに決める。
  // manual・notRequired は手動完了・対応不要のキーの Set、digest は StudylogDigestRules.resolution の結果。
  const TASK_STATES = Object.freeze({
    "not-required": "対応不要",
    done: "完了",
    "manual-complete": "手動完了",
    "digest-complete": "完了（ダイジェストで自動）",
    deferred: "保留（ダイジェストの結果待ち）",
    pending: "未対応",
    other: "その他"
  });
  function taskState(report, { manual, notRequired, digest } = {}) {
    const key = reportKey(report);
    const pending = isPortalPending(report);
    if (pending && notRequired?.has(key)) return "not-required";
    if (isPortalDone(report)) return "done";
    if (manual?.has(key)) return "manual-complete";
    if (digest?.state === "auto-complete") return "digest-complete";
    if (digest?.state === "deferred") return "deferred";
    return pending ? "pending" : "other";
  }
  const DONE_STATES = Object.freeze(["done", "manual-complete", "digest-complete"]);

  globalThis.StudylogTaskRules = Object.freeze({
    isPortalPending,
    isPortalDone,
    TASK_STATES,
    DONE_STATES,
    taskState,
    normalize,
    reportKey,
    titlePattern,
    statusLabel,
    similarity,
    isSimilar,
    isNotRequired,
    notRequiredMatch
  });
})();
