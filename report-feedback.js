(() => {
  "use strict";

  // レポートへの先生の返信（評価コメント・得点）を検知する。
  // スタログには評価やコメント修正を知らせる仕組みがないため、レポートの結果ページを読み、
  // 内容を前回と比べる。利用者は開いてから10分以内に作業を終え、開く時刻も毎日違う前提なので、
  // 確認はスタログを開いた直後にまとめて行い、1件読むごとに保存して次回は続きから再開する。

  const STORE_KEY = "studylogReportFeedbackV1";
  const READ_KEY = "studylogReportFeedbackReadV1";
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;
  const RECENT_WINDOW_MS = 14 * DAY_MS;
  const RECENT_RECHECK_MS = DAY_MS;
  const OLD_RECHECK_MS = 7 * DAY_MS;
  const FAILURE_RECHECK_MS = DAY_MS;
  const VISIT_REQUEST_LIMIT = 40;
  const REQUEST_GAP_MS = 1500;
  const ITEM_LIMIT = 400;

  const array = (value) => Array.isArray(value) ? value : [];
  const timestamp = (value) => Date.parse(value || "") || 0;
  const normalize = (value) => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const squash = (value) => String(value || "").replace(/\s+/g, " ").trim();

  function reportKey(report) {
    return globalThis.StudylogTaskRules?.reportKey
      ? globalThis.StudylogTaskRules.reportKey(report)
      : [report?.classId, report?.directoryId, report?.kind, normalize(report?.title), report?.href].map((value) => String(value || "")).join("::");
  }

  function isReport(report) {
    return /レポート|課題|report/i.test(String(report?.kind || ""));
  }

  // 「提出済 (100点)」は採点済み、「提出済 (未採点)」は採点待ち。
  function gradeState(status) {
    const value = String(status || "").normalize("NFKC");
    if (!/提出済/.test(value)) return { state: "none", score: null };
    if (/未採点/.test(value)) return { state: "waiting", score: null };
    const score = value.match(/\(\s*(-?\d+(?:\.\d+)?)\s*点\s*\)/);
    return score ? { state: "graded", score: Number(score[1]) } : { state: "none", score: null };
  }

  function currentYearReports(snapshot) {
    const year = Number(snapshot?.academicYear || 0);
    return array(snapshot?.reports).filter((report) => isReport(report) && (!year || !report.academicYear || Number(report.academicYear) === year));
  }

  function gradedReports(snapshot) {
    return currentYearReports(snapshot).filter((report) => gradeState(report.status).state === "graded");
  }

  function waitingReports(snapshot) {
    return currentYearReports(snapshot).filter((report) => gradeState(report.status).state === "waiting");
  }

  // 「2026年4月7日(火) 11:42」を ISO 形式へ。スタログの日時は日本時間として読む。
  function parseJapaneseDateTime(value) {
    const match = String(value || "").normalize("NFKC").match(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*\([^)]*\))?\s*(?:(\d{1,2}):(\d{2}))?/);
    if (!match) return null;
    const [, year, month, day, hour = "0", minute = "0"] = match;
    const pad = (part) => String(part).padStart(2, "0");
    const date = new Date(`${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:00+09:00`);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }

  // 改行（<br>・段落）を残したまま本文を取り出す。
  function cellText(element) {
    if (!element) return "";
    const parts = [];
    const visit = (node) => {
      if (node.nodeType === 3) { parts.push(node.nodeValue); return; }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toLowerCase();
      if (tag === "script" || tag === "style") return;
      if (tag === "br") { parts.push("\n"); return; }
      const block = /^(p|div|li|tr|h\d)$/.test(tag);
      if (block) parts.push("\n");
      node.childNodes.forEach(visit);
      if (block) parts.push("\n");
    };
    element.childNodes.forEach(visit);
    return parts.join("").split("\n").map(squash).filter(Boolean).join("\n");
  }

  function fieldsetRows(fieldset) {
    const rows = {};
    [...fieldset.querySelectorAll("tr")].forEach((row) => {
      const label = squash(row.querySelector("th")?.textContent);
      const cell = row.querySelector("td");
      if (label && cell) rows[label] = cell;
    });
    return rows;
  }

  // 結果ページ（/lms/plugin/report/result/{ID}/）の構造:
  // .panel-body の中に提出ごとの fieldset があり、その中に評価ごとの fieldset（評価者・評価日時・評価コメント・得点）がある。
  // 構造が見つからない応答（ログイン切れなど）は null を返し、保存済みの返信を消さない。
  function parseResultDocument(doc) {
    const heading = [...(doc?.querySelectorAll?.(".panel-heading") || [])].find((element) => /レポートの評価/.test(squash(element.textContent)));
    const panel = heading?.parentElement?.querySelector(".panel-body");
    const title = squash(panel?.querySelector("h3")?.textContent);
    if (!panel || !title) return null;
    const classId = (heading.querySelector('a[href*="/lms/class/"]')?.getAttribute("href") || "").match(/\/lms\/class\/(\d+)/)?.[1] || "";
    const submissionSets = [...panel.querySelectorAll("fieldset")].filter((fieldset) => !fieldset.parentElement?.closest("fieldset"));
    const submissions = submissionSets.map((fieldset, index) => {
      const legend = squash(fieldset.querySelector(":scope > legend")?.textContent);
      const evaluations = [...fieldset.querySelectorAll("fieldset")].map((evaluation) => {
        const rows = fieldsetRows(evaluation);
        const scoreText = squash(rows["得点"]?.textContent);
        return {
          evaluatedAt: parseJapaneseDateTime(evaluation.querySelector("legend")?.textContent),
          comment: cellText(rows["評価コメント"]),
          score: /^-?\d+(?:\.\d+)?$/.test(scoreText) ? Number(scoreText) : null
        };
      });
      return { index: Number(legend.match(/^(\d+)\./)?.[1]) || index + 1, submittedAt: parseJapaneseDateTime(legend), evaluations };
    });
    return { title, classId, submissions };
  }

  function latestEvaluation(parsed) {
    const evaluations = array(parsed?.submissions).flatMap((submission) => array(submission.evaluations).map((evaluation) => ({ ...evaluation, submissionIndex: submission.index })));
    if (!evaluations.length) return null;
    return evaluations.reduce((latest, evaluation) => timestamp(evaluation.evaluatedAt) >= timestamp(latest.evaluatedAt) ? evaluation : latest);
  }

  function hash(value) {
    let result = 0x811c9dc5;
    for (const character of String(value)) {
      result ^= character.codePointAt(0);
      result = Math.imul(result, 0x01000193) >>> 0;
    }
    return result.toString(36);
  }

  // 返信の中身だけで比べる。評価日時が修正で更新されない場合でも、本文や得点が変われば別物になる。
  function signature(parsed) {
    const evaluations = array(parsed?.submissions).map((submission) => array(submission.evaluations).map((evaluation) => [evaluation.evaluatedAt || "", evaluation.comment || "", evaluation.score ?? ""]));
    return hash(JSON.stringify(evaluations));
  }

  // 科目の成績一覧（glexa_ajax_class_grade_list）から、レポート名と結果ページIDを読む。
  function parseGradeList(doc) {
    return [...(doc?.querySelectorAll?.('a[href*="/plugin/report/result/"]') || [])].map((link) => ({
      title: squash(link.textContent),
      resultId: (link.getAttribute("href") || "").match(/\/plugin\/report\/result\/(\d+)/)?.[1] || ""
    })).filter((row) => row.title && row.resultId);
  }

  // 授業回の教材一覧（glexa_ajax_class_content_list）から読む。成績一覧で同名のレポートが複数ある場合に使う。
  function parseContentList(doc) {
    return [...(doc?.querySelectorAll?.('a[href*="/plugin/report/result/"]') || [])].map((link) => {
      const row = link.closest("tr");
      const titleRow = row?.classList?.contains("toggle-area") ? row.previousElementSibling : row;
      return {
        title: squash(titleRow?.querySelector("b")?.textContent || titleRow?.querySelector("a")?.textContent),
        resultId: (link.getAttribute("href") || "").match(/\/plugin\/report\/result\/(\d+)/)?.[1] || ""
      };
    }).filter((row) => row.title && row.resultId);
  }

  function uniqueMatch(report, rows) {
    const wanted = normalize(report?.title);
    const matches = [...new Set(array(rows).filter((row) => normalize(row.title) === wanted).map((row) => row.resultId))];
    return matches.length === 1 ? matches[0] : "";
  }

  function emptyStore(now = Date.now(), snapshot = null) {
    return {
      version: 1,
      initializedAt: new Date(now).toISOString(),
      // 初回の時点で採点済みだったものは、最初に読んだ返信を既読として扱う。
      baselineKeys: gradedReports(snapshot).map(reportKey),
      items: {},
      lastVisit: null
    };
  }

  function normalizeStore(store) {
    if (!store || store.version !== 1 || typeof store.items !== "object" || !store.items) return null;
    return { ...store, baselineKeys: array(store.baselineKeys), items: { ...store.items } };
  }

  function dueKind(report, item, now) {
    const status = String(report.status || "");
    if (!item?.checkedAt || item.status !== status) return "new";
    const checkedAt = timestamp(item.checkedAt);
    if (item.error) return now - checkedAt >= FAILURE_RECHECK_MS ? "retry" : null;
    const evaluatedAt = timestamp(item.evaluatedAt);
    const recent = evaluatedAt && now - evaluatedAt <= RECENT_WINDOW_MS;
    if (recent) return now - checkedAt >= RECENT_RECHECK_MS ? "recent" : null;
    return now - checkedAt >= OLD_RECHECK_MS ? "old" : null;
  }

  // 読む順番: 新しい採点 → 評価から14日以内 → 失敗の再試行 → それより前。同じ区分は前回読んだのが古い順。
  function plan(snapshot, store, now = Date.now()) {
    const order = { new: 0, recent: 1, retry: 2, old: 3 };
    return gradedReports(snapshot)
      .map((report) => {
        const key = reportKey(report);
        const item = store?.items?.[key];
        const kind = dueKind(report, item, now);
        return kind ? { key, report, kind, checkedAt: timestamp(item?.checkedAt) } : null;
      })
      .filter(Boolean)
      .sort((a, b) => order[a.kind] - order[b.kind] || a.checkedAt - b.checkedAt);
  }

  function applyResult(store, report, parsed, now = Date.now(), resultId = "") {
    const key = reportKey(report);
    const previous = store.items[key];
    const nextSignature = signature(parsed);
    const latest = latestEvaluation(parsed);
    const checkedAt = new Date(now).toISOString();
    const base = {
      key,
      classId: String(report.classId || parsed.classId || ""),
      directoryId: String(report.directoryId || ""),
      title: report.title || parsed.title,
      href: report.href || "",
      resultId: String(resultId || previous?.resultId || ""),
      status: String(report.status || ""),
      score: latest?.score ?? gradeState(report.status).score,
      comment: latest?.comment || "",
      evaluatedAt: latest?.evaluatedAt || null,
      submissionCount: array(parsed.submissions).length,
      submissionIndex: latest?.submissionIndex || null,
      signature: nextSignature,
      checkedAt,
      error: null
    };
    if (!previous?.signature) {
      const baseline = store.baselineKeys.includes(key);
      store.items[key] = { ...base, firstSeenAt: checkedAt, changedAt: baseline ? null : checkedAt, change: baseline ? "baseline" : "new", baselineSignature: baseline ? nextSignature : null };
    } else if (previous.signature !== nextSignature) {
      store.items[key] = { ...previous, ...base, changedAt: checkedAt, change: "updated", previousComment: previous.comment || "" };
    } else {
      store.items[key] = { ...previous, ...base };
    }
    trimStore(store);
    return store.items[key];
  }

  function applyFailure(store, report, message, now = Date.now()) {
    const key = reportKey(report);
    const previous = store.items[key] || { key, classId: String(report.classId || ""), directoryId: String(report.directoryId || ""), title: report.title, href: report.href || "" };
    // 失敗しても保存済みの返信は残す。1日後か、次に状態が変わったときに読み直す。
    store.items[key] = { ...previous, status: String(report.status || ""), checkedAt: new Date(now).toISOString(), error: String(message || "読み取れませんでした") };
    return store.items[key];
  }

  function trimStore(store) {
    const entries = Object.entries(store.items);
    if (entries.length <= ITEM_LIMIT) return;
    entries.sort(([, a], [, b]) => timestamp(b.checkedAt) - timestamp(a.checkedAt));
    store.items = Object.fromEntries(entries.slice(0, ITEM_LIMIT));
  }

  // 既読・未読は利用者がチェックで決める。チェックは「その時点の返信の中身」に対して付くので、
  // あとでコメントや得点が変わると記録は外れ、自動の判定（新着・コメント更新は未読）に戻る。
  // 古い形式（キー → 既読にした中身の署名の文字列）もそのまま既読として読む。
  function readFlag(item, readMap = {}) {
    const value = readMap?.[item?.key];
    const flag = typeof value === "string" ? { state: "read", signature: value } : value;
    return flag && flag.signature === item.signature && (flag.state === "read" || flag.state === "unread") ? flag.state : null;
  }

  function isUnread(item, readMap = {}) {
    if (!item?.signature) return false;
    const flag = readFlag(item, readMap);
    if (flag) return flag === "unread";
    // 初回の取得時からあって中身が変わっていない返信は、何もしなければ既読として扱う。
    return !(item.change === "baseline" && item.signature === item.baselineSignature);
  }

  function setReadState(readMap, items, state) {
    const next = { ...(readMap || {}) };
    array(items).forEach((item) => { if (item?.key && item.signature) next[item.key] = { state: state === "unread" ? "unread" : "read", signature: item.signature }; });
    return next;
  }

  // ダッシュボード表示用。新しく変わったものから並べる。
  function feedbackEntries(store, readMap = {}) {
    return Object.values(store?.items || {})
      .filter((item) => item?.signature)
      .map((item) => ({ ...item, unread: isUnread(item, readMap) }))
      .sort((a, b) => Number(b.unread) - Number(a.unread)
        || timestamp(b.changedAt || b.evaluatedAt) - timestamp(a.changedAt || a.evaluatedAt)
        || timestamp(b.evaluatedAt) - timestamp(a.evaluatedAt));
  }

  function markRead(readMap, items) {
    return setReadState(readMap, items, "read");
  }

  function markUnread(readMap, items) {
    return setReadState(readMap, items, "unread");
  }

  const rules = {
    STORE_KEY,
    READ_KEY,
    VISIT_REQUEST_LIMIT,
    REQUEST_GAP_MS,
    gradeState,
    gradedReports,
    waitingReports,
    parseJapaneseDateTime,
    parseResultDocument,
    latestEvaluation,
    signature,
    parseGradeList,
    parseContentList,
    uniqueMatch,
    emptyStore,
    normalizeStore,
    plan,
    applyResult,
    applyFailure,
    readFlag,
    isUnread,
    feedbackEntries,
    markRead,
    markUnread
  };

  // ここから下はスタログのページ内（content script）でだけ使う。
  function createRunner({ fetchText, fetchAjaxHtml, storage = globalThis.chrome?.storage?.local, parse = (html) => new DOMParser().parseFromString(html, "text/html"), sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = () => Date.now(), onProgress = () => {} }) {
    async function loadStore(snapshot) {
      const stored = (await storage.get(STORE_KEY))[STORE_KEY];
      return normalizeStore(stored) || emptyStore(now(), snapshot);
    }

    async function saveStore(store) {
      await storage.set({ [STORE_KEY]: store });
    }

    async function hasWork(snapshot) {
      if (!gradedReports(snapshot).length) return false;
      const stored = normalizeStore((await storage.get(STORE_KEY))[STORE_KEY]);
      return !stored || plan(snapshot, stored, now()).length > 0;
    }

    // ログインが切れていると、どのURLでも200でログイン画面の枠（フォームは後から読み込む）が返る。
    function looksLoggedOut(html) {
      const value = String(html || "");
      return /id=["']?div-login-form|class=["'][^"']*\bpanel-login\b|name=["']?(?:login_id|password)\b/i.test(value) && !/レポートの評価/.test(value);
    }

    // 1回の訪問ぶんの確認。読み終えたものから保存するので、途中でタブを閉じても次回は続きから読む。
    async function runVisit(snapshot) {
      const store = await loadStore(snapshot);
      const queue = plan(snapshot, store, now());
      const summary = { planned: queue.length, read: 0, requests: 0, changed: 0, stoppedBy: null };
      if (!queue.length) {
        if (!store.lastVisit) { store.lastVisit = { at: new Date(now()).toISOString(), ...summary }; await saveStore(store); }
        return summary;
      }
      const gradeRowsByClass = new Map();
      const contentRowsByDirectory = new Map();
      const request = async (task) => {
        if (summary.requests >= VISIT_REQUEST_LIMIT) throw Object.assign(new Error("limit"), { limit: true });
        if (summary.requests > 0) await sleep(REQUEST_GAP_MS);
        summary.requests += 1;
        return task();
      };

      const resolveResultId = async (report, item) => {
        if (item?.resultId) return item.resultId;
        const classId = String(report.classId || "");
        if (!gradeRowsByClass.has(classId)) {
          const html = await request(() => fetchAjaxHtml("glexa_ajax_class_grade_list", { class_id: classId }));
          if (looksLoggedOut(html)) throw Object.assign(new Error("ログインが切れています"), { loggedOut: true });
          gradeRowsByClass.set(classId, parseGradeList(parse(html)));
        }
        const fromGrades = uniqueMatch(report, gradeRowsByClass.get(classId));
        if (fromGrades) return fromGrades;
        const directoryKey = `${classId}:${report.directoryId || ""}`;
        if (!report.directoryId) return "";
        if (!contentRowsByDirectory.has(directoryKey)) {
          const html = await request(() => fetchAjaxHtml("glexa_ajax_class_content_list", { class_id: classId, directory_id: String(report.directoryId), view_type: "1" }));
          contentRowsByDirectory.set(directoryKey, parseContentList(parse(html)));
        }
        return uniqueMatch(report, contentRowsByDirectory.get(directoryKey));
      };

      try {
        for (const entry of queue) {
          const item = store.items[entry.key];
          onProgress({ ...summary, current: entry.report.title });
          const resultId = await resolveResultId(entry.report, item);
          if (!resultId) {
            applyFailure(store, entry.report, "結果ページを特定できませんでした", now());
            await saveStore(store);
            continue;
          }
          if (!item?.resultId) {
            // 上限で止まっても、調べたIDは次回に使う。checkedAt は付けないので次回も最優先で読む。
            store.items[entry.key] = { ...(item || { key: entry.key, title: entry.report.title, classId: String(entry.report.classId || "") }), resultId };
            await saveStore(store);
          }
          const html = await request(() => fetchText(`/lms/plugin/report/result/${encodeURIComponent(resultId)}/`));
          const parsed = parseResultDocument(parse(html));
          if (!parsed) {
            if (looksLoggedOut(html)) throw Object.assign(new Error("ログインが切れています"), { loggedOut: true });
            applyFailure(store, { ...entry.report }, "結果ページの形式を確認できませんでした", now());
            store.items[entry.key].resultId = resultId;
          } else {
            const before = store.items[entry.key]?.signature;
            const saved = applyResult(store, entry.report, parsed, now(), resultId);
            if (saved.signature !== before && saved.change !== "baseline") summary.changed += 1;
            summary.read += 1;
          }
          await saveStore(store);
        }
      } catch (error) {
        if (error.limit) summary.stoppedBy = "limit";
        else if (error.loggedOut) summary.stoppedBy = "logged-out";
        else summary.stoppedBy = "error";
        summary.error = error.limit ? undefined : error.message;
      }
      store.lastVisit = { at: new Date(now()).toISOString(), ...summary, remaining: plan(snapshot, store, now()).length };
      await saveStore(store);
      return summary;
    }

    // 利用者が結果ページを開いたときは、表示中の内容をそのまま保存する（追加の通信なし）。
    async function captureResultPage(doc, path, snapshot) {
      const resultId = String(path || "").match(/\/lms\/plugin\/report\/result\/(\d+)/)?.[1];
      const parsed = resultId ? parseResultDocument(doc) : null;
      if (!parsed) return null;
      const store = await loadStore(snapshot);
      const candidates = gradedReports(snapshot).filter((report) => !parsed.classId || String(report.classId) === parsed.classId);
      const report = candidates.find((candidate) => store.items[reportKey(candidate)]?.resultId === resultId)
        || (() => {
          const wanted = normalize(parsed.title);
          const matches = candidates.filter((candidate) => normalize(candidate.title) === wanted);
          return matches.length === 1 ? matches[0] : null;
        })();
      if (!report) return null;
      const saved = applyResult(store, report, parsed, now(), resultId);
      await saveStore(store);
      return saved;
    }

    return { hasWork, runVisit, captureResultPage };
  }

  globalThis.StudylogReportFeedback = Object.freeze({ ...rules, createRunner });
})();
