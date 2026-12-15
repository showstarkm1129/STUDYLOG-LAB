(() => {
  "use strict";

  const SNAPSHOT_KEY = "studylogBridgeSnapshotV1";
  const PREFS_KEY = "studylogDashboardPreferencesV1";
  const AUTO_COLLECT_STATE_KEY = "studylogBridgeAutoCollectV1";
  const PORTAL_ORIGIN = "https://portal.iwasaki.ac.jp";
  // 課題ページの項目のうち、日付別・科目別の区切りを持つもの。授業回は最初から科目別にする。
  const TASK_GROUPED_TABS = Object.freeze(["lessons", "pending", "manual", "not-required"]);
  const TASK_TAB_DEFAULT_GROUPS = Object.freeze({ lessons: "course", pending: "date", manual: "date", "not-required": "date" });
  const BUILTIN_PAGES = StudylogDashboardLayout.BUILTIN_PAGES;
  const SIZE_SPECS = StudylogDashboardLayout.SIZE_SPECS;
  const DASHBOARD_ICONS = StudylogDashboardIcons.ICONS;
  // Keep these home widgets reversible, but do not mount them while the home
  // screen is focused on the next action.
  const SHOW_HOME_INSIGHTS = false;
  const DAY = 86_400_000;
  const COURSE_COLORS = ["#3157d5", "#ef6b4d", "#23865f", "#7758c9", "#c18a18", "#cb4f82", "#2787a8"];
  const PERIOD_TIMES = StudylogAttendanceWatchRules.periodTimes;
  const QuizSettings = globalThis.StudylogQuizSettingsRules;
  const FEATURE_HELP = Object.freeze({
    "today-brief": { name: "今日のブリーフ", description: "今日の時間割にある科目だけを対象に、未完了の数・整理率・手動完了の数をまとめます。まず今日やることの量をつかむための入口です。中サイズでは、未完了が多い科目を並べ、押すと科目の詳細が開きます。" },
    "next-course": { name: "次の科目", description: "現在時刻と収集済みの時間割から、次に始まる科目を表示します。同じ科目が連続する場合はひとまとまりとして扱い、次の別科目を案内します。中サイズでは、そのあとの授業も2件まで並べます。" },
    "next-candidates": { name: "次に確認する候補", description: "今日の科目にある未対応の項目を、今日・最近過ぎたもの・近い日付の順に最大3件表示します。日付は実施日を使い、実施日が無い項目は授業日を使います。大サイズでは8件まで表示し、今日の科目だけで足りないときは「ほかの科目の未対応」で埋めます。" },
    "completion-ring": { name: "課題の整理率リング", description: "選択した今日の科目にある課題のうち、スタログで完了したもの・Dで60%以上のもの・手動完了を整理済みとして集計します。「対応不要」は分母から除きます。カードの幅に余裕があるときは、完了の内訳（スタログ上・D判定で補講・手動）も並べます。" },
    "attendance-alert": { name: "出席アラート", description: "出席と公欠を出席扱いとして全科目の割合をまとめ、欠席できる余裕が2回以下の科目数も示します。中サイズでは余裕の少ない3科目を並べ、押すと科目の詳細が開きます。必要出席数は総授業数の75%を生徒に有利な整数へ切り捨てます。" },
    "lesson-overview": { name: "授業回ごとの状況", description: "未対応などで絞り込まず、取得済みの授業回を並べ、各回の課題とスタログ上の状態を表示します。最初は科目別に区切ります。「資料を保存」でその回の配布物をすべて選んだ保存画面が開きます。複数の回にチェックを入れて「選択した回の資料を保存」を押すと、まとめて保存できます。" },
    "pending-inbox": { name: "未完了インボックス", description: "スタログで未対応の課題やテストを一か所に集めた一覧です。日付別・科目別に区切り、昇順・降順や科目・種類・状態で絞り込めます。チェックで手動完了にでき、不要な項目は「対応不要」にして一覧と整理率から外せます。" },
    "absence-safety": { name: "欠席セーフティ残量", description: "各科目で今後あと何回休めるかを示します。必要出席数は総授業数の75%を切り捨て、公欠は出席扱い、休講は授業数に含めない前提です。" },
    "absence-simulator": { name: "欠席シミュレーター", description: "科目と今後休む回数を選ぶと、残りをすべて出席した場合の最終的な出席扱い率と、端数を生徒に有利にした必要出席数を満たすかを試算します。実際の出席記録は変更しません。" },
    "course-file": { name: "科目カルテ", description: "科目ごとの出席扱い率・欠席余裕・未整理の課題・授業回をまとめて確認できます。科目カードを押すと詳しい内容が開きます。" },
    "report-feedback": { name: "先生からの返信", description: "提出したレポートに付いた評価コメントと得点をまとめます。スタログを開いたときに自動で確認し、新しく採点されたものはすぐ、コメントの修正は評価から14日以内なら1日ごと、それより前は1週間ごとに読み直して見つけます。既読はこの拡張機能の中だけで記録し、スタログの状態は変えません。" },
    "data-quality": { name: "データ品質", description: "科目名、出席状況、授業日など、必要なデータがどこまで取得できているかを確認します。不足がある場合は、どの機能の表示や計算に影響するかも示します。" }
  });

  // null means that every current and future course participates. An empty array
  // is intentional: the user chose to exclude every course from this metric.
  const defaultPreferences = {
    manualCompleted: [],
    notRequired: [],
    completionIncludedCourseIds: null,
    customPages: [],
    pageOrder: BUILTIN_PAGES.map((page) => page.id),
    lastPageId: "home",
    startPageId: "home",
    showPortalScheduleMemo: false,
    quizFeatures: { ...QuizSettings.DEFAULT_QUIZ_FEATURES },
    taskView: { groups: { ...TASK_TAB_DEFAULT_GROUPS }, orders: {}, course: "", kind: "", status: "", collapsed: {} },
    attendanceWatch: {
      enabled: false,
      mode: "entry",
      notifyWhileViewing: false,
      channels: { desktop: true, sound: true, slack: false, discord: false },
      slack: null,
      slackClientId: "",
      slackWebhookUrl: "",
      discord: null,
      discordWebhookUrl: "",
      snoozedUntil: 0
    }
  };
  const state = {
    snapshot: null,
    prefs: { ...defaultPreferences },
    view: "home",
    taskFilter: "pending",
    lessonSelection: new Set(),
    kept: new Map(),
    keptScope: "",
    review: null,
    showArchivedAttendance: false,
    showArchivedCourses: false,
    simulatorCourseId: null,
    simulatorAbsences: 0,
    pageManageMode: false,
    layoutEditMode: false,
    feedbackStore: null,
    feedbackRead: {}
  };
  let activeFeatureInfoButton = null;
  let draggedPageId = null;
  const NAV_EDIT_ICON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.7l2.5 2.5L5.6 12.9 2.5 13.5l.6-3.1z"/><path d="M9.3 4.2l2.5 2.5"/></svg>`;
  const NAV_DELETE_ICON = `<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4.5h11"/><path d="M6.5 4.5V2.8h3v1.7"/><path d="M4 4.5l.7 8.7h6.6l.7-8.7"/><path d="M6.8 7v4M9.2 7v4"/></svg>`;
  let draggedCardIndex = null;
  let draggedCardOffset = { x: 0, y: 0 };
  let cardDropPreview = null;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const array = (value) => Array.isArray(value) ? value : [];
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const esc = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
  const normalize = (value) => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const sum = (items, getter = (item) => item) => items.reduce((total, item) => total + (Number(getter(item)) || 0), 0);
  const pad = (value) => String(value).padStart(2, "0");
  const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

  async function storageGet(keys) {
    if (globalThis.chrome?.storage?.local) return chrome.storage.local.get(keys);
    return Object.fromEntries(keys.map((key) => {
      try { return [key, JSON.parse(localStorage.getItem(key))]; }
      catch { return [key, null]; }
    }));
  }

  async function storageSet(values) {
    if (globalThis.chrome?.storage?.local) return chrome.storage.local.set(values);
    Object.entries(values).forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value)));
  }

  function normalizePreferences(storedPreferences = {}) {
    const normalized = StudylogDashboardLayout.normalizePreferences({ ...defaultPreferences, ...storedPreferences }, cardDefinitions());
    return {
      ...defaultPreferences,
      ...normalized,
      showPortalScheduleMemo: normalized.showPortalScheduleMemo === true,
      quizFeatures: QuizSettings.normalizeQuizFeatures(normalized.quizFeatures),
      manualCompleted: array(normalized.manualCompleted),
      notRequired: array(normalized.notRequired),
      notRequiredExcluded: array(normalized.notRequiredExcluded),
      notRequiredSkipped: array(normalized.notRequiredSkipped),
      completionIncludedCourseIds: Array.isArray(normalized.completionIncludedCourseIds)
        ? normalized.completionIncludedCourseIds.map(String)
        : null,
      taskView: normalizeTaskView(normalized.taskView),
      attendanceWatch: normalizeAttendanceWatch(normalized.attendanceWatch)
    };
  }

  // 科目・種類・状態の絞り込みは課題ページの全項目で共通にする。区切り方と並び順は項目ごとに覚える。
  // 以前の group / order（全項目で共通だった値）は、授業回以外の項目の初期値として引き継ぐ。
  function normalizeTaskView(stored = {}) {
    const collapsed = stored?.collapsed && typeof stored.collapsed === "object"
      ? Object.fromEntries(Object.entries(stored.collapsed).filter(([, value]) => typeof value === "boolean").slice(-300))
      : {};
    const legacyGroup = stored?.group === "course" ? "course" : "date";
    const legacyOrder = stored?.order === "desc" ? "desc" : "asc";
    const groups = {};
    const orders = {};
    TASK_GROUPED_TABS.forEach((tab) => {
      const group = stored?.groups?.[tab];
      const order = stored?.orders?.[tab];
      groups[tab] = group === "course" || group === "date" ? group : stored?.group && tab !== "lessons" ? legacyGroup : TASK_TAB_DEFAULT_GROUPS[tab];
      orders[tab] = order === "desc" || order === "asc" ? order : stored?.order && tab !== "lessons" ? legacyOrder : "asc";
    });
    return {
      groups,
      orders,
      course: String(stored?.course || ""),
      kind: String(stored?.kind || ""),
      // 以前の版が保存した点数入りの値も、今の選択肢にそろえる。
      status: stored?.status ? StudylogTaskRules.statusLabel(stored.status) : "",
      collapsed
    };
  }

  function normalizeAttendanceWatch(stored = {}) {
    const channels = stored?.channels || {};
    // 連携情報が本体で、Webhook URL はそこから写す。以前の手貼りだけが残っている場合は連携情報に起こす。
    const link = StudylogSlackLinkRules.normalizeLink(stored?.slack) || StudylogSlackLinkRules.linkFromWebhookUrl(stored?.slackWebhookUrl);
    const discord = StudylogDiscordWebhookRules.normalizeLink(stored?.discord) || StudylogDiscordWebhookRules.linkFromWebhookUrl(stored?.discordWebhookUrl);
    return {
      enabled: Boolean(stored?.enabled),
      mode: stored?.mode === "screen" ? "screen" : "entry",
      notifyWhileViewing: Boolean(stored?.notifyWhileViewing),
      channels: {
        desktop: channels.desktop !== false,
        sound: channels.sound !== false,
        slack: Boolean(channels.slack) && Boolean(link),
        discord: Boolean(channels.discord) && Boolean(discord)
      },
      slack: link,
      // Client ID は秘密ではないため、次に連携し直す時のために残す。Client Secret は保存しない。
      slackClientId: StudylogSlackLinkRules.normalizeClientId(stored?.slackClientId),
      slackWebhookUrl: link ? link.webhookUrl : "",
      discord,
      discordWebhookUrl: discord ? discord.webhookUrl : "",
      snoozedUntil: Number(stored?.snoozedUntil || 0)
    };
  }

  async function savePreferences({ rerender = false } = {}) {
    state.prefs = normalizePreferences(state.prefs);
    await storageSet({ [PREFS_KEY]: state.prefs });
    if (rerender) render();
  }

  function customPage(pageId = state.view) {
    return state.prefs.customPages.find((page) => page.id === pageId) || null;
  }

  function pageMetadata(pageId) {
    return BUILTIN_PAGES.find((page) => page.id === pageId) || customPage(pageId);
  }

  function pageExists(pageId) {
    return Boolean(pageMetadata(pageId));
  }

  function dashboardIcon(value) {
    return StudylogDashboardIcons.resolve(value);
  }

  function iconGlyph(value) {
    return dashboardIcon(value).glyph;
  }

  function renderPageIconPicker(selectedValue) {
    const selected = dashboardIcon(selectedValue);
    $("#page-settings-icon").value = selected.id;
    $("#page-icon-picker").innerHTML = DASHBOARD_ICONS.map((icon) => `<button class="icon-choice${icon.id === selected.id ? " is-selected" : ""}" data-icon-choice="${esc(icon.id)}" type="button" role="radio" aria-checked="${icon.id === selected.id}" aria-label="${esc(icon.label)}" title="${esc(icon.label)}"><span aria-hidden="true">${esc(icon.glyph)}</span></button>`).join("");
  }

  function dashboardNow() {
    const override = location.hostname === "127.0.0.1" ? new URLSearchParams(location.search).get("now") : null;
    // 検証用の時刻は、時差の指定が無ければ日本時間として読む。
    const parsed = override ? new Date(/T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(override) ? `${override}+09:00` : override) : null;
    return parsed && !Number.isNaN(parsed.valueOf()) ? parsed : new Date();
  }

  // 今日・今の分は学校（日本時間）で決める。端末のタイムゾーンが日本以外でも、時間割の日付・時限とずらさない。
  function schoolClock(now = dashboardNow()) {
    return StudylogDateRules.schoolParts(now);
  }

  // 学校の今日を、端末の0時の Date で表す。parseDate の暦の日付と日数を比べるため。
  function schoolTodayStart(now = dashboardNow()) {
    return new Date(`${schoolClock(now).date}T00:00:00`);
  }

  const JAPAN_TIME = { timeZone: "Asia/Tokyo" };
  // 時差つきの時刻（取得日時など）かどうか。暦の日付・時差の無い時刻は端末の時刻のまま表示する。
  const isInstantText = (value) => typeof value === "string" && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(value);

  function parseDate(value, fallbackYear) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : new Date(value);
    const source = String(value).normalize("NFKC");
    if (/^20\d{2}-\d{2}-\d{2}(?:$|[T\s])/.test(source)) {
      if (!StudylogDateRules.validIsoDate(source.slice(0, 10))) return null;
      const direct = new Date(source.length === 10 ? `${source}T00:00:00` : source);
      return Number.isNaN(direct.valueOf()) ? null : direct;
    }
    const date = StudylogDateRules.fromText(source, { academicYear: Number(fallbackYear || state.snapshot?.academicYear || currentAcademicYear()) });
    if (!date) return null;
    const time = source.match(/(?:T|\s)(\d{1,2})[:時](\d{1,2})(?:分)?/);
    if (time && (Number(time[1]) > 23 || Number(time[2]) > 59)) return null;
    return new Date(`${date}T${time ? `${String(time[1]).padStart(2, "0")}:${String(time[2]).padStart(2, "0")}` : "00:00"}:00`);
  }

  const DATE_FORMATS = {
    short: new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", weekday: "short" }),
    long: new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric", weekday: "short" })
  };

  function formatDate(value, long = false) {
    const date = parseDate(value);
    if (!date) return "日付なし";
    return DATE_FORMATS[long ? "long" : "short"].format(date);
  }

  function formatDateTime(value) {
    const date = parseDate(value);
    return date ? new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", ...(isInstantText(value) ? JAPAN_TIME : {}) }).format(date) : "未取得";
  }

  function relativeDate(value) {
    const date = parseDate(value);
    if (!date) return "日付なし";
    const today = schoolTodayStart();
    date.setHours(0, 0, 0, 0);
    const days = Math.round((date - today) / DAY);
    if (days === 0) return "今日";
    if (days === 1) return "明日";
    if (days === -1) return "昨日";
    return days > 0 ? `${days}日後` : `${Math.abs(days)}日前`;
  }

  function snapshotReady() {
    return Boolean(state.snapshot && (array(state.snapshot.courses).length || array(state.snapshot.reports).length || state.snapshot.collectedAt));
  }

  function isPortalPending(report) { return StudylogTaskRules.isPortalPending(report); }
  function isWaiting(report) { return /未採点|採点待/.test(report?.status || ""); }
  function isPortalDone(report) { return StudylogTaskRules.isPortalDone(report); }

  // 集計の使い回し。課題1件ごとに全課題を見直すと件数の2乗で重くなるため、
  // 元データ（snapshot・手動完了・対応不要の配列）と日付が変わるまで、表や集計結果を保持する。
  const memo = { snapshot: undefined, manual: undefined, notRequired: undefined, day: undefined, minute: undefined, values: new Map() };

  function memoDay() {
    const minute = Math.floor(Date.now() / 60000);
    if (memo.minute !== minute) {
      memo.minute = minute;
      memo.day = schoolTodayStart().getTime();
    }
    return memo.day;
  }

  function cached(name, compute) {
    const snapshot = state.snapshot;
    const manual = state.prefs.manualCompleted;
    const notRequired = state.prefs.notRequired;
    const day = memoDay();
    if (memo.snapshot !== snapshot || memo.manual !== manual || memo.notRequired !== notRequired || memo.values.day !== day) {
      memo.snapshot = snapshot;
      memo.manual = manual;
      memo.notRequired = notRequired;
      memo.values = new Map();
      memo.values.day = day;
    }
    if (!memo.values.has(name)) memo.values.set(name, compute());
    return memo.values.get(name);
  }

  const reportKeys = new WeakMap();
  function reportKey(report) {
    if (!report || typeof report !== "object") return StudylogTaskRules.reportKey(report);
    let key = reportKeys.get(report);
    if (key === undefined) {
      key = StudylogTaskRules.reportKey(report);
      reportKeys.set(report, key);
    }
    return key;
  }

  function manualSet() { return cached("manualSet", () => new Set(state.prefs.manualCompleted)); }
  function notRequiredKeys() { return cached("notRequiredKeys", () => new Set(array(state.prefs.notRequired))); }
  function isManualComplete(report) { return manualSet().has(reportKey(report)); }
  function isNotRequired(report) { return isPortalPending(report) && notRequiredKeys().has(reportKey(report)); }
  // 類似判定の相手は「対応不要」にした課題だけなので、先に絞った一覧を渡す。
  function notRequiredMatch(report) {
    const results = cached("notRequiredMatch", () => new Map());
    const key = reportKey(report);
    if (!results.has(key)) {
      const candidates = cached("notRequiredCandidates", () => array(state.snapshot?.reports).filter((item) => notRequiredKeys().has(reportKey(item))));
      results.set(key, StudylogTaskRules.notRequiredMatch(report, candidates, state.prefs));
    }
    return results.get(key);
  }
  // ダイジェストの判定は同じ授業回の課題だけを見ればよいので、授業回ごとの一覧を渡す。
  function lessonReports(report) {
    const index = cached("lessonReports", () => {
      const map = new Map();
      array(state.snapshot?.reports).forEach((item) => {
        const id = `${String(item?.classId || "")}:${String(item?.directoryId || "")}`;
        if (!map.has(id)) map.set(id, []);
        map.get(id).push(item);
      });
      return map;
    });
    return index.get(`${String(report?.classId || "")}:${String(report?.directoryId || "")}`) || [];
  }
  function digestResolution(report) {
    const results = cached("digestResolution", () => new WeakMap());
    let result = results.get(report);
    if (!result) {
      result = StudylogDigestRules.resolution(report, lessonReports(report));
      results.set(report, result);
    }
    return result;
  }
  function isDigestAutoComplete(report) { return digestResolution(report).state === "auto-complete"; }
  function isDigestDeferred(report) { return digestResolution(report).state === "deferred"; }
  // 状態の判定は Agent 向けの書き出しと共有する（rules/task-rules.js）。
  function taskState(report) {
    const results = cached("taskState", () => new WeakMap());
    let result = results.get(report);
    if (!result) {
      result = StudylogTaskRules.taskState(report, { manual: manualSet(), notRequired: notRequiredKeys(), digest: digestResolution(report) });
      results.set(report, result);
    }
    return result;
  }
  function isEffectivelyDone(report) { return StudylogTaskRules.DONE_STATES.includes(taskState(report)); }
  function isEffectivelyPending(report) { return taskState(report) === "pending"; }
  function isCountedReport(report) { return !isDigestDeferred(report) && !isNotRequired(report); }
  function isCompletionCourseIncluded(classId) {
    const selected = state.prefs.completionIncludedCourseIds;
    return !Array.isArray(selected) || selected.includes(String(classId));
  }

  function completionStats(reports) {
    const portalDone = reports.filter(isPortalDone).length;
    const digestDone = reports.filter(isDigestAutoComplete).length;
    const manualDone = reports.filter((report) => !isPortalDone(report) && isManualComplete(report) && !isDigestAutoComplete(report)).length;
    const effectiveDone = reports.filter(isEffectivelyDone).length;
    const pending = reports.filter(isEffectivelyPending).length;
    const other = reports.length - portalDone - digestDone - manualDone - pending;
    return { portalDone, digestDone, manualDone, effectiveDone, pending, other, completion: reports.length ? Math.round(effectiveDone / reports.length * 100) : 0 };
  }

  function courseMap() {
    return cached("courseMap", () => new Map(array(state.snapshot?.courses).map((course) => [String(course.classId), course])));
  }

  function courseName(classId) {
    return courseMap().get(String(classId))?.name || `科目 ${classId || "不明"}`;
  }

  function colorForCourse(classId) {
    const hash = [...String(classId || "0")].reduce((total, character) => total + character.charCodeAt(0), 0);
    return COURSE_COLORS[hash % COURSE_COLORS.length];
  }

  function directoryMap() {
    return cached("directoryMap", () => new Map(array(state.snapshot?.directories).map((item) => [`${item.classId}:${item.directoryId}`, item])));
  }

  function reportContext(report) {
    const scheduled = parseDate(report.scheduledAt, report.academicYear);
    if (scheduled) return { date: scheduled, source: "scheduled", label: "実施日" };
    const map = directoryMap();
    const directory = map.get(`${report.classId}:${report.directoryId}`);
    const effective = StudylogDateRules.effectiveDirectoryDate(directory, map, report.academicYear || state.snapshot?.academicYear);
    const lesson = parseDate(effective || directory?.lessonDate, directory?.academicYear || report.academicYear);
    return lesson ? { date: lesson, source: "lesson", label: "授業日" } : { date: null, source: "none", label: "日付なし" };
  }

  function attendanceRate(course) {
    const attended = Number(course.attended || 0);
    const absent = Number(course.absent || 0);
    const publicAbsent = Number(course.publicAbsent || 0);
    const observed = attended + absent + publicAbsent;
    return observed ? (attended + publicAbsent) / observed : 0;
  }

  // 4月始まりの年度。1〜3月は前の年の年度になる。
  function currentAcademicYear(now = dashboardNow()) {
    return schoolClock(now).academicYear;
  }

  function academicYearOf(item) {
    return Number(item?.academicYear || state.snapshot?.academicYear || currentAcademicYear());
  }

  function absenceMargin(course) {
    return StudylogAttendanceRules.absenceMargin(course);
  }

  function courseEndDate(course) {
    const matches = [...String(course.period || "").normalize("NFKC").matchAll(/(?:(20\d{2})\s*[\/年.\-]\s*)?(\d{1,2})\s*[\/月.\-]\s*(\d{1,2})/g)];
    const last = matches.at(-1);
    if (last) {
      const month = Number(last[2]);
      const day = Number(last[3]);
      const academicYear = Number(course?.academicYear || state.snapshot?.academicYear || currentAcademicYear());
      const year = Number(last[1] || academicYear + (month <= 3 ? 1 : 0));
      const date = new Date(year, month - 1, day);
      if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return date;
    }
    const lessonDates = array(state.snapshot?.directories)
      .filter((item) => String(item.classId) === String(course.classId) && academicYearOf(item) === academicYearOf(course))
      .map((item) => parseDate(item.lessonDate, item.academicYear || course?.academicYear))
      .filter(Boolean)
      .sort((a, b) => b - a);
    return lessonDates[0] || null;
  }

  function isCourseArchived(course, now = dashboardNow()) {
    if (academicYearOf(course) < currentAcademicYear(now)) return true;
    const endDate = courseEndDate(course);
    // 終了日の翌日（日本時間）から終了扱いにする。
    return Boolean(endDate) && isoDay(endDate) < schoolClock(now).date;
  }

  // 呼び出し側が並べ替えるので、毎回新しい配列で返す。
  function courseStats() {
    return [...cached("courseStats", computeCourseStats)];
  }

  function computeCourseStats() {
    const reports = array(state.snapshot?.reports);
    const directories = array(state.snapshot?.directories);
    return array(state.snapshot?.courses).map((course) => {
      const ownReports = reports.filter((report) => String(report.classId) === String(course.classId) && academicYearOf(report) === academicYearOf(course));
      const countedReports = ownReports.filter(isCountedReport);
      const portalDone = countedReports.filter(isPortalDone).length;
      const digestDone = countedReports.filter(isDigestAutoComplete).length;
      const manualDone = countedReports.filter((report) => isPortalPending(report) && isManualComplete(report) && !isDigestAutoComplete(report)).length;
      const effectiveDone = countedReports.filter(isEffectivelyDone).length;
      const completion = countedReports.length ? effectiveDone / countedReports.length : 1;
      const attendance = attendanceRate(course);
      const hasTotalLessons = Number(course.totalLessons || 0) > 0;
      const minimumAttendanceRate = hasTotalLessons ? StudylogAttendanceRules.minimumAttendanceRate(course.totalLessons) : StudylogAttendanceRules.threshold;
      const endDate = courseEndDate(course);
      return {
        ...course,
        academicYear: academicYearOf(course),
        hasAttendance: course.attended !== undefined || course.absent !== undefined || course.publicAbsent !== undefined,
        ownReports,
        portalDone,
        digestDone,
        manualDone,
        effectiveDone,
        reportsTotal: countedReports.length,
        pending: countedReports.filter(isEffectivelyPending).length,
        completion,
        attendance,
        minimumAttendanceRate,
        margin: absenceMargin(course),
        endDate,
        archived: isCourseArchived(course),
        directories: directories.filter((item) => String(item.classId) === String(course.classId) && academicYearOf(item) === academicYearOf(course))
      };
    });
  }

  function archiveToggle(scope, archivedCount, showing) {
    if (!archivedCount) return "";
    return `<button class="secondary-button archive-toggle" data-toggle-archives="${esc(scope)}" type="button">${showing ? "アーカイブを隠す" : `アーカイブ ${archivedCount}科目を表示`}</button>`;
  }

  // 課題の日付は実施日を基準にし、実施日が無い場合は授業日で代用する（reportContext）。
  // 点数や優先度は付けず、日付と科目で区切って並べる。
  function enrichReport(report) {
    const enriched = cached("enriched", () => new WeakMap());
    if (enriched.has(report)) return enriched.get(report);
    const context = reportContext(report);
    const days = context.date ? Math.round((startOfDay(context.date) - memoDay()) / DAY) : null;
    const result = { ...report, key: reportKey(report), context, days, bucket: dateBucket(days), possibleNotRequired: notRequiredMatch(report) };
    enriched.set(report, result);
    return result;
  }

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }

  const DATE_BUCKETS = Object.freeze([
    { id: "overdue", label: "日付を過ぎた項目", short: "経過" },
    { id: "today", label: "今日", short: "今日" },
    { id: "tomorrow", label: "明日", short: "明日" },
    { id: "week", label: "7日以内", short: "7日以内" },
    { id: "later", label: "8日以降", short: "8日以降", collapsed: true },
    { id: "none", label: "日付なし", short: "日付なし" }
  ]);

  function dateBucket(days) {
    if (days === null) return "none";
    if (days < 0) return "overdue";
    if (days === 0) return "today";
    if (days === 1) return "tomorrow";
    return days <= 7 ? "week" : "later";
  }

  function daysLabel(days) {
    if (days === null) return "日付なし";
    if (days === 0) return "今日";
    return days < 0 ? `${-days}日経過` : `あと${days}日`;
  }

  function compareTitle(a, b) {
    return String(a.title || "").localeCompare(String(b.title || ""), "ja");
  }

  // 昇順は古い日付から、降順は新しい日付から。日付なしはどちらでも最後に置く。
  function compareByDate(order = "asc") {
    const direction = order === "desc" ? -1 : 1;
    return (a, b) => {
      if (!a.context.date || !b.context.date) return Number(!a.context.date) - Number(!b.context.date) || compareTitle(a, b);
      return direction * (a.context.date - b.context.date) || compareTitle(a, b);
    };
  }

  // ホームの短い一覧用。今日 → 最近過ぎたもの → 近い未来 → 日付なしの順に、今日に近いものから並べる。
  function compareByNearness(a, b) {
    const rank = (report) => report.days === null ? [3, 0] : report.days === 0 ? [0, 0] : report.days < 0 ? [1, -report.days] : [2, report.days];
    const [groupA, distanceA] = rank(a);
    const [groupB, distanceB] = rank(b);
    return groupA - groupB || distanceA - distanceB || compareTitle(a, b);
  }

  function pendingTasks() {
    return [...cached("pendingTasks", () => array(state.snapshot?.reports).filter(isEffectivelyPending).map(enrichReport).sort(compareByNearness))];
  }

  function manualTasks() {
    return array(state.snapshot?.reports).filter(isManualComplete).map(enrichReport);
  }

  function notRequiredTasks() {
    return array(state.snapshot?.reports).filter(isNotRequired).map(enrichReport);
  }

  // 手動完了・対応不要を操作した行は、押し間違いをその場で戻せるように、
  // ページ移動・タブ切り替え・再読み込みまで元の一覧に残す（state.kept: 課題のキー → 残す一覧）。
  const TASK_LISTS = Object.freeze({ pending: isEffectivelyPending, manual: isManualComplete, "not-required": isNotRequired });

  // 状態を変える前に呼び、いま載っている一覧を覚える。
  function keepInPlace(keys) {
    const targets = new Set(keys);
    array(state.snapshot?.reports).forEach((report) => {
      const key = reportKey(report);
      if (!targets.has(key) || state.kept.has(key)) return;
      const list = Object.keys(TASK_LISTS).find((name) => TASK_LISTS[name](report));
      if (list) state.kept.set(key, list);
    });
  }

  // 表示用の一覧。件数や整理率には使わない。
  function listedTasks(list) {
    return array(state.snapshot?.reports)
      .filter((report) => TASK_LISTS[list](report) || state.kept.get(reportKey(report)) === list)
      .map(enrichReport);
  }

  function listedPendingTasks() {
    return listedTasks("pending").sort(compareByNearness);
  }

  function reportLink(report) {
    const path = String(report.href || "");
    return path.startsWith("/") ? `${PORTAL_ORIGIN}${path}` : "";
  }

  function taskBadges(report) {
    const tone = report.days === null ? "none" : report.days < 0 ? "overdue" : report.days === 0 ? "today" : "upcoming";
    const possible = report.possibleNotRequired
      ? `<span class="possible-not-required-pill" title="${esc(report.possibleNotRequired.reason)}">対応不要の可能性</span>`
      : "";
    return `<span class="task-badges"><span class="kind-pill">${esc(report.kind || "項目")}</span><span class="days-pill ${tone}">${esc(daysLabel(report.days))}</span>${possible}</span>`;
  }

  function reportStatus(report) {
    const manual = isManualComplete(report);
    if (isNotRequired(report)) return `<span class="completion-state"><span class="not-required-pill">対応不要</span><small>候補・整理率から除外</small></span>`;
    const digest = digestResolution(report);
    if (digest.state === "auto-complete") return `<span class="completion-state"><span class="digest-pill">Dで補講完了</span><small>ダイジェスト ${Math.round(digest.scoreRate * 100)}%</small></span>`;
    if (digest.state === "deferred") return `<span class="completion-state"><span class="deferred-pill">補講は判定待ち</span><small>先にダイジェストを実施</small></span>`;
    if (isPortalDone(report)) return `<span class="completion-state"><span class="status-pill done">課題を実施して完了</span><small>${esc(report.status || "完了")}${manual ? " · 手動チェックあり" : ""}</small></span>`;
    if (manual) return `<span class="completion-state"><span class="manual-pill">手動で完了</span><small>スタログ: ${esc(report.status || "未完了")}</small></span>`;
    const type = isPortalPending(report) ? "pending" : isWaiting(report) ? "waiting" : "done";
    return `<span class="status-pill ${type}">${esc(report.status || "状態なし")}</span>`;
  }

  function renderTaskRows(items, { limit = Infinity, showBadges = true, lessonPick = false } = {}) {
    if (!items.length) return `<div class="empty-inline">該当する項目はありません。</div>`;
    return `<div class="task-list">${items.slice(0, limit).map((rawReport) => {
      const report = rawReport.context ? rawReport : enrichReport(rawReport);
      const manual = isManualComplete(report);
      const notRequired = isNotRequired(report);
      const portalDone = isPortalDone(report);
      const digest = digestResolution(report);
      const digestDone = digest.state === "auto-complete";
      const deferred = digest.state === "deferred";
      const locked = portalDone || digestDone || deferred || notRequired;
      const link = reportLink(report);
      const contextLabel = report.context.date ? `${report.context.label} ${formatDate(report.context.date)}` : "日付なし";
      const actionLabel = manual ? "チェックを外して未整理へ戻す" : notRequired ? "対応不要のため完了操作はできません" : digestDone ? "ダイジェスト6割以上のため完了" : deferred ? "ダイジェスト実施後に補講の要否を判定" : portalDone ? "スタログ上で完了済み" : "チェックして手動完了にする";
      const notRequiredLabel = notRequired ? "対応不要を解除" : "対応不要にする";
      const pickKey = lessonPick && report.directoryId && String(report.directoryId) !== "0" ? lessonKey(String(report.classId), report.directoryId) : "";
      const split = lessonPick ? ` data-split-row${locked && !manual ? "" : ` data-split-left="${esc(report.key)}"`}${pickKey ? ` data-split-right="${esc(pickKey)}"` : ""}` : "";
      const picked = pickKey && state.lessonSelection.has(pickKey);
      return `<div class="task-row${manual ? " is-manual" : ""}${notRequired ? " is-not-required" : ""}${lessonPick ? " has-lesson-pick" : ""}${picked ? " is-picked" : ""}"${split}>
        <button class="task-check${manual ? " is-manual" : digestDone ? " is-digest-done" : deferred ? " is-deferred" : portalDone ? " is-portal-done" : ""}" data-manual-toggle="${esc(report.key)}" type="button" aria-pressed="${manual}" aria-label="${actionLabel}" title="${actionLabel}"${locked && !manual ? " disabled" : ""}>✓</button>
        ${showBadges && !manual && !notRequired && !portalDone && !digestDone && !deferred ? taskBadges(report) : `<span class="kind-pill">${esc(report.kind || "項目")}</span>`}
        <div class="row-main"><strong>${esc(report.title || "名称なし")}</strong><span>${esc(courseName(report.classId))} · ${esc(report.kind || "項目")} · <span class="task-date${report.context.source === "lesson" ? " is-lesson-date" : ""}">${esc(contextLabel)}</span></span></div>
        ${reportStatus(report)}
        <div class="task-actions">${!portalDone && !digestDone && !deferred ? `<button class="not-required-button${notRequired ? " is-active" : ""}" data-not-required-toggle="${esc(report.key)}" type="button">${notRequiredLabel}</button>` : ""}${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">開く</a>` : ""}</div>
        ${lessonPick ? pickKey ? lessonPickControl(pickKey, `${courseName(report.classId)} ${report.title || "名称なし"}の授業回`) : `<span class="lesson-pick" aria-hidden="true"></span>` : ""}
      </div>`;
    }).join("")}</div>`;
  }

  const DOWNLOAD_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';

  // 行の右側に置く、保存する回の選択とその回の資料の保存（ダウンロードアイコン）。
  function lessonPickControl(key, label) {
    const selected = state.lessonSelection.has(key);
    return `<span class="lesson-pick"><input type="checkbox" data-lesson-select="${esc(key)}"${selected ? " checked" : ""} aria-label="${esc(label)}をまとめて保存する回に選ぶ" title="まとめて保存する回に選ぶ"><button class="lesson-download-button" data-lesson-save="${esc(key)}" type="button" aria-label="${esc(label)}の資料を保存" title="この回の資料を保存">${DOWNLOAD_ICON}</button></span>`;
  }

  function featureInfo(key) {
    const feature = FEATURE_HELP[key];
    if (!feature) return "";
    const id = `feature-info-${key}`;
    return `<span class="feature-info" data-feature-info="${esc(key)}"><button class="feature-info-button" type="button" aria-label="${esc(feature.name)}の説明" aria-describedby="${id}">i</button><span class="feature-info-popover" id="${id}" role="tooltip"><strong>${esc(feature.name)}</strong><span>${esc(feature.description)}</span></span></span>`;
  }

  function pageHeader(title, actions = "", infoKey = "") {
    return `<div class="page-header"><div><div class="feature-title-row"><h1>${esc(title)}</h1>${featureInfo(infoKey)}</div></div>${actions ? `<div class="header-actions">${actions}</div>` : ""}</div>`;
  }

  function cardHead(title, subtitle = "", infoKey = "", actions = "") {
    return `<div class="card-head"><div><div class="feature-title-row"><h2>${esc(title)}</h2>${featureInfo(infoKey)}</div>${subtitle ? `<p>${esc(subtitle)}</p>` : ""}</div>${actions ? `<div class="card-tools">${actions}</div>` : ""}</div>`;
  }

  function clockMinutes(value) {
    const [hour, minute] = String(value || "").split(":").map(Number);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
  }

  function slotStart(slot) {
    const time = PERIOD_TIMES[Number(slot?.period)]?.start;
    return slot?.date && time ? StudylogDateRules.schoolInstant(slot.date, time) : null;
  }

  function orderedTimetableSlots() {
    return array(state.snapshot?.timetableSlots)
      .filter((slot) => StudylogDateRules.validIsoDate(slot.date) && PERIOD_TIMES[Number(slot.period)])
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.period) - Number(b.period));
  }

  function unitExamDirectoryDate(directory) {
    return StudylogDateRules.effectiveDirectoryDate(directory, directoryMap(), state.snapshot?.academicYear || currentAcademicYear()) || null;
  }

  function isUnitExamTitle(value) {
    const title = String(value || "").normalize("NFKC");
    return title.includes("単位認定試験") && !/(練習|模擬|対策|弱点|過去)/.test(title);
  }

  function unitExamForSlot(slot) {
    if (!slot?.date || !slot?.classId) return null;
    if (slot.directoryId) {
      return array(state.snapshot?.directories).find((directory) =>
        String(directory.classId) === String(slot.classId)
        && String(directory.directoryId) === String(slot.directoryId)
        && isUnitExamTitle(directory.title)
      ) || null;
    }
    return array(state.snapshot?.directories).find((directory) =>
      String(directory.classId) === String(slot.classId)
      && isUnitExamTitle(directory.title)
      && unitExamDirectoryDate(directory) === slot.date
    ) || null;
  }

  function unitExamBadge() {
    return '<span class="unit-exam-badge">重要：単位認定試験</span>';
  }

  // 同じ科目が続く時限（2限・3限など）を1つの授業として、その授業の後の最初の時限。昼休みなどで空いた同じ科目は次の授業として扱う。
  function slotAfterBlock(slots, index) {
    let last = slots[index];
    for (const slot of slots.slice(index + 1)) {
      if (String(slot.classId) === String(last.classId) && Number(slot.period) === Number(last.period) + 1) {
        last = slot;
        continue;
      }
      return slot;
    }
    return null;
  }

  function nextDifferentCourse(now = dashboardNow(), { todayOnly = false } = {}) {
    const slots = orderedTimetableSlots();
    const { date: today, minutes: currentMinutes } = schoolClock(now);
    const todaysSlots = slots.filter((slot) => slot.date === today);
    const laterDateSlot = todayOnly ? null : slots.find((slot) => slot.date > today);
    const activeIndex = todaysSlots.findIndex((slot) => {
      const period = PERIOD_TIMES[Number(slot.period)];
      return clockMinutes(period.start) <= currentMinutes && currentMinutes < clockMinutes(period.end);
    });
    if (activeIndex >= 0) {
      const next = slotAfterBlock(todaysSlots, activeIndex) || laterDateSlot;
      return next ? { slot: next, startsAt: slotStart(next) } : null;
    }
    const futureIndex = todaysSlots.findIndex((slot) => clockMinutes(PERIOD_TIMES[Number(slot.period)].start) > currentMinutes);
    if (futureIndex >= 0) {
      const future = todaysSlots[futureIndex];
      const previous = [...todaysSlots.slice(0, futureIndex)].reverse().find((slot) => clockMinutes(PERIOD_TIMES[Number(slot.period)].end) <= currentMinutes);
      const sameContinuation = previous && Number(future.period) === Number(previous.period) + 1 && String(future.classId) === String(previous.classId);
      if (sameContinuation) {
        const next = slotAfterBlock(todaysSlots, futureIndex) || laterDateSlot;
        return next ? { slot: next, startsAt: slotStart(next) } : null;
      }
      return { slot: future, startsAt: slotStart(future) };
    }
    return laterDateSlot ? { slot: laterDateSlot, startsAt: slotStart(laterDateSlot) } : null;
  }

  function nextCourseTiming(nextCourse, now = dashboardNow()) {
    if (!nextCourse?.startsAt) return "開始時刻不明";
    const minutes = Math.max(0, Math.ceil((nextCourse.startsAt - now) / 60_000));
    const today = schoolClock(now).date;
    if (nextCourse.slot.date === today) {
      if (minutes < 60) return `あと${minutes}分`;
      const hours = Math.floor(minutes / 60);
      return minutes % 60 ? `あと${hours}時間${minutes % 60}分` : `あと${hours}時間`;
    }
    return nextCourse.slot.date === StudylogDateRules.addDays(today, 1) ? "明日" : formatDate(nextCourse.slot.date);
  }

  function todayCourseBlocks() {
    const today = schoolClock().date;
    const slots = orderedTimetableSlots().filter((slot) => slot.date === today);
    return slots.filter((slot, index) => index === 0 || String(slot.classId) !== String(slots[index - 1].classId) || Number(slot.period) !== Number(slots[index - 1].period) + 1);
  }

  function todayWidgetContext() {
    const today = todayCourseBlocks();
    const todayClassIds = new Set(today.map((slot) => String(slot.classId)));
    const selectedTodayClassIds = new Set([...todayClassIds].filter(isCompletionCourseIncluded));
    const reports = array(state.snapshot?.reports).filter((report) => selectedTodayClassIds.has(String(report.classId)) && isCountedReport(report));
    const tasks = pendingTasks().filter((report) => todayClassIds.has(String(report.classId)));
    return { today, todayClassIds, selectedTodayClassIds, reports, tasks, stats: completionStats(reports) };
  }

  function compactTaskRows(tasks, limit, actionable = false, extra = null) {
    const renderRow = (report) => {
      const context = reportContext(report);
      if (actionable) {
        const link = reportLink(report);
        const manual = isManualComplete(report);
        const notRequired = isNotRequired(report);
        const checkLabel = manual ? "チェックを外して未整理へ戻す" : notRequired ? "対応不要のため完了操作はできません" : "チェックして手動完了にする";
        return `<div class="widget-list-row candidate-task-row${manual ? " is-manual" : ""}${notRequired ? " is-not-required" : ""}" data-report-key="${esc(report.key)}">
          <button class="task-check${manual ? " is-manual" : ""}" data-manual-toggle="${esc(report.key)}" type="button" aria-pressed="${manual}" aria-label="${checkLabel}" title="${checkLabel}"${notRequired ? " disabled" : ""}>✓</button>
          <span class="kind-pill">${esc(report.kind || "項目")}</span>
          <div><strong>${esc(report.title || "名称なし")}</strong><span>${esc(courseName(report.classId))} · ${esc(context.date ? relativeDate(context.date) : "日付なし")}</span></div>
          ${reportStatus(report)}
          <div class="task-actions"><button class="not-required-button${notRequired ? " is-active" : ""}" data-not-required-toggle="${esc(report.key)}" type="button">${notRequired ? "解除" : "対応不要"}</button>${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">開く</a>` : ""}</div>
        </div>`;
      }
      return `<button class="widget-list-row widget-row-button" data-course-open="${esc(report.classId)}" data-report-key="${esc(report.key)}" type="button"><div><strong>${esc(report.title || "名称なし")}</strong><span>${esc(courseName(report.classId))} · ${esc(context.date ? relativeDate(context.date) : "日付なし")}</span></div><span class="kind-pill">${esc(report.kind || "項目")}</span></button>`;
    };
    const rows = tasks.slice(0, limit).map(renderRow).join("");
    const extraRows = extra?.tasks.length ? `<div class="widget-list-divider">${esc(extra.label)}</div>${extra.tasks.map(renderRow).join("")}` : "";
    return `<div class="widget-list">${rows || (extraRows ? "" : `<div class="empty-inline">未完了の候補はありません。</div>`)}${extraRows}</div>`;
  }

  function renderTodaySummaryWidget(size) {
    const { tasks, reports, stats } = todayWidgetContext();
    if (size === "small") return `${cardHead("今日のブリーフ", "", "today-brief")}<div class="widget-primary-number">${tasks.length}<small>未完了</small></div><p class="widget-footnote">整理済み ${stats.completion}% · ${stats.effectiveDone}/${reports.length}件</p>`;
    return `${cardHead("今日の科目の全体像", "", "today-brief")}<div class="metric-row three"><div class="metric"><strong>${tasks.length}</strong><span>未完了</span></div><div class="metric"><strong>${stats.completion}<small>%</small></strong><span>整理済み</span></div><div class="metric"><strong>${stats.manualDone}</strong><span>手動完了</span></div></div>${todayPendingByCourse(tasks)}`;
  }

  function todayPendingByCourse(tasks) {
    const counts = new Map();
    for (const task of tasks) counts.set(String(task.classId), (counts.get(String(task.classId)) || 0) + 1);
    const rows = [...counts].sort((a, b) => b[1] - a[1]);
    if (!rows.length) return `<p class="widget-footnote">今日の科目に未完了の項目はありません</p>`;
    // 中サイズの高さに収まる2行までにする。3科目以上なら1位の科目と「ほかN科目」の合計行にする。
    const visible = rows.length > 2 ? rows.slice(0, 1) : rows;
    const hidden = rows.slice(visible.length);
    const shown = visible.map(([classId, count]) => `<button class="widget-margin-row" data-course-open="${esc(classId)}" type="button"><span>${esc(courseName(classId))}</span><strong>未完了 ${count}件</strong></button>`).join("");
    const rest = hidden.length ? `<div class="widget-margin-row is-summary"><span>ほか${hidden.length}科目</span><strong>未完了 ${sum(hidden, ([, count]) => count)}件</strong></div>` : "";
    return `<div class="widget-margin-list widget-today-courses" aria-label="今日の科目ごとの未完了">${shown}${rest}</div>`;
  }

  // 次の科目より後の、今日の授業（同じ科目の連続時限はまとめる）を2件まで並べる。
  function renderLaterCourses(nextSlot) {
    const later = todayCourseBlocks().filter((slot) => slot.date === nextSlot.date && Number(slot.period) > Number(nextSlot.period));
    if (!later.length) return `<p class="widget-later-courses-empty">今日はこの授業で最後です</p>`;
    const rows = later.slice(0, 2).map((slot) => `<li><span class="widget-later-period">${esc(slot.period)}限</span><strong>${esc(slot.courseName || courseName(slot.classId))}</strong><span>${esc(PERIOD_TIMES[Number(slot.period)]?.start || "")}</span></li>`).join("");
    const rest = later.length > 2 ? `<li class="is-rest">ほか${later.length - 2}科目</li>` : "";
    return `<ul class="widget-later-courses" aria-label="このあとの授業">${rows}${rest}</ul>`;
  }

  function renderNextCourseWidget(size) {
    const nextCourse = nextDifferentCourse(dashboardNow(), { todayOnly: true });
    if (!nextCourse) return `${cardHead("次の科目", "", "next-course")}<div class="widget-next-course"><div><h3>次の授業はありません</h3></div><span class="widget-period">--</span></div>`;
    const slot = nextCourse.slot;
    const time = PERIOD_TIMES[Number(slot.period)];
    // 分からない教室・教師は「未取得」と書かず、省く。
    const timing = [size === "medium" ? nextCourseTiming(nextCourse) : "", `${time?.start || "時刻不明"}開始`, slot.teacherName || ""].filter(Boolean).join(" · ");
    const detail = `${slot.room ? `<strong class="widget-course-room">${esc(`${slot.room}教室`)}</strong>` : ""}<p>${esc(timing)}</p>`;
    const exam = unitExamForSlot(slot);
    // 確定済みの授業回があれば直接その回を開き、無ければスタログ側の拡張機能が移動する。
    const confirmedLessonId = slot.directoryId && /^\d+$/.test(String(slot.directoryId))
      ? String(slot.directoryId)
      : StudylogDateRules.resolveLessonDirectory(state.snapshot, slot.classId, slot.date, slot.period, { confirmedOnly: true })?.directoryId || "";
    const lesson = confirmedLessonId ? `${encodeURIComponent(confirmedLessonId)}/` : "";
    const query = !lesson && slot.date ? `?${new URLSearchParams({ studylogDate: slot.date, studylogPeriod: String(slot.period || ""), studylogOpenLesson: "1" })}` : "";
    const href = slot.classId ? `${PORTAL_ORIGIN}/lms/class/${encodeURIComponent(slot.classId)}/${lesson}${query}` : "";
    return `${cardHead("次の科目", "", "next-course")}<div class="widget-next-course${exam ? " is-unit-exam" : ""}"><div>${exam ? unitExamBadge() : ""}<h3>${href ? `<a class="widget-course-link" href="${esc(href)}" target="_blank" rel="noreferrer">${esc(slot.courseName || courseName(slot.classId))}</a>` : esc(slot.courseName || courseName(slot.classId))}</h3>${detail}</div><span class="widget-period">${esc(slot.period)}<small>限</small></span></div>${size === "medium" ? renderLaterCourses(slot) : ""}`;
  }

  function renderCompletionWidget() {
    const { reports, selectedTodayClassIds, todayClassIds, stats } = todayWidgetContext();
    const details = `<div class="widget-completion-panel"><div class="widget-completion-summary"><strong>${stats.effectiveDone}/${reports.length}件</strong><span>未完了候補 ${stats.pending}件</span></div><div class="widget-completion-actions"><button class="secondary-button" data-view-target="tasks" type="button">課題を確認</button><button class="secondary-button" data-open-completion-settings type="button">判定・科目</button></div></div>` +
      `<dl class="widget-breakdown-list" aria-label="完了の内訳"><div><dt>スタログ上で完了</dt><dd>${stats.portalDone}</dd></div><div><dt>D判定で補講完了</dt><dd>${stats.digestDone}</dd></div><div><dt>手動で完了</dt><dd>${stats.manualDone}</dd></div></dl>`;
    return `${cardHead("課題の整理率", `対象 ${selectedTodayClassIds.size}/${todayClassIds.size}科目`, "completion-ring")}<div class="widget-ring-layout"><div class="ring" style="--value:${stats.completion}"><div class="ring-label"><strong>${stats.completion}%</strong><span>整理済み</span></div></div>${details}</div>`;
  }

  function renderTodayLessonsWidget() {
    const { today } = todayWidgetContext();
    const limit = 3;
    return `${cardHead("今日の授業", today.length ? `${new Set(today.map((slot) => String(slot.classId))).size}科目` : "")}<div class="widget-list">${today.slice(0, limit).map((slot) => `<div class="widget-list-row"><div><strong>${esc(slot.courseName || courseName(slot.classId))}</strong><span>${esc([PERIOD_TIMES[Number(slot.period)]?.start || "時刻不明", slot.teacherName, slot.room ? `${slot.room}教室` : ""].filter(Boolean).join(" · "))}</span></div><span class="kind-pill">${esc(slot.period)}限</span></div>`).join("") || `<div class="empty-inline">今日の時間割はありません。</div>`}</div>`;
  }

  function renderNextCandidatesWidget(size) {
    const { todayClassIds } = todayWidgetContext();
    const listed = listedPendingTasks();
    const tasks = listed.filter((report) => todayClassIds.has(String(report.classId)));
    const head = cardHead("次に確認する候補", "", "next-candidates");
    if (size !== "large") return `${head}${compactTaskRows(tasks, 3, true)}`;
    // 大サイズは8行分の高さがある。今日の科目だけで埋まらないときは、区切り行のあとにほかの科目の未対応で埋める。
    const rowsThatFit = 8;
    const room = Math.max(0, rowsThatFit - tasks.length);
    const others = room ? listed.filter((report) => !todayClassIds.has(String(report.classId))).slice(0, room) : [];
    return `${head}${compactTaskRows(tasks, rowsThatFit, true, { label: "ほかの科目の未対応", tasks: others })}`;
  }

  function attendanceWidgetContext() {
    const courses = courseStats().filter((course) => state.showArchivedAttendance || !course.archived).sort((a, b) => (a.margin ?? 999) - (b.margin ?? 999));
    const attended = sum(courses, (course) => Number(course.attended || 0) + Number(course.publicAbsent || 0));
    const absent = sum(courses, (course) => course.absent);
    return { courses, attended, absent, overall: attended + absent ? attended / (attended + absent) : 0 };
  }

  function renderAttendanceSummaryWidget(size) {
    const { courses, attended, absent, overall } = attendanceWidgetContext();
    const percent = Math.round(overall * 100);
    const alertCount = courses.filter((course) => course.margin !== null && course.margin <= 2).length;
    if (size === "small") return `${cardHead("出席アラート", "欠席余裕2回以下", "attendance-alert")}<div class="widget-primary-number">${alertCount}<small>科目</small></div><p class="widget-footnote">全科目の出席扱い率 ${percent}%</p>`;
    const tightest = courses.filter((course) => course.margin !== null).slice(0, 3);
    const marginClass = (margin) => margin < 0 ? "text-danger" : margin <= 2 ? "text-warn" : "text-good";
    const list = tightest.length
      ? `<div class="widget-margin-list" aria-label="欠席余裕が少ない科目">${tightest.map((course) => `<button class="widget-margin-row" data-course-open="${esc(course.classId)}" data-course-year="${esc(course.academicYear)}" type="button"><span>${esc(course.name)}</span><strong class="${marginClass(course.margin)}">${course.margin < 0 ? `${-course.margin}回超過` : `あと${course.margin}回`}</strong></button>`).join("")}</div>`
      : `<p class="widget-footnote">欠席余裕を計算できる科目はまだありません</p>`;
    return `${cardHead("全科目の出席扱い率", `出席＋公欠 ${attended} / 欠席 ${absent}`, "attendance-alert")}<div class="widget-ring-layout"><div class="ring tint" style="--value:${percent}"><div class="ring-label"><strong>${percent}%</strong></div></div><div class="widget-margin-panel"><div class="widget-completion-summary is-inline"><strong>${alertCount}科目</strong><span>欠席余裕2回以下</span></div>${list}</div></div>`;
  }

  function renderAbsenceSimulatorWidget() {
    return `${cardHead("欠席シミュレーター", "", "absence-simulator")}${renderSimulator()}`;
  }

  function renderAbsenceSafetyWidget() {
    const { courses } = attendanceWidgetContext();
    const years = [...new Set(courses.map((course) => course.academicYear))].sort((a, b) => b - a);
    const rows = years.map((year) => `<tbody>${years.length > 1 ? `<tr><th colspan="4">${year}年度</th></tr>` : ""}${courses.filter((course) => course.academicYear === year).map((course) => `<tr data-course-open="${esc(course.classId)}" data-course-year="${year}"><td class="table-course">${esc(course.name)}</td><td>${course.hasAttendance ? `${Math.round(course.attendance * 100)}%` : "未取得"}</td><td>${course.hasAttendance ? course.absent || 0 : "—"}</td><td><strong class="${course.margin < 0 ? "text-danger" : course.margin <= 2 ? "text-warn" : "text-good"}">${course.margin === null ? "—" : `${course.margin}回`}</strong></td></tr>`).join("")}</tbody>`).join("");
    return `${cardHead("科目別セーフティ残量", "", "absence-safety")}<div class="widget-table-scroll"><table class="attendance-table"><thead><tr><th>科目</th><th>出席扱い率</th><th>欠席</th><th>欠席余裕</th></tr></thead>${rows}</table></div>`;
  }

  function renderPendingOverviewWidget(size) {
    if (size === "large") return renderTaskInboxContent();
    const tasks = pendingTasks();
    if (size === "small") return `${cardHead("未完了インボックス", "", "pending-inbox")}<div class="widget-primary-number">${tasks.length}<small>件</small></div>${nearDateSummary(tasks) ? `<p class="widget-footnote">${esc(nearDateSummary(tasks))}</p>` : ""}`;
    return `${cardHead("未完了インボックス", `${tasks.length}件`, "pending-inbox")}${compactTaskRows(tasks, 3)}`;
  }

  function feedbackEntries() {
    return StudylogReportFeedback.feedbackEntries(state.feedbackStore, state.feedbackRead);
  }

  function feedbackWaiting() {
    return StudylogReportFeedback.waitingReports(state.snapshot);
  }

  function feedbackScoreLabel(entry) {
    return entry.score === null || entry.score === undefined ? "得点なし" : `${entry.score}点`;
  }

  function feedbackChangeLabel(entry) {
    if (!entry.unread) return "";
    return entry.change === "updated" ? "コメント更新" : "新着";
  }

  function feedbackResultLink(entry) {
    return entry.resultId ? `${PORTAL_ORIGIN}/lms/plugin/report/result/${encodeURIComponent(entry.resultId)}/` : reportLink(entry);
  }

  function feedbackMeta(entry) {
    return [courseName(entry.classId), entry.evaluatedAt ? `評価 ${formatDateTime(entry.evaluatedAt)}` : "評価日時なし", entry.submissionCount > 1 ? `提出${entry.submissionIndex || entry.submissionCount}回目` : ""].filter(Boolean).join(" · ");
  }

  function renderFeedbackRows(entries, { compact = false } = {}) {
    if (!entries.length) return "";
    if (compact) {
      // 中サイズは2件（編集表示では1件）を2行ずつで見せる。科目名とコメントの冒頭を1行にまとめ、編集表示でも収める。
      return `<div class="feedback-list">${entries.map((entry) => {
        const change = feedbackChangeLabel(entry);
        const summary = `${courseName(entry.classId)} · ${entry.comment ? entry.comment.replace(/\s+/g, " ") : "コメントなし（採点のみ）"}`;
        return `<div class="feedback-row${entry.unread ? " is-unread" : ""}" data-feedback-key="${esc(entry.key)}"><div class="feedback-main"><div class="feedback-title"><strong>${esc(entry.title || "名称なし")}</strong>${change ? `<span class="feedback-change${entry.change === "updated" ? " is-updated" : ""}">${esc(change)}</span>` : ""}<span class="status-pill done">${esc(feedbackScoreLabel(entry))}</span></div><span class="feedback-summary">${esc(summary)}</span></div></div>`;
      }).join("")}</div>`;
    }
    return renderFeedbackTaskRows(entries);
  }

  // 返信タブは課題一覧と同じ行の形にする。左のチェックが「既読」の印で、利用者が自由に付け外しできる。
  function renderFeedbackTaskRows(entries) {
    if (!entries.length) return `<div class="empty-inline">該当する返信はありません。</div>`;
    return `<div class="task-list">${entries.map((entry) => {
      const read = !entry.unread;
      const change = feedbackChangeLabel(entry);
      const link = feedbackResultLink(entry);
      const label = read ? "チェックを外して未読に戻す" : "チェックして既読にする";
      const comment = entry.comment ? `<p class="feedback-comment">${esc(entry.comment)}</p>` : `<p class="feedback-comment is-empty">コメントなし（採点のみ）</p>`;
      return `<div class="task-row feedback-task-row${read ? " is-read" : ""}" data-feedback-key="${esc(entry.key)}">
        <button class="task-check${read ? " is-manual" : ""}" data-feedback-toggle="${esc(entry.key)}" type="button" aria-pressed="${read}" aria-label="${label}" title="${label}">✓</button>
        <span class="task-badges"><span class="kind-pill">レポート</span>${change ? `<span class="feedback-change${entry.change === "updated" ? " is-updated" : ""}">${esc(change)}</span>` : ""}</span>
        <div class="row-main"><strong>${esc(entry.title || "名称なし")}</strong><span>${esc(feedbackMeta(entry))}</span>${comment}</div>
        <span class="completion-state"><span class="status-pill done">${esc(feedbackScoreLabel(entry))}</span></span>
        <div class="task-actions">${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">結果ページ</a>` : ""}</div>
      </div>`;
    }).join("")}</div>`;
  }

  function renderFeedbackWaitingRows(reports) {
    if (!reports.length) return `<div class="empty-inline">採点待ちのレポートはありません。</div>`;
    return `<div class="task-list">${reports.map((report) => {
      const link = reportLink(report);
      return `<div class="task-row feedback-task-row is-waiting">
        <button class="task-check is-deferred" type="button" disabled aria-label="採点されると返信として表示します" title="採点されると返信として表示します">✓</button>
        <span class="task-badges"><span class="kind-pill">レポート</span></span>
        <div class="row-main"><strong>${esc(report.title || "名称なし")}</strong><span>${esc(courseName(report.classId))}</span></div>
        <span class="status-pill waiting">未採点</span>
        <div class="task-actions">${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">開く</a>` : ""}</div>
      </div>`;
    }).join("")}</div>`;
  }

  function feedbackEmptyMessage() {
    if (!state.feedbackStore) return "まだ返信はありません。";
    const remaining = Number(state.feedbackStore.lastVisit?.remaining || 0);
    return remaining ? `確認中です。残り${remaining}件は次にスタログを開いたときに続きから読みます。` : "新しい返信はありません。";
  }

  function feedbackStatusLine() {
    const visit = state.feedbackStore?.lastVisit;
    if (!visit) return "";
    if (visit.stoppedBy === "logged-out") return `${formatDateTime(visit.at)} · ログインが切れていたため確認できませんでした`;
    const remaining = Number(visit.remaining || 0);
    return `${formatDateTime(visit.at)}に確認${remaining ? ` · 残り${remaining}件は次回` : ""}`;
  }

  // 課題一覧と同じく、区切り（未読・既読・採点待ち）ごとに折りたためる。開閉は課題一覧の設定に一緒に保存する。
  // 絞り込みは課題ページの全項目で共通。返信は科目と種類で絞り込み、状態は採点待ちの項目にだけ当てる。
  function feedbackFilter(items) {
    const view = taskView();
    return items.filter((item) => (!view.course || String(item.classId) === view.course)
      && (!view.kind || (item.kind || "レポート") === view.kind)
      && (!view.status || !item.status || StudylogTaskRules.statusLabel(item.status) === view.status));
  }

  function renderFeedbackPanel() {
    const allEntries = feedbackEntries();
    const allWaiting = feedbackWaiting();
    const entries = feedbackFilter(allEntries);
    // 既読・未読を切り替えた行は、課題の一覧と同じく、タブ切り替えまで元の区切りに残す（押した位置から行を動かさない）。
    const groupOf = (entry) => state.kept.get(`feedback:${entry.key}`) || (entry.unread ? "unread" : "read");
    const unread = entries.filter((entry) => groupOf(entry) === "unread");
    const read = entries.filter((entry) => groupOf(entry) === "read");
    const unreadNow = entries.filter((entry) => entry.unread);
    const waiting = feedbackFilter(allWaiting);
    const groups = [
      { id: "feedback:unread", label: "未読", items: unread, rows: () => renderFeedbackTaskRows(unread), action: unread.length ? `<button class="quiet-button task-group-bulk" data-feedback-read-all type="button" title="未読の${unreadNow.length}件をすべて既読にします"${unreadNow.length ? "" : " disabled"}>すべて既読にする</button>` : "" },
      { id: "feedback:read", label: "既読", items: read, rows: () => renderFeedbackTaskRows(read), defaultCollapsed: true },
      { id: "feedback:waiting", label: "採点待ち", items: waiting, rows: () => renderFeedbackWaitingRows(waiting), defaultCollapsed: true }
    ].filter((group) => group.items.length);
    const total = allEntries.length + allWaiting.length;
    const shown = entries.length + waiting.length;
    const status = [shown === total ? "" : `${shown} / ${total}件を表示中`, feedbackStatusLine()].filter(Boolean).join(" · ");
    const note = `${taskViewControls({ grouping: false })}<p class="task-view-note">${esc(status || `全${total}件`)}</p>`;
    if (!groups.length) return `${note}<div class="widget-task-scroll"><div class="empty-inline">${esc(total ? "絞り込みに該当する返信はありません。" : feedbackEmptyMessage())}</div></div>`;
    return `${note}<div class="widget-task-scroll"><div class="task-groups">${groups.map((group) => `<details class="task-group" data-task-group="${esc(group.id)}"${isTaskGroupCollapsed(group) ? "" : " open"}><summary><strong>${esc(group.label)}</strong><span class="task-group-count">${group.items.length}件</span><span class="task-group-meta"></span>${group.action || ""}</summary>${group.rows()}</details>`).join("")}</div></div>`;
  }

  function renderReportFeedbackWidget(size) {
    if (size === "large") return `${cardHead("先生からの返信", "", "report-feedback")}${renderFeedbackPanel()}`;
    const entries = feedbackEntries();
    const unread = entries.filter((entry) => entry.unread);
    const waiting = feedbackWaiting().length;
    const open = `<button class="quiet-button" data-open-feedback type="button">すべて見る</button>`;
    if (size === "small") {
      const latest = unread[0] || entries[0];
      return `${cardHead("先生からの返信", "", "report-feedback", open)}<div class="widget-primary-number">${unread.length}<small>件の未読</small></div><p class="widget-footnote">${esc(latest ? `最新: ${latest.title}` : feedbackEmptyMessage())}${waiting ? ` · 採点待ち ${waiting}件` : ""}</p>`;
    }
    const subtitle = [unread.length ? `未読 ${unread.length}件` : entries.length ? "未読なし" : "", waiting ? `採点待ち ${waiting}件` : ""].filter(Boolean).join(" · ");
    const rows = renderFeedbackRows((unread.length ? unread : entries).slice(0, 2), { compact: true });
    return `${cardHead("先生からの返信", subtitle, "report-feedback", open)}${rows || `<div class="empty-inline">${esc(feedbackEmptyMessage())}</div>`}`;
  }

  async function setFeedbackReadState(keys, readState) {
    const wanted = new Set(keys);
    const targets = feedbackEntries().filter((entry) => wanted.has(entry.key));
    if (!targets.length) return;
    targets.forEach((entry) => { if (!state.kept.has(`feedback:${entry.key}`)) state.kept.set(`feedback:${entry.key}`, entry.unread ? "unread" : "read"); });
    state.feedbackRead = readState === "unread"
      ? StudylogReportFeedback.markUnread(state.feedbackRead, targets)
      : StudylogReportFeedback.markRead(state.feedbackRead, targets);
    await storageSet({ [StudylogReportFeedback.READ_KEY]: state.feedbackRead });
    render();
  }

  function cardDefinitions() {
    return [
      { id: "today-summary", icon: "brief", name: "今日のブリーフ", description: "今日の未完了数と整理率をまとめます。", allowedSizes: ["small", "medium"], defaultSize: "medium", tone: "tint-brand", render: renderTodaySummaryWidget },
      { id: "next-course", icon: "clock", name: "次の科目", description: "今日これから始まる科目を表示します。", allowedSizes: ["small", "medium"], defaultSize: "small", tone: "hero-widget", render: renderNextCourseWidget },
      { id: "completion", icon: "progress", name: "課題の整理率", description: "今日の課題がどこまで整理済みか表示します。", allowedSizes: ["medium"], defaultSize: "medium", tone: "tint-good", render: renderCompletionWidget },
      { id: "today-lessons", icon: "calendar", name: "今日の授業", description: "今日の時間割を一覧表示します。", allowedSizes: ["medium"], defaultSize: "medium", render: renderTodayLessonsWidget },
      { id: "next-candidates", icon: "priority", name: "次に確認する候補", description: "今日の未対応項目を日付が近い順に表示します。", allowedSizes: ["medium", "large"], defaultSize: "medium", render: renderNextCandidatesWidget },
      { id: "attendance-summary", icon: "attendance", name: "出席アラート", description: "全科目の出席率と欠席余裕を表示します。", allowedSizes: ["small", "medium"], defaultSize: "small", tone: "tint-accent", render: renderAttendanceSummaryWidget },
      { id: "absence-simulator", icon: "calculator", name: "欠席シミュレーター", description: "今後休んだ場合の最終出席率を試算します。", allowedSizes: ["small", "medium"], defaultSize: "small", render: renderAbsenceSimulatorWidget },
      { id: "absence-safety", icon: "shield", name: "科目別セーフティ残量", description: "科目ごとの欠席余裕を一覧表示します。", allowedSizes: ["medium"], defaultSize: "medium", render: renderAbsenceSafetyWidget },
      { id: "pending-overview", icon: "inbox", name: "未完了インボックス", description: "全科目の未完了課題を表示し、大サイズでは整理できます。", allowedSizes: ["small", "medium", "large"], defaultSize: "medium", render: renderPendingOverviewWidget },
      { id: "report-feedback", icon: "bell", name: "先生からの返信", description: "提出したレポートの評価コメントと得点を表示し、大サイズでは既読にできます。", allowedSizes: ["small", "medium", "large"], defaultSize: "medium", render: renderReportFeedbackWidget }
    ];
  }

  function cardDefinition(cardId) {
    return cardDefinitions().find((definition) => definition.id === cardId) || null;
  }

  function qualityItems() {
    const courses = array(state.snapshot?.courses);
    const reports = array(state.snapshot?.reports);
    const directories = array(state.snapshot?.directories);
    const slots = array(state.snapshot?.timetableSlots);
    return [
      { name: "科目情報", value: courses.filter((item) => item.name && item.totalLessons !== undefined).length, total: courses.length, impact: "科目カルテと出席計算" },
      { name: "課題の状態", value: reports.filter((item) => item.status).length, total: reports.length, impact: "完了率と課題一覧" },
      { name: "授業回の日付", value: directories.filter((item) => item.lessonDate).length, total: directories.length, impact: "課題候補の日付表示" },
      { name: "時間割の日付", value: slots.filter((item) => item.date && item.period).length, total: slots.length, impact: "次の科目" },
      { name: "教室", value: slots.filter((item) => item.room).length, total: slots.length, impact: "次の科目の教室表示" }
    ].map((item) => ({ ...item, rate: item.total ? Math.round(item.value / item.total * 100) : 0 }));
  }

  function renderQuality() {
    return `<div class="quality-impact">${qualityItems().map((item) => `<div class="quality-impact-row"><span>${item.rate >= 90 ? "✓" : "!"}</span><div><strong>${esc(item.name)} ${item.rate}%</strong><small>影響: ${esc(item.impact)}</small></div><span class="${item.rate >= 90 ? "text-good" : "text-warn"}">${item.value}/${item.total}</span></div>`).join("")}</div>`;
  }

  function renderCompletionSettingsDialog() {
    const dialog = $("#completion-settings-dialog");
    const courses = courseStats().sort((a, b) => a.name.localeCompare(b.name, "ja"));
    const selectedCount = courses.filter((course) => isCompletionCourseIncluded(course.classId)).length;
    const todayClassIds = new Set(todayCourseBlocks().map((slot) => String(slot.classId)));
    const reports = array(state.snapshot?.reports).filter((report) => todayClassIds.has(String(report.classId)) && isCompletionCourseIncluded(report.classId) && isCountedReport(report));
    const stats = completionStats(reports);
    $("#completion-settings-dialog-body").innerHTML = `
      <section class="completion-rules">
        <h3>現在の集計範囲</h3>
        <p>ホームの整理率は、<strong>選択中かつ今日の時間割にある科目</strong>の課題だけを集計します。いまは ${selectedCount}/${courses.length}科目を選択中で、今日の対象は ${reports.length}件です。</p>
        <div class="metric-row completion-rule-summary"><div class="metric"><strong>${stats.portalDone}</strong><span>スタログ上で完了</span></div><div class="metric"><strong>${stats.digestDone}</strong><span>D判定で補講完了</span></div><div class="metric"><strong>${stats.manualDone}</strong><span>手動完了</span></div><div class="metric"><strong>${stats.pending}</strong><span>未完了候補</span></div></div>
      </section>
      <section class="completion-rules">
        <h3>判定ルール</h3>
        <ol class="rule-list">
          <li>状態が「完了・提出済・回答済・受験済」の項目は完了です。</li>
          <li>同じ授業回の(D)が60%以上なら、未実施の(H)補講を完了として数えます。</li>
          <li>利用者がチェックした項目は手動完了として数えます。</li>
          <li>「対応不要」と、D未実施のため判定保留中の(H)補講は分母から除外します。</li>
        </ol>
        <p class="help-text${stats.other ? "" : " is-placeholder"}"${stats.other ? "" : ' aria-hidden="true"'}>「未採点」など、完了・未完了のいずれにも一致しない状態が ${stats.other}件あります。分母には含まれますが、未完了候補には表示しません。</p>
      </section>
      <section class="completion-rules">
        <div class="completion-course-heading"><div><h3>判定に含める科目</h3><p>この選択は課題の整理率だけに反映します。課題一覧・確認候補は変わりません。</p></div><div class="modal-actions"><button class="secondary-button" data-completion-selection="all" type="button">全選択</button><button class="secondary-button" data-completion-selection="none" type="button">全解除</button></div></div>
        <div class="completion-course-list">${courses.map((course) => `<label class="completion-course-option"><input data-completion-course="${esc(course.classId)}" type="checkbox"${isCompletionCourseIncluded(course.classId) ? " checked" : ""}><span><strong>${esc(course.name)}</strong><small>${course.reportsTotal}件 · 整理率 ${Math.round(course.completion * 100)}%</small></span></label>`).join("") || `<p class="help-text">選択できる科目がありません。</p>`}</div>
      </section>`;
    if (!dialog.open) dialog.showModal();
  }

  async function setCompletionCourseSelection(classId, included) {
    const allIds = array(state.snapshot?.courses).map((course) => String(course.classId));
    const selected = new Set(Array.isArray(state.prefs.completionIncludedCourseIds) ? state.prefs.completionIncludedCourseIds : allIds);
    if (included) selected.add(String(classId));
    else selected.delete(String(classId));
    state.prefs.completionIncludedCourseIds = [...selected];
    await storageSet({ [PREFS_KEY]: state.prefs });
    render();
    renderCompletionSettingsDialog();
  }

  async function setAllCompletionCourses(included) {
    state.prefs.completionIncludedCourseIds = included ? null : [];
    await storageSet({ [PREFS_KEY]: state.prefs });
    render();
    renderCompletionSettingsDialog();
  }

  function renderHome() {
    const actions = `<button class="primary-button" data-view-target="tasks" type="button">課題を確認</button>`;
    return pageHeader(new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric", weekday: "long", ...JAPAN_TIME }).format(dashboardNow()), actions) +
      `<div class="standard-grid">
        ${SHOW_HOME_INSIGHTS ? renderDashboardCard({ cardId: "today-summary", size: "medium" }) : ""}
        ${renderDashboardCard({ cardId: "next-course", size: "medium" })}
        ${SHOW_HOME_INSIGHTS ? renderDashboardCard({ cardId: "completion", size: "medium" }) + renderDashboardCard({ cardId: "today-lessons", size: "medium" }) : ""}
        ${renderDashboardCard({ cardId: "next-candidates", size: "medium" })}
        ${renderDashboardCard({ cardId: "report-feedback", size: "medium" })}
      </div>`;
  }

  // 今開いている項目の区切り方・並び順と、共通の絞り込みをまとめて返す。
  function taskView(tab = state.taskFilter) {
    const view = state.prefs.taskView;
    return { ...view, group: view.groups[tab] || "date", order: view.orders[tab] || "asc" };
  }

  async function updateTaskView(changes, { rerender = true } = {}) {
    const current = state.prefs.taskView;
    const { group, order, ...rest } = changes;
    const tab = state.taskFilter;
    state.prefs.taskView = normalizeTaskView({
      ...current,
      ...rest,
      groups: group ? { ...current.groups, [tab]: group } : current.groups,
      orders: order ? { ...current.orders, [tab]: order } : current.orders
    });
    await savePreferences({ rerender });
  }

  function taskSourceItems() {
    if (state.taskFilter === "lessons") return array(state.snapshot?.reports).map(enrichReport);
    if (state.taskFilter === "manual") return listedTasks("manual");
    if (state.taskFilter === "not-required") return listedTasks("not-required");
    return listedPendingTasks();
  }

  function applyTaskFilters(items) {
    const view = taskView();
    return items.filter((report) => (!view.course || String(report.classId) === view.course)
      && (!view.kind || (report.kind || "項目") === view.kind)
      && (!view.status || StudylogTaskRules.statusLabel(report.status) === view.status));
  }

  function groupTasks(items, view = taskView()) {
    const sorted = [...items].sort(compareByDate(view.order));
    if (view.group === "course") {
      const groups = new Map();
      sorted.forEach((report) => {
        const id = String(report.classId);
        if (!groups.has(id)) groups.set(id, { id: `course:${id}`, label: courseName(report.classId), items: [] });
        groups.get(id).items.push(report);
      });
      // 件数順だと整理するたびに区切りが入れ替わるので、科目名の順に固定する。名前が取れていない科目は最後。
      const unnamed = (group) => Number(!courseMap().has(group.id.slice("course:".length)));
      return [...groups.values()].sort((a, b) => unnamed(a) - unnamed(b) || a.label.localeCompare(b.label, "ja", { numeric: true }));
    }
    const dated = DATE_BUCKETS.filter((bucket) => bucket.id !== "none");
    const buckets = [...(view.order === "desc" ? [...dated].reverse() : dated), DATE_BUCKETS.find((bucket) => bucket.id === "none")];
    return buckets
      .map((bucket) => ({ id: `date:${bucket.id}`, label: bucket.label, defaultCollapsed: Boolean(bucket.collapsed), items: sorted.filter((report) => report.bucket === bucket.id) }))
      .filter((group) => group.items.length);
  }

  function isTaskGroupCollapsed(group) {
    const stored = taskView().collapsed[group.id];
    return typeof stored === "boolean" ? stored : Boolean(group.defaultCollapsed);
  }

  function nearDateSummary(items) {
    return DATE_BUCKETS.slice(0, 3)
      .map((bucket) => [bucket.short, items.filter((report) => report.bucket === bucket.id).length])
      .filter(([, count]) => count)
      .map(([label, count]) => `${label}${count}`)
      .join("・");
  }

  function renderTaskGroups(items, { bulk = false } = {}) {
    const groups = groupTasks(items);
    if (!groups.length) return `<div class="empty-inline">該当する項目はありません。</div>`;
    return `<div class="task-groups">${groups.map((group) => {
      // 件数は、その場に残している行を除いて数える。
      const current = group.items.filter(TASK_LISTS[state.taskFilter] || TASK_LISTS.pending);
      const meta = taskView().group === "course" ? nearDateSummary(current) : "";
      const action = bulk && current.length ? `<button class="quiet-button task-group-bulk" data-bulk-manual="${esc(group.id)}" type="button" title="この区切りの${current.length}件をすべて手動完了にします">すべて手動完了</button>` : "";
      return `<details class="task-group" data-task-group="${esc(group.id)}"${isTaskGroupCollapsed(group) ? "" : " open"}><summary><strong>${esc(group.label)}</strong><span class="task-group-count">${current.length}件</span><span class="task-group-meta">${esc(meta)}</span>${action}</summary>${renderTaskRows(group.items, { showBadges: state.taskFilter === "pending", lessonPick: true })}</details>`;
    }).join("")}</div>`;
  }

  function taskViewOptions(entries, selected, allLabel) {
    const list = selected && !entries.some((entry) => entry.value === selected) ? [...entries, { value: selected, label: selected }] : entries;
    return `<option value="">${esc(allLabel)}</option>${list.map((entry) => `<option value="${esc(entry.value)}"${entry.value === selected ? " selected" : ""}>${esc(entry.label)}</option>`).join("")}`;
  }

  // 絞り込みの選択肢は、どの項目でも同じものを出す（取得済みの全課題から作る）。
  function taskViewControls({ grouping = true } = {}) {
    const view = taskView();
    const source = array(state.snapshot?.reports);
    const unique = (values) => [...new Set(values)].sort((a, b) => a.localeCompare(b, "ja")).map((value) => ({ value, label: value }));
    const courses = [...new Map([...source, ...array(state.snapshot?.courses)].map((item) => [String(item.classId), courseName(item.classId)])).entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "ja"));
    const courseEntries = view.course && !courses.some((entry) => entry.value === view.course) ? [...courses, { value: view.course, label: courseName(view.course) }] : courses;
    const chip = (attribute, value, label, active, title = "") => `<button class="filter-chip${active ? " is-active" : ""}" ${attribute}="${value}" type="button" aria-pressed="${active}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</button>`;
    const filtered = view.course || view.kind || view.status;
    return `<div class="task-view-bar">
      ${grouping ? `<span class="task-view-segment" role="group" aria-label="区切り方">${chip("data-task-view-group", "date", "日付別", view.group === "date")}${chip("data-task-view-group", "course", "科目別", view.group === "course")}</span>
      <span class="task-view-segment" role="group" aria-label="日付の並び順">${chip("data-task-view-order", "asc", "昇順", view.order === "asc", "古い日付から")}${chip("data-task-view-order", "desc", "降順", view.order === "desc", "新しい日付から")}</span>` : ""}
      <select data-task-view-select="course" aria-label="科目で絞り込み">${taskViewOptions(courseEntries, view.course, "すべての科目")}</select>
      <select data-task-view-select="kind" aria-label="種類で絞り込み">${taskViewOptions(unique(source.map((report) => report.kind || "項目")), view.kind, "すべての種類")}</select>
      <select data-task-view-select="status" aria-label="状態で絞り込み">${taskViewOptions(unique(source.map((report) => StudylogTaskRules.statusLabel(report.status))), view.status, "すべての状態")}</select>
      ${filtered ? `<button class="quiet-button" data-task-view-reset type="button">絞り込みを解除</button>` : ""}
      ${grouping ? `<button class="quiet-button task-view-quiz-export" data-quiz-bulk-export type="button" title="科目を選び、クイズの解答をまとめてCSVかExcel形式で保存します">クイズの解答をまとめて保存</button>` : ""}
    </div>`;
  }

  // ── 授業回ごとの状況 ─────────────────────────────────────────
  // 未対応などで絞り込まず、授業回ごとにその回の課題と状態を並べる。資料の保存もここから開く。
  const LESSON_BUCKET_LABELS = Object.freeze({ overdue: "過ぎた授業回" });

  function lessonKey(classId, directoryId) {
    return `${classId}:${directoryId}`;
  }

  function lessonLink(lesson) {
    return lesson.directoryId ? `${PORTAL_ORIGIN}/lms/class/${encodeURIComponent(lesson.classId)}/${encodeURIComponent(lesson.directoryId)}/` : "";
  }

  function lessonTitle(lesson) {
    if (lesson.orphan) return "授業回に紐付かない項目";
    return lesson.title || (lesson.lessonNumber ? `第${lesson.lessonNumber}回` : `授業回 ${lesson.directoryId}`);
  }

  function allLessons() {
    return [...cached("allLessons", computeAllLessons)];
  }

  function computeAllLessons() {
    const courses = courseStats();
    const known = new Set(courses.map((course) => String(course.classId)));
    const lessons = new Map();
    const map = directoryMap();
    courses.forEach((course) => course.directories.forEach((directory) => {
      if (!directory.directoryId || String(directory.directoryId) === "0") return;
      const classId = String(directory.classId);
      const key = lessonKey(classId, directory.directoryId);
      if (lessons.has(key)) return;
      const effective = StudylogDateRules.effectiveDirectoryDate(directory, map, directory.academicYear || course.academicYear);
      const date = parseDate(effective || directory.lessonDate, directory.academicYear || course.academicYear);
      const days = date ? Math.round((startOfDay(date) - memoDay()) / DAY) : null;
      lessons.set(key, { key, classId, directoryId: String(directory.directoryId), title: directory.title || "", lessonNumber: directory.lessonNumber, lessonDate: effective || directory.lessonDate || "", archived: course.archived, context: { date }, days, bucket: dateBucket(days), reports: [] });
    }));
    array(state.snapshot?.reports).forEach((raw) => {
      const report = enrichReport(raw);
      const classId = String(report.classId);
      if (!known.has(classId)) return;
      const key = lessonKey(classId, report.directoryId);
      if (report.directoryId && lessons.has(key)) { lessons.get(key).reports.push(report); return; }
      const orphanKey = `${classId}:@none`;
      if (!lessons.has(orphanKey)) lessons.set(orphanKey, { key: orphanKey, classId, directoryId: "", orphan: true, archived: courses.find((course) => String(course.classId) === classId)?.archived, context: { date: null }, days: null, bucket: "none", reports: [] });
      lessons.get(orphanKey).reports.push(report);
    });
    return [...lessons.values()];
  }

  // 科目は共通の絞り込みで選ぶ。種類・状態を選んだときは、該当する課題がある回だけを残す。
  function filteredLessons() {
    const view = taskView();
    return allLessons()
      .filter((lesson) => view.course ? lesson.classId === view.course : !lesson.archived)
      .map((lesson) => ({ ...lesson, reports: applyTaskFilters(lesson.reports) }))
      .filter((lesson) => (!view.kind && !view.status) ? true : lesson.reports.length);
  }

  function compareLessons(order) {
    const direction = order === "desc" ? -1 : 1;
    const number = (lesson) => Number(lesson.lessonNumber) || 0;
    return (a, b) => Number(Boolean(a.orphan)) - Number(Boolean(b.orphan))
      || (!a.context.date || !b.context.date ? Number(!a.context.date) - Number(!b.context.date) : direction * (a.context.date - b.context.date))
      || direction * (number(a) - number(b))
      || lessonTitle(a).localeCompare(lessonTitle(b), "ja");
  }

  function groupLessons(lessons, view = taskView()) {
    const sorted = [...lessons].sort(compareLessons(view.order));
    if (view.group === "course") {
      const groups = new Map();
      sorted.forEach((lesson) => {
        if (!groups.has(lesson.classId)) groups.set(lesson.classId, { id: `lesson-course:${lesson.classId}`, label: courseName(lesson.classId), items: [] });
        groups.get(lesson.classId).items.push(lesson);
      });
      return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label, "ja"));
    }
    const dated = DATE_BUCKETS.filter((bucket) => bucket.id !== "none");
    const buckets = [...(view.order === "desc" ? [...dated].reverse() : dated), DATE_BUCKETS.find((bucket) => bucket.id === "none")];
    return buckets
      .map((bucket) => ({ id: `lesson-date:${bucket.id}`, label: LESSON_BUCKET_LABELS[bucket.id] || bucket.label, defaultCollapsed: Boolean(bucket.collapsed), items: sorted.filter((lesson) => lesson.bucket === bucket.id) }))
      .filter((group) => group.items.length);
  }

  function lessonReportStatus(report) {
    if (isNotRequired(report)) return `<span class="not-required-pill">対応不要</span>`;
    const digest = digestResolution(report);
    if (digest.state === "auto-complete") return `<span class="digest-pill">Dで補講完了</span>`;
    if (digest.state === "deferred") return `<span class="deferred-pill">補講は判定待ち</span>`;
    if (isPortalDone(report)) return `<span class="status-pill done">${esc(report.status || "完了")}</span>`;
    if (isManualComplete(report)) return `<span class="manual-pill">手動で完了</span>`;
    const type = isPortalPending(report) ? "pending" : isWaiting(report) ? "waiting" : "done";
    return `<span class="status-pill ${type}">${esc(report.status || "状態なし")}</span>`;
  }

  function lessonSummary(lesson) {
    if (!lesson.reports.length) return `<span class="lesson-state is-empty">課題なし</span>`;
    const pending = lesson.reports.filter(isEffectivelyPending).length;
    return pending
      ? `<span class="lesson-state is-pending">未対応 ${pending}件</span>`
      : `<span class="lesson-state is-done">${lesson.reports.length}件 整理済み</span>`;
  }

  // 授業回の行の左のチェックは、その回の課題の手動完了をまとめて切り替える。
  function lessonManualState(lesson) {
    const pending = lesson.reports.filter(isEffectivelyPending);
    const manual = lesson.reports.filter(isManualComplete);
    if (pending.length) return { action: "complete", label: `この回の未対応${pending.length}件をまとめて手動完了にする`, done: false };
    if (manual.length) return { action: "undo", label: `この回の手動完了${manual.length}件をまとめて解除する`, done: true };
    return { action: "", label: lesson.reports.length ? "この回に手動で完了にできる課題はありません" : "この回に課題はありません", done: lesson.reports.length > 0 };
  }

  function renderLessonRows(lessons) {
    return `<div class="task-list lesson-list">${lessons.map((lesson) => {
      const link = lessonLink(lesson);
      const selectable = !lesson.orphan;
      const selected = selectable && state.lessonSelection.has(lesson.key);
      const manual = lessonManualState(lesson);
      const date = lesson.context.date ? `授業日 ${formatDate(lesson.context.date)}` : "授業日未取得";
      const reports = lesson.reports.length
        ? `<ul class="lesson-reports">${lesson.reports.map((report) => {
          const href = reportLink(report);
          return `<li><span class="kind-pill">${esc(report.kind || "項目")}</span><span class="lesson-report-title">${href ? `<a href="${esc(href)}" target="_blank" rel="noreferrer">${esc(report.title || "名称なし")}</a>` : esc(report.title || "名称なし")}</span>${lessonReportStatus(report)}</li>`;
        }).join("")}</ul>`
        : "";
      const label = `${courseName(lesson.classId)} ${lessonTitle(lesson)}`;
      const split = ` data-split-row${manual.action ? ` data-split-left-lesson="${esc(lesson.key)}"` : ""}${selectable ? ` data-split-right="${esc(lesson.key)}"` : ""}`;
      return `<div class="task-row lesson-row has-lesson-pick${selected ? " is-picked" : ""}" data-lesson-key="${esc(lesson.key)}"${split}>
        <button class="task-check${manual.done ? " is-manual" : ""}" data-lesson-manual="${esc(lesson.key)}" type="button" aria-pressed="${manual.action === "undo"}" aria-label="${esc(manual.label)}" title="${esc(manual.label)}"${manual.action ? "" : " disabled"}>✓</button>
        <div class="row-main"><strong>${esc(lessonTitle(lesson))}</strong><span>${esc(courseName(lesson.classId))} · ${esc(date)}</span>${reports}</div>
        ${lessonSummary(lesson)}
        <div class="task-actions">${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">開く</a>` : ""}</div>
        ${selectable ? lessonPickControl(lesson.key, label) : `<span class="lesson-pick" aria-hidden="true"></span>`}
      </div>`;
    }).join("")}</div>`;
  }

  async function toggleLessonManual(key) {
    const lesson = filteredLessons().find((item) => item.key === key) || allLessons().find((item) => item.key === key);
    if (!lesson) return;
    const manualState = lessonManualState(lesson);
    if (!manualState.action) return;
    const completed = new Set(state.prefs.manualCompleted);
    const targets = manualState.action === "complete" ? lesson.reports.filter(isEffectivelyPending) : lesson.reports.filter(isManualComplete);
    keepInPlace(targets.map((report) => report.key));
    targets.forEach((report) => manualState.action === "complete" ? completed.add(report.key) : completed.delete(report.key));
    state.prefs.manualCompleted = [...completed];
    await savePreferences({ rerender: true });
    toast(manualState.action === "complete" ? `${targets.length}件を手動完了にしました` : `${targets.length}件の手動完了を解除しました`);
  }

  function renderLessonGroups(lessons) {
    const groups = groupLessons(lessons);
    if (!groups.length) return `<div class="empty-inline">該当する授業回はありません。授業回は「取得して保存」で集めます。</div>`;
    return `<div class="task-groups">${groups.map((group) => {
      const selectable = group.items.filter((lesson) => !lesson.orphan);
      const allSelected = selectable.length && selectable.every((lesson) => state.lessonSelection.has(lesson.key));
      const pending = group.items.reduce((total, lesson) => total + lesson.reports.filter(isEffectivelyPending).length, 0);
      const action = selectable.length ? `<button class="quiet-button task-group-bulk" data-lesson-select-group="${esc(group.id)}" data-select="${allSelected ? "off" : "on"}" type="button">${allSelected ? "選択を外す" : "この区切りを選択"}</button>` : "";
      return `<details class="task-group" data-task-group="${esc(group.id)}"${isTaskGroupCollapsed(group) ? "" : " open"}><summary><strong>${esc(group.label)}</strong><span class="task-group-count">${selectable.length}回</span><span class="task-group-meta">${pending ? `未対応 ${pending}件` : ""}</span>${action}</summary>${renderLessonRows(group.items)}</details>`;
    }).join("")}</div>`;
  }

  function renderLessonSaveBar() {
    const count = selectedLessons().length;
    if (!count) return "";
    return `<div class="lesson-save-bar"><span>${count}回を選択中</span><button class="primary-button" data-lesson-save-selected type="button">選択した${count}回の資料を保存</button><button class="quiet-button" data-lesson-clear type="button">選択を解除</button></div>`;
  }

  // 課題の行から選んだ回が授業回の一覧に無い場合も、科目と回のIDだけで保存できるようにする。
  function lessonsByKeys(keys) {
    const lessons = new Map(allLessons().map((lesson) => [lesson.key, lesson]));
    return keys.map((key) => {
      if (lessons.has(key)) return lessons.get(key);
      const [classId, directoryId] = String(key).split(":");
      return classId && directoryId && directoryId !== "@none" ? { key, classId, directoryId, title: "", lessonDate: "" } : null;
    }).filter((lesson) => lesson && !lesson.orphan);
  }

  function selectedLessons() {
    return lessonsByKeys([...state.lessonSelection]);
  }

  function setLessonSelection(keys, selected) {
    keys.forEach((key) => selected ? state.lessonSelection.add(key) : state.lessonSelection.delete(key));
    render();
  }

  function unwrapAjaxHtml(body) {
    try {
      const data = JSON.parse(body);
      if (typeof data === "string") return data;
      if (typeof data?.html === "string") return data.html;
      if (typeof data?.result?.html === "string") return data.result.html;
    } catch {
      // HTML 断片はそのまま扱う。
    }
    return body;
  }

  // 授業画面と同じ教材一覧APIを読むだけで、受講操作は行わない。
  async function fetchLessonMaterials(classId, directoryId, signal) {
    const response = await fetch(`${PORTAL_ORIGIN}/lms/`, {
      method: "POST",
      credentials: "include",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ action: "glexa_ajax_class_content_list", class_id: String(classId), directory_id: String(directoryId), view_type: "1" })
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return unwrapAjaxHtml(await response.text());
  }

  function splitHalf(row, clientX) {
    const rect = row.getBoundingClientRect();
    return clientX < rect.left + rect.width / 2 ? "left" : "right";
  }

  // カーソルのある側の半分を強調する。その側に操作が無いときは強調しない。
  let splitHoverRow = null;
  function updateSplitHover(event) {
    const row = event.target.closest?.("[data-split-row]") || null;
    if (splitHoverRow && splitHoverRow !== row) splitHoverRow.removeAttribute("data-hover-half");
    splitHoverRow = row;
    if (!row) return;
    const half = splitHalf(row, event.clientX);
    const active = half === "left" ? row.dataset.splitLeft || row.dataset.splitLeftLesson : row.dataset.splitRight;
    if (active) row.dataset.hoverHalf = half;
    else row.removeAttribute("data-hover-half");
  }

  // 既存の一括保存の画面を「配布物」の手順から開く。指定した回の配布物はすべて選択済みになる。
  function openLessonDownload(lessons, anchor) {
    if (!lessons.length) return;
    if (!globalThis.StudylogBulkDownload?.open) { toast("資料の保存画面を開けませんでした"); return; }
    const helpers = {
      origin: PORTAL_ORIGIN,
      academicYear: Number(state.snapshot?.academicYear) || academicYearOf({}),
      courseName,
      fetchMaterials: fetchLessonMaterials,
      context: {},
      slots: [],
      columns: []
    };
    const scope = { lessons: lessons.map((lesson) => ({ classId: lesson.classId, directoryId: lesson.directoryId, title: lessonTitle(lesson), date: lesson.lessonDate })) };
    globalThis.StudylogBulkDownload.open(anchor, scope, state.snapshot || {}, helpers).catch((error) => toast(`配布物を取得できませんでした。${error.message}`));
  }

  // 科目の成績一覧からクイズの結果を読む画面を開く。科目は今の絞り込みを初期値にする。
  function openQuizBulkExport(anchor) {
    if (!globalThis.StudylogQuizBulkExport?.open) { toast("クイズの解答の保存画面を開けませんでした"); return; }
    const source = array(state.snapshot?.reports);
    const courses = [...new Map([...source, ...array(state.snapshot?.courses)].filter((item) => item.classId).map((item) => [String(item.classId), courseName(item.classId)])).entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((a, b) => a.label.localeCompare(b.label, "ja"));
    const knownTests = source.filter((report) => /クイズ|テスト|試験|quiz|test/i.test(report.kind || ""));
    // 授業日は取得済みの授業回から出す。ファイル用に年月日、画面用に短い表記を渡す。
    const isoDate = (date) => date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}` : "";
    const lessons = allLessons().filter((lesson) => !lesson.orphan).map((lesson) => ({ classId: lesson.classId, directoryId: lesson.directoryId, title: lesson.title, date: isoDate(lesson.context.date), dateLabel: lesson.context.date ? formatDate(lesson.context.date) : "" }));
    globalThis.StudylogQuizBulkExport.open({ courses, course: taskView().course, knownTests, lessons, items: source, origin: PORTAL_ORIGIN, anchor });
  }

  async function bulkManualComplete(groupId) {
    const group = groupTasks(applyTaskFilters(pendingTasks())).find((item) => item.id === groupId);
    if (!group?.items.length) return;
    if (!confirm(`「${group.label}」の${group.items.length}件をすべて手動完了にします。手動完了の一覧からいつでも戻せます。`)) return;
    const keys = new Set(group.items.map((report) => report.key));
    keepInPlace(keys);
    state.prefs.manualCompleted = [...new Set([...state.prefs.manualCompleted, ...keys])];
    state.prefs.notRequired = state.prefs.notRequired.filter((key) => !keys.has(key));
    await savePreferences({ rerender: true });
    toast(`${group.items.length}件を手動完了にしました`);
  }

  function renderTaskInboxContent() {
    const pending = pendingTasks();
    const possibleNotRequiredCount = pending.filter((report) => report.possibleNotRequired).length;
    const manualCount = manualTasks().length;
    const notRequiredCount = notRequiredTasks().length;
    const source = taskSourceItems();
    const items = applyTaskFilters(source);
    const headings = {
      lessons: "授業回ごとの状況",
      pending: "スタログ上で未対応の項目",
      manual: "手動で完了した項目",
      "not-required": "対応不要にした項目"
    };
    const heading = headings[state.taskFilter] || headings.pending;
    const feedbackUnread = feedbackEntries().filter((entry) => entry.unread).length;
    const lessonCount = allLessons().filter((lesson) => !lesson.orphan && !lesson.archived).length;
    const filter = `<div class="filter-bar"><button class="filter-chip${state.taskFilter === "lessons" ? " is-active" : ""}" data-task-filter="lessons" type="button">授業回 ${lessonCount}</button><button class="filter-chip${state.taskFilter === "pending" ? " is-active" : ""}" data-task-filter="pending" type="button">未対応 ${pending.length}</button><button class="filter-chip${state.taskFilter === "manual" ? " is-active" : ""}" data-task-filter="manual" type="button">手動完了 ${manualCount}</button><button class="filter-chip${state.taskFilter === "not-required" ? " is-active" : ""}" data-task-filter="not-required" type="button">対応不要 ${notRequiredCount}</button><button class="filter-chip${state.taskFilter === "feedback" ? " is-active" : ""}${feedbackUnread ? " has-unread" : ""}" data-task-filter="feedback" type="button">返信 ${feedbackUnread}</button>${state.taskFilter === "pending" && possibleNotRequiredCount ? `<button class="secondary-button" data-mark-possible-not-required type="button">「対応不要の可能性」をまとめて確認（${possibleNotRequiredCount}件）</button>` : ""}</div>`;
    if (state.taskFilter === "feedback") return `${cardHead("先生からの返信", "", "report-feedback")}${filter}${renderFeedbackPanel()}`;
    if (state.taskFilter === "lessons") {
      const lessons = filteredLessons();
      const view = taskView();
      // 件数の行は絞り込みの有無によらず常に出し、絞り込みを変えても一覧の上端を動かさない。
      const visibleCount = lessons.filter((lesson) => !lesson.orphan).length;
      const note = `<p class="task-view-note">${view.course || view.kind || view.status ? `${visibleCount}回を表示中` : `全${visibleCount}回`}</p>`;
      // 選択中のバーは一覧の下端に重ねて出し、一覧の行を押し下げない。
      return `${cardHead(heading, "", "lesson-overview")}${filter}${taskViewControls()}${note}<div class="widget-task-scroll">${renderLessonGroups(lessons)}${renderLessonSaveBar()}</div>`;
    }
    const currentCount = (list) => list.filter(TASK_LISTS[state.taskFilter] || TASK_LISTS.pending).length;
    const shown = `<p class="task-view-note">${items.length === source.length ? `全${currentCount(source)}件` : `${currentCount(items)} / ${currentCount(source)}件を表示中`}</p>`;
    return `${cardHead(heading, "", "pending-inbox")}${filter}${taskViewControls()}${shown}<div class="widget-task-scroll">${renderTaskGroups(items, { bulk: state.taskFilter === "pending" })}${renderLessonSaveBar()}</div>`;
  }

  function renderTasks() {
    return pageHeader("課題を整理する") +
      `<div class="standard-grid tasks-page-grid">${renderDashboardCard({ cardId: "pending-overview", size: "large" })}</div>`;
  }

  function simulatorCourse() {
    const courses = courseStats().filter((course) => state.showArchivedAttendance || !course.archived);
    return courses.find((course) => String(course.classId) === String(state.simulatorCourseId)) || courses[0] || null;
  }

  function simulatorProjection(course, futureAbsences = state.simulatorAbsences) {
    if (!course) return null;
    const total = Number(course.totalLessons || 0);
    const attended = Number(course.attended || 0);
    const absent = Number(course.absent || 0);
    const publicAbsent = Number(course.publicAbsent || 0);
    const remaining = Math.max(0, total - attended - absent - publicAbsent);
    const selectedAbsences = clamp(Number(futureAbsences || 0), 0, remaining);
    const finalAttended = attended + publicAbsent + (remaining - selectedAbsences);
    return {
      remaining,
      selectedAbsences,
      rate: total ? finalAttended / total : 0,
      meetsRequirement: StudylogAttendanceRules.meetsRequirement(finalAttended, total)
    };
  }

  function renderSimulator() {
    const course = simulatorCourse();
    if (!course) return `<div class="empty-inline">科目データがありません。</div>`;
    const projection = simulatorProjection(course);
    const selectable = courseStats().filter((item) => state.showArchivedAttendance || !item.archived);
    return `<div class="simulator"><label>科目<select id="sim-course">${selectable.map((item) => `<option value="${esc(item.classId)}"${String(item.classId) === String(course.classId) ? " selected" : ""}>${esc(item.name)}${item.archived ? "（アーカイブ）" : ""}</option>`).join("")}</select></label><label>残り${projection.remaining}回のうち、今後休む回数</label><div class="stepper"><button data-sim-step="-1" type="button" aria-label="欠席回数を減らす">−</button><output id="sim-absence-label">${projection.selectedAbsences}回</output><button data-sim-step="1" type="button" aria-label="欠席回数を増やす">＋</button></div><input id="sim-absence" type="range" min="0" max="${projection.remaining}" value="${projection.selectedAbsences}"><div class="sim-result"><span><strong id="sim-rate">${Math.round(projection.rate * 100)}%</strong><small class="muted" style="display:block">残り全出席の場合</small></span><span id="sim-judgement" class="status-pill ${projection.meetsRequirement ? "done" : "pending"}">${projection.meetsRequirement ? "基準内" : "基準未満"}</span></div></div>`;
  }

  // Keep archived courses out of the simulator, including a previously selected one.
  function simulatorCourse() {
    const courses = courseStats().filter((course) => !course.archived);
    return courses.find((course) => String(course.classId) === String(state.simulatorCourseId)) || courses[0] || null;
  }

  function simCourseButton(course, selected) {
    const margin = course.margin === null ? "余裕 —" : course.margin < 0 ? "基準未満" : `あと${course.margin}回`;
    return `<button class="sim-course-button${selected ? " is-selected" : ""}" data-sim-course="${esc(course.classId)}" type="button" aria-pressed="${selected}"><strong>${esc(course.name)}</strong><span>${margin}</span></button>`;
  }

  function renderSimulator() {
    const course = simulatorCourse();
    if (!course) return `<div class="empty-inline">科目データがありません。</div>`;
    const projection = simulatorProjection(course);
    const courses = courseStats().sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, "ja"));
    const current = courses.filter((item) => !item.archived);
    const archived = courses.filter((item) => item.archived);
    const absenceButtons = Array.from({ length: projection.remaining + 1 }, (_, index) => `<button class="sim-absence-button${index === projection.selectedAbsences ? " is-selected" : ""}" data-sim-absence="${index}" type="button" aria-pressed="${index === projection.selectedAbsences}">${index}</button>`).join("");
    return `<div class="simulator"><div class="sim-field"><span class="sim-label">科目を選ぶ</span><div class="sim-course-list" role="listbox" aria-label="科目を選ぶ">${current.map((item) => simCourseButton(item, String(item.classId) === String(course.classId))).join("") || `<div class="empty-inline">実施中の科目はありません。</div>`}</div>${archived.length ? `<details class="sim-archives"${course.archived ? " open" : ""}><summary>アーカイブ ${archived.length}科目</summary><div class="sim-course-list">${archived.map((item) => simCourseButton(item, String(item.classId) === String(course.classId))).join("")}</div></details>` : ""}</div><div class="sim-field"><div class="sim-choice-heading"><span>今後休む回数</span><strong>残り${projection.remaining}回</strong></div><div class="sim-absence-buttons" role="group" aria-label="今後休む回数">${absenceButtons}</div></div><div class="sim-result"><span><strong id="sim-rate">${Math.round(projection.rate * 100)}%</strong><small class="muted">残り全出席の場合</small></span><span id="sim-absence-label" class="sim-selected-count">${projection.selectedAbsences}回休む</span><span id="sim-judgement" class="status-pill ${projection.meetsRequirement ? "done" : "pending"}">${projection.meetsRequirement ? "基準内" : "基準未満"}</span></div></div>`;
  }

  function updateSimulator(value) {
    const course = simulatorCourse();
    if (!course) return;
    const projection = simulatorProjection(course, value);
    state.simulatorAbsences = projection.selectedAbsences;
    const input = $("#sim-absence");
    if (input) input.value = projection.selectedAbsences;
    $$("[data-sim-absence]").forEach((button) => {
      const selected = Number(button.dataset.simAbsence) === projection.selectedAbsences;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
    const label = $("#sim-absence-label");
    if (label) label.textContent = `${projection.selectedAbsences}回休む`;
    const rate = $("#sim-rate");
    if (rate) rate.textContent = `${Math.round(projection.rate * 100)}%`;
    const judgement = $("#sim-judgement");
    if (judgement) {
      judgement.textContent = projection.meetsRequirement ? "基準内" : "基準未満";
      judgement.className = `status-pill ${projection.meetsRequirement ? "done" : "pending"}`;
    }
  }

  function renderSimulator() {
    const course = simulatorCourse();
    if (!course) return `<div class="empty-inline">科目データがありません。</div>`;
    const projection = simulatorProjection(course);
    const courses = courseStats().sort((a, b) => Number(a.archived) - Number(b.archived) || a.name.localeCompare(b.name, "ja"));
    const current = courses.filter((item) => !item.archived);
    const archived = courses.filter((item) => item.archived);
    const absenceButtons = Array.from({ length: projection.remaining + 1 }, (_, index) => `<button class="sim-absence-button${index === projection.selectedAbsences ? " is-selected" : ""}" data-sim-absence="${index}" type="button" aria-pressed="${index === projection.selectedAbsences}">${index}</button>`).join("");
    const courseButtons = (items) => items.map((item) => simCourseButton(item, String(item.classId) === String(course.classId))).join("");
    return `<div class="simulator"><div class="sim-field sim-course-picker-field"><span class="sim-label">科目を選ぶ</span><details class="sim-course-picker"><summary class="sim-course-summary"><strong>${esc(course.name)}</strong><span>${course.archived ? "アーカイブ · " : ""}${course.margin === null ? "余裕 —" : course.margin < 0 ? "基準未満" : `あと${course.margin}回`}</span></summary><div class="sim-course-menu" role="listbox" aria-label="科目を選ぶ">${current.length ? `<div class="sim-course-menu-section"><span>実施中</span>${courseButtons(current)}</div>` : ""}${archived.length ? `<div class="sim-course-menu-section"><span>アーカイブ</span>${courseButtons(archived)}</div>` : ""}</div></details></div><div class="sim-field"><div class="sim-choice-heading"><span>今後休む回数</span><strong>残り${projection.remaining}回</strong></div><div class="sim-absence-buttons" role="group" aria-label="今後休む回数">${absenceButtons}</div></div><div class="sim-result"><span><strong id="sim-rate">${Math.round(projection.rate * 100)}%</strong><small class="muted">残り全出席の場合</small></span><span id="sim-absence-label" class="sim-selected-count">${projection.selectedAbsences}回休む</span><span id="sim-judgement" class="status-pill ${projection.meetsRequirement ? "done" : "pending"}">${projection.meetsRequirement ? "基準内" : "基準未満"}</span></div></div>`;
  }

  function renderSimulator() {
    const course = simulatorCourse();
    if (!course) return `<div class="empty-inline">実施中の科目がありません。</div>`;
    const projection = simulatorProjection(course);
    const courses = courseStats().filter((item) => !item.archived).sort((a, b) => a.name.localeCompare(b.name, "ja"));
    const courseButtons = courses.map((item) => simCourseButton(item, String(item.classId) === String(course.classId))).join("");
    return `<div class="simulator"><div class="simulator-top"><div class="sim-counter-area"><div class="sim-counter" role="group" aria-label="今後休む回数"><button data-sim-step="-1" type="button" aria-label="休む回数を1減らす">−</button><input id="sim-absence" type="number" inputmode="numeric" min="0" max="${projection.remaining}" step="1" value="${projection.selectedAbsences}" aria-label="今後休む回数"><button data-sim-step="1" type="button" aria-label="休む回数を1増やす">＋</button></div><small class="sim-limit">残り${projection.remaining}回まで</small></div><details class="sim-course-picker"><summary class="sim-course-summary"><strong>${esc(course.name)}</strong><span>${course.margin === null ? "余裕 —" : course.margin < 0 ? "基準未満" : `あと${course.margin}回`}</span></summary><div class="sim-course-menu" role="listbox" aria-label="科目を選ぶ">${courses.length ? `<div class="sim-course-menu-section"><span>実施中</span>${courseButtons}</div>` : ""}</div></details></div><div class="sim-result"><span><strong id="sim-rate">${Math.round(projection.rate * 100)}%</strong><small class="muted">残り全出席の場合</small></span><span id="sim-judgement" class="status-pill ${projection.meetsRequirement ? "done" : "pending"}">${projection.meetsRequirement ? "基準内" : "基準未満"}</span></div></div>`;
  }

  function renderAbsenceSimulatorWidget() {
    return `${cardHead("欠席シミュレーター", "", "absence-simulator")}${renderSimulator()}`;
  }

  function renderAttendance() {
    const archivedCount = courseStats().filter((course) => course.archived).length;
    return pageHeader("出席の安全余裕", archiveToggle("attendance", archivedCount, state.showArchivedAttendance)) +
      `<div class="standard-grid">
        ${renderDashboardCard({ cardId: "attendance-summary", size: "medium" })}
        ${renderDashboardCard({ cardId: "absence-simulator", size: "medium" })}
        ${renderDashboardCard({ cardId: "absence-safety", size: "medium" })}
      </div>`;
  }

  function renderCourses() {
    const allCourses = courseStats();
    const currentYear = academicYearOf();
    const archivedCount = allCourses.filter((course) => course.academicYear === currentYear && course.archived).length;
    const years = [...new Set([currentYear, ...allCourses.map((course) => course.academicYear)])].sort((a, b) => b - a);
    return pageHeader("科目カルテ", archiveToggle("courses", archivedCount, state.showArchivedCourses), "course-file") +
      years.map((year) => {
        const courses = allCourses.filter((course) => course.academicYear === year && (year !== currentYear || state.showArchivedCourses || !course.archived)).sort((a, b) => a.name.localeCompare(b.name, "ja"));
        const grid = `<div class="course-grid standard-grid">${courses.map((course) => `<button class="course-card card-size-small${course.archived ? " is-archived" : ""}" style="--course-color:${colorForCourse(course.classId)};text-align:left" data-course-open="${esc(course.classId)}" data-course-year="${year}" type="button">${course.archived || course.term ? `<span class="kind-pill">${course.archived ? "アーカイブ" : esc(course.term)}</span>` : ""}<h2>${esc(course.name)}</h2><p>${esc(course.period || "実施期間未取得")} · ${course.directories.length}回を収集</p><div class="course-card-metrics"><div><strong>${course.hasAttendance ? `${Math.round(course.attendance * 100)}%` : "—"}</strong><span>出席扱い率${course.hasAttendance ? "" : "（未取得）"}</span></div><div><strong>${course.pending}</strong><span>未整理</span></div></div></button>`).join("") || `<div class="empty-inline">実施中の科目はありません。必要な場合はアーカイブを表示してください。</div>`}</div>`;
        return year === currentYear
          ? `<section class="course-year-section" data-academic-year="${year}"><h2>${year}年度</h2>${grid}</section>`
          : `<details class="course-year-section" data-academic-year="${year}"><summary>${year}年度 · ${courses.length}科目</summary>${grid}</details>`;
      }).join("");
  }

  function renderCourseDialog(classId, academicYear) {
    const course = courseStats().find((item) => String(item.classId) === String(classId) && (!academicYear || item.academicYear === Number(academicYear)));
    if (!course) return;
    const dialog = $("#course-dialog");
    dialog.dataset.currentClassId = classId;
    dialog.dataset.currentAcademicYear = course.academicYear;
    $("#course-dialog-heading").innerHTML = `<p class="eyebrow">${course.academicYear}年度</p><h2>${esc(course.name)}</h2>`;
    const displayRank = (report) => isEffectivelyPending(report) ? 0 : isDigestDeferred(report) ? 2 : 1;
    const reports = [...course.ownReports].sort((a, b) => displayRank(a) - displayRank(b));
    const recent = [...course.directories].filter((item) => item.lessonDate).sort((a, b) => String(b.lessonDate).localeCompare(String(a.lessonDate))).slice(0, 8);
    $("#course-dialog-body").innerHTML = `<div class="metric-row three"><div class="metric"><strong>${course.hasAttendance ? `${Math.round(course.attendance * 100)}%` : "—"}</strong><span>出席扱い率${course.hasAttendance ? "" : "（未取得）"}</span></div><div class="metric"><strong>${course.margin ?? "—"}</strong><span>欠席余裕</span></div><div class="metric"><strong>${course.pending}</strong><span>未整理</span></div></div><div class="bento-grid standard-grid" style="margin-top:14px"><section class="card flat card-size-large">${cardHead("課題・テスト")}${renderTaskRows(reports, { showBadges: false })}</section><section class="card flat card-size-medium">${cardHead("最近の授業回", `${course.directories.length}回を収集`)}<div class="timeline">${recent.map((item) => `<div class="timeline-row"><span class="timeline-date">${esc(formatDate(item.lessonDate))}</span><span class="timeline-axis"></span><div class="timeline-content"><strong>${esc(item.title || `第${item.lessonNumber || "?"}回`)}</strong></div></div>`).join("") || `<div class="empty-inline">日付つき授業回がありません。</div>`}</div></section></div>`;
    if (!dialog.open) dialog.showModal();
  }

  // 縦帯に並べるページ数の上限。超えた分は「…」の中に入れ、並び順は「ページを整理」で変える。
  const MAX_RAIL_PAGES = 6;

  function navIcon(value) {
    const icon = dashboardIcon(value);
    return StudylogDashboardIcons.hasRailSvg(icon.id)
      ? `<span class="rail-icon">${StudylogDashboardIcons.railSvg(icon.id)}</span>`
      : `<span class="dashboard-icon">${esc(icon.glyph)}</span>`;
  }

  function renderNavigation() {
    const nav = $("#main-nav");
    const managing = state.pageManageMode;
    nav.classList.toggle("is-organizing", managing);
    $(".sidebar").classList.toggle("is-expanded", managing);
    $(".app-shell").classList.toggle("is-organizing-pages", managing);
    const pageIds = state.prefs.pageOrder.filter((pageId) => pageMetadata(pageId));
    const railIds = managing ? pageIds : pageIds.slice(0, MAX_RAIL_PAGES);
    const overflowIds = managing ? [] : pageIds.slice(MAX_RAIL_PAGES);
    const entries = railIds.map((pageId) => {
      const page = pageMetadata(pageId);
      const isStartPage = pageId === state.prefs.startPageId;
      return `<div class="nav-entry${pageId === state.view ? " is-active" : ""}" data-page-entry="${esc(pageId)}"${managing ? " draggable=\"true\"" : ""}>
        ${managing ? `<span class="nav-drag-handle" aria-hidden="true">⠿</span>` : ""}
        <button class="nav-item rail-button${pageId === state.view ? " is-active" : ""}" data-view="${esc(pageId)}" data-tooltip="${esc(page.name)}" type="button"${pageId === state.view ? ' aria-current="page"' : ""}>${navIcon(page.icon)}<strong>${esc(page.name)}</strong></button>
        ${managing ? `<span class="nav-order-buttons"><button class="nav-start-button${isStartPage ? " is-selected" : ""}" data-set-start-page type="button" aria-label="${esc(page.name)}を開始タブに設定" aria-pressed="${isStartPage}" title="開始タブに設定">★</button>${customPage(pageId) ? `<button data-edit-custom-page="${esc(pageId)}" type="button" aria-label="${esc(page.name)}の名前とアイコンを編集" title="名前・アイコンを編集">${NAV_EDIT_ICON}</button><button class="nav-delete-button" data-delete-custom-page="${esc(pageId)}" type="button" aria-label="${esc(page.name)}を削除" title="ページを削除">${NAV_DELETE_ICON}</button>` : ""}</span>` : ""}
      </div>`;
    }).join("");
    nav.innerHTML = entries + (managing ? `<p class="nav-start-help"><span aria-hidden="true">★</span> ダッシュボードを開いた時に表示</p>` : "");

    const moreButton = $("#open-more-pages");
    moreButton.hidden = !overflowIds.length;
    moreButton.classList.toggle("is-active", overflowIds.includes(state.view));
    $("#more-pages-menu").innerHTML = overflowIds.map((pageId) => {
      const page = pageMetadata(pageId);
      return `<button role="menuitem" class="${pageId === state.view ? "is-active" : ""}" data-view="${esc(pageId)}" type="button">${navIcon(page.icon)}<span>${esc(page.name)}</span></button>`;
    }).join("");
    if (!overflowIds.length) closeRailMenus();

    $("#page-nav-actions").hidden = !managing;
    $("#organize-pages [data-menu-label]").textContent = managing ? "整理を終了" : "ページを整理";
  }

  function closeRailMenus(except = null) {
    $$(".rail-menu").forEach((menu) => {
      if (menu === except) return;
      menu.hidden = true;
      $(`[aria-controls="${menu.id}"]`)?.setAttribute("aria-expanded", "false");
    });
  }

  function toggleRailMenu(button) {
    const menu = $(`#${button.getAttribute("aria-controls")}`);
    const open = menu.hidden;
    closeRailMenus(menu);
    menu.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    if (open) menu.querySelector("button")?.focus();
  }

  function fillRailIcons() {
    $$("[data-rail-icon]").forEach((slot) => { slot.innerHTML = StudylogDashboardIcons.railSvg(slot.dataset.railIcon); });
  }

  function setPageManageMode(managing) {
    state.pageManageMode = managing;
    renderNavigation();
  }

  function widgetSizeControls(card, definition) {
    return Object.entries(SIZE_SPECS).map(([size, spec]) => {
      const allowed = definition.allowedSizes.includes(size);
      return `<button class="widget-size-button${card.size === size ? " is-selected" : ""}" data-card-size="${size}" type="button"${allowed ? "" : " disabled"} title="${allowed ? `${spec.label}サイズに変更` : `${spec.label}サイズは使用できません`}">${spec.label}</button>`;
    }).join("");
  }

  function renderDashboardCard(card, custom = false, cardIndex = -1) {
    const definition = cardDefinition(card.cardId);
    if (!definition) return "";
    const spec = SIZE_SPECS[card.size];
    const editing = custom && state.layoutEditMode;
    const editor = editing
      ? `<div class="widget-editor"><span class="widget-drag-handle" aria-hidden="true">⠿</span><span class="widget-editor-label">${esc(spec.label)} · ${spec.columns}×${spec.rows} · 列${card.x}/行${card.y}</span><div class="widget-size-controls">${widgetSizeControls(card, definition)}</div><button class="widget-remove-button" data-remove-card="${cardIndex}" type="button" aria-label="${esc(definition.name)}を取り除く">×</button></div>`
      : "";
    const placement = custom ? ` style="grid-column:${card.x} / span ${spec.columns};grid-row:${card.y} / span ${spec.rows}" data-custom-card="${esc(card.cardId)}" data-custom-card-index="${cardIndex}"` : "";
    return `<section class="card custom-widget custom-widget-${card.size} card-size-${card.size} ${definition.tone || ""}${editing ? " is-editing" : ""}" data-dashboard-card="${esc(card.cardId)}"${placement}${editing ? ' draggable="true"' : ""}>${editor}<div class="custom-widget-content">${definition.render(card.size)}</div></section>`;
  }

  function renderCustomPage(page) {
    // 「配置を編集」は右端に置いたままにし、編集中だけのボタンはその左に出す（押したボタンを動かさない）。
    const actions = `${state.layoutEditMode ? `<button class="secondary-button" data-edit-custom-page="${esc(page.id)}" type="button">名前・アイコン</button><button class="primary-button" data-open-card-catalog type="button">＋ カードを追加</button>` : ""}<button class="${state.layoutEditMode ? "primary-button" : "secondary-button"}" data-toggle-layout-edit type="button">${state.layoutEditMode ? "編集を終了" : "配置を編集"}</button>`;
    const empty = state.layoutEditMode
      ? `<div class="custom-page-empty"><span>＋</span><h2>最初のカードを追加する</h2><button class="primary-button" data-open-card-catalog type="button">カードを追加</button></div>`
      : `<div class="custom-page-empty"><span>◇</span><h2>まだカードがありません</h2><button class="primary-button" data-toggle-layout-edit type="button">配置を編集</button></div>`;
    const rows = StudylogDashboardLayout.gridRows(page.cards, state.layoutEditMode ? 6 : 1);
    const spatialCards = page.cards.map((card, index) => ({ card, index })).sort((a, b) => a.card.y - b.card.y || a.card.x - b.card.x);
    return pageHeader(`${iconGlyph(page.icon)} ${page.name}`, actions) +
      (page.cards.length ? `<div class="custom-grid${state.layoutEditMode ? " is-editing" : ""}" style="--custom-grid-rows:${rows}">${spatialCards.map(({ card, index }) => renderDashboardCard(card, true, index)).join("")}</div>` : empty);
  }

  function openPageSettings(pageId = "") {
    const page = customPage(pageId);
    $("#page-settings-title").textContent = page ? "ページを編集" : "ページを追加";
    $("#page-settings-id").value = page?.id || "";
    renderPageIconPicker(page?.icon || "dashboard");
    $("#page-settings-name").value = page?.name || "";
    $("#delete-custom-page").hidden = !page;
    $("#page-settings-dialog").showModal();
    $("#page-settings-name").focus();
  }

  async function savePageSettings(event) {
    event.preventDefault();
    const pageId = $("#page-settings-id").value;
    const name = $("#page-settings-name").value.trim().slice(0, 24);
    const icon = dashboardIcon($("#page-settings-icon").value).id;
    if (!name || !icon) return toast("ページ名とアイコンを入力してください");
    const existing = customPage(pageId);
    if (existing) {
      existing.name = name;
      existing.icon = icon;
    } else {
      const id = StudylogDashboardLayout.createPageId(state.prefs.pageOrder);
      state.prefs.customPages.push({ id, name, icon, cards: [] });
      state.prefs.pageOrder.push(id);
      state.prefs.lastPageId = id;
      state.view = id;
    }
    $("#page-settings-dialog").close();
    await savePreferences({ rerender: true });
    toast(existing ? "ページ情報を変更しました" : "新しいページを追加しました");
  }

  async function deleteCustomPage(pageId = $("#page-settings-id").value) {
    const page = customPage(pageId);
    if (!page || !confirm(`「${page.name}」を削除しますか？`)) return;
    state.prefs.customPages = state.prefs.customPages.filter((item) => item.id !== pageId);
    state.prefs.pageOrder = state.prefs.pageOrder.filter((id) => id !== pageId);
    if (state.prefs.startPageId === pageId) {
      state.prefs.startPageId = state.prefs.pageOrder.includes("home") ? "home" : state.prefs.pageOrder[0];
    }
    if (state.view === pageId) state.view = state.prefs.pageOrder[0] || "home";
    state.prefs.lastPageId = state.view;
    state.layoutEditMode = false;
    if ($("#page-settings-dialog").open) $("#page-settings-dialog").close();
    await savePreferences({ rerender: true });
    toast("ページを削除しました");
  }

  function openCardCatalog() {
    const page = customPage();
    if (!page) return;
    $("#card-catalog-list").innerHTML = cardDefinitions().map((definition) => {
      const placedCount = page.cards.filter((card) => card.cardId === definition.id).length;
      const sizes = definition.allowedSizes.map((size) => SIZE_SPECS[size].label).join("・");
      return `<article class="widget-catalog-item"><div class="widget-catalog-icon dashboard-icon">${esc(iconGlyph(definition.icon))}</div><div><h3>${esc(definition.name)}</h3><p>${esc(definition.description)}</p><small>配置枚数: ${placedCount}枚 · サイズ: ${esc(sizes)}</small></div><button class="primary-button" data-add-card="${esc(definition.id)}" type="button">追加</button></article>`;
    }).join("");
    $("#card-catalog-dialog").showModal();
  }

  async function addCard(cardId) {
    const page = customPage();
    const definition = cardDefinition(cardId);
    if (!page || !definition) return;
    const position = StudylogDashboardLayout.findOpenPosition(page.cards, definition.defaultSize);
    page.cards.push({ cardId, size: definition.defaultSize, ...position });
    $("#card-catalog-dialog").close();
    await savePreferences({ rerender: true });
    toast(`${definition.name}を追加しました`);
  }

  async function removeCard(cardIndex) {
    const page = customPage();
    if (!page || !page.cards[cardIndex]) return;
    page.cards.splice(cardIndex, 1);
    await savePreferences({ rerender: true });
    toast("カードをページから取り除きました");
  }

  async function changeCardSize(cardIndex, size) {
    const page = customPage();
    const card = page?.cards[cardIndex];
    const definition = cardDefinition(card?.cardId);
    if (!card || !definition?.allowedSizes.includes(size)) return;
    const candidate = { ...card, size };
    const moved = !StudylogDashboardLayout.isPositionFree(page.cards, candidate, card);
    const position = moved ? StudylogDashboardLayout.findOpenPosition(page.cards, size, candidate, card) : { x: card.x, y: card.y };
    card.size = size;
    card.x = position.x;
    card.y = position.y;
    await savePreferences({ rerender: true });
    if (moved) toast("サイズ変更後に収まる空き位置へ移動しました");
  }

  async function savePageOrder(pageOrder) {
    const unchanged = pageOrder.length === state.prefs.pageOrder.length && pageOrder.every((id, index) => id === state.prefs.pageOrder[index]);
    if (!unchanged) {
      state.prefs.pageOrder = pageOrder;
      await savePreferences();
    }
    renderNavigation();
  }

  // ドラッグ中のページを除いた並びで、ポインターより下にある最初のページの前へグレーの枠を置く。
  function placePageDropPlaceholder(clientY) {
    const nav = $("#main-nav");
    const placeholder = nav.querySelector(".nav-drop-placeholder");
    if (!placeholder) return;
    const entries = [...nav.querySelectorAll("[data-page-entry]:not(.is-drag-source)")];
    const before = entries.find((entry) => {
      const rect = entry.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    if (before) {
      if (placeholder.nextElementSibling !== before) nav.insertBefore(placeholder, before);
    } else if (entries.length && entries.at(-1).nextElementSibling !== placeholder) {
      entries.at(-1).after(placeholder);
    }
  }

  function pageOrderFromPlaceholder() {
    return [...$("#main-nav").children].flatMap((node) => {
      if (node.classList.contains("nav-drop-placeholder")) return [draggedPageId];
      if (node.matches("[data-page-entry]:not(.is-drag-source)")) return [node.dataset.pageEntry];
      return [];
    });
  }

  function cleanupPageDrag() {
    draggedPageId = null;
    $$("#main-nav .nav-drop-placeholder").forEach((node) => node.remove());
    $$("#main-nav .is-drag-source").forEach((entry) => entry.classList.remove("is-drag-source"));
  }

  async function moveCard(cardIndex, x, y) {
    const page = customPage();
    const card = page?.cards[cardIndex];
    if (!card) return;
    const candidate = { ...card, x, y };
    if (!StudylogDashboardLayout.isPositionFree(page.cards, candidate, card)) return toast("その位置には別のカードがあります");
    card.x = x;
    card.y = y;
    await savePreferences({ rerender: true });
  }

  function cardDropPosition(event, grid, card) {
    const bounds = grid.getBoundingClientRect();
    const styles = getComputedStyle(grid);
    const columnGap = Number.parseFloat(styles.columnGap) || 0;
    const rowGap = Number.parseFloat(styles.rowGap) || 0;
    return StudylogDashboardLayout.pointToGridPosition({
      pointerX: event.clientX,
      pointerY: event.clientY,
      gridLeft: bounds.left,
      gridTop: bounds.top,
      gridWidth: bounds.width,
      columnGap,
      rowGap,
      offsetX: draggedCardOffset.x,
      offsetY: draggedCardOffset.y,
      size: card.size
    });
  }

  function updateCardDropPreview(event, grid) {
    const page = customPage();
    const card = page?.cards[draggedCardIndex];
    if (!card || !cardDropPreview) return null;
    const spec = SIZE_SPECS[card.size];
    const position = cardDropPosition(event, grid, card);
    const candidate = { ...card, ...position };
    const valid = StudylogDashboardLayout.isPositionFree(page.cards, candidate, card);
    cardDropPreview.style.gridColumn = `${position.x} / span ${spec.columns}`;
    cardDropPreview.style.gridRow = `${position.y} / span ${spec.rows}`;
    cardDropPreview.classList.toggle("is-invalid", !valid);
    cardDropPreview.dataset.x = String(position.x);
    cardDropPreview.dataset.y = String(position.y);
    cardDropPreview.dataset.valid = String(valid);
    const requiredRows = Math.max(Number(grid.style.getPropertyValue("--custom-grid-rows")) || 6, position.y + spec.rows - 1);
    grid.style.setProperty("--custom-grid-rows", String(requiredRows));
    return { ...position, valid };
  }

  function createTransparentDragImage(event) {
    const element = document.createElement("span");
    element.style.cssText = "position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0";
    document.body.append(element);
    event.dataTransfer.setDragImage(element, 0, 0);
    setTimeout(() => element.remove());
  }

  function cleanupCardDrag() {
    draggedCardIndex = null;
    draggedCardOffset = { x: 0, y: 0 };
    cardDropPreview?.remove();
    cardDropPreview = null;
    $$(".custom-widget.is-dragging").forEach((card) => card.classList.remove("is-dragging"));
  }

  function updateTopbar() {
    $("#topbar-freshness").textContent = snapshotReady() ? `最終取得 ${formatDateTime(state.snapshot.collectedAt)}` : "データ未読込";
    $("#topbar-updated").textContent = snapshotReady() ? `最終取得 ${formatDateTime(state.snapshot.collectedAt)}` : "";
  }

  // 描き直すと一覧の中のスクロールが先頭に戻るため、同じ一覧には位置を引き継ぐ。タブを替えた一覧は先頭から出す。
  const KEPT_SCROLL_SELECTOR = ".widget-task-scroll, .widget-list, .widget-table-scroll";

  function render() {
    const scope = `${state.view}|${state.taskFilter}`;
    if (scope !== state.keptScope) {
      state.kept.clear();
      state.keptScope = scope;
    }
    hideFeatureInfo();
    updateTopbar();
    if (!pageExists(state.view)) state.view = state.prefs.pageOrder[0] || "home";
    renderNavigation();
    const topbarPageHeader = $("#topbar-page-header");
    if (!snapshotReady()) {
      topbarPageHeader.replaceChildren();
      topbarPageHeader.hidden = true;
      $("#topbar-default").hidden = false;
      $("#app-view").replaceChildren($("#empty-state-template").content.cloneNode(true));
      return;
    }
    const renderers = { home: renderHome, tasks: renderTasks, attendance: renderAttendance, courses: renderCourses };
    const page = customPage();
    const scrolled = new Map($$(KEPT_SCROLL_SELECTOR).map((element) => [element.dataset.scrollKey, [element.scrollTop, element.scrollLeft]]));
    $("#app-view").innerHTML = page ? renderCustomPage(page) : (renderers[state.view] || renderHome)();
    topbarPageHeader.replaceChildren($("#app-view .page-header"));
    topbarPageHeader.hidden = false;
    $("#topbar-default").hidden = true;
    restoreScroll(scrolled);
  }

  // キーは描いた時点で要素に持たせる。絞り込みは、描き直す前に state の方が先に変わるため。
  function restoreScroll(scrolled) {
    $$(KEPT_SCROLL_SELECTOR).forEach((element, index) => {
      const card = element.closest("[data-dashboard-card]")?.dataset.dashboardCard || "";
      const filter = element.matches(".widget-task-scroll") ? state.taskFilter : "";
      element.dataset.scrollKey = `${state.view}|${card}|${filter}|${index}`;
      const position = scrolled.get(element.dataset.scrollKey);
      if (position) [element.scrollTop, element.scrollLeft] = position;
    });
  }

  async function setView(view) {
    if (!pageExists(view)) return;
    state.view = view;
    state.prefs.lastPageId = view;
    state.layoutEditMode = false;
    $(".sidebar").classList.remove("is-open");
    window.scrollTo({ top: 0, behavior: "smooth" });
    render();
    await savePreferences();
  }

  async function setStartPage(pageId) {
    if (!pageExists(pageId)) return;
    state.prefs.startPageId = pageId;
    await savePreferences();
    renderNavigation();
    toast(`「${pageMetadata(pageId).name}」を開始タブに設定しました`);
  }

  const ATTENDANCE_WATCH_STATE_KEY = "studylogAttendanceWatchStateV1";

  function attendanceWatchPrefs() {
    return normalizeAttendanceWatch(state.prefs.attendanceWatch);
  }

  async function requestExtensionPermission(query) {
    if (!globalThis.chrome?.permissions) return false;
    try {
      if (await chrome.permissions.contains(query)) return true;
      return await chrome.permissions.request(query);
    } catch {
      return false;
    }
  }

  function attendanceProbeSummary(probes) {
    if (!probes.length) return `<p class="help-text">まだ確認の記録がありません。トップページで時間割を取得したあとは、授業の時間帯に確認の履歴が残ります。</p>`;
    const rows = probes.slice(-12).reverse().map((probe) => {
      const time = new Date(probe.at).toLocaleString("ja-JP", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", ...JAPAN_TIME });
      const outcome = probe.outcome === "open" ? "受付を検知" : probe.outcome === "error" ? "取得に失敗" : "変化なし";
      const detail = [
        probe.mode === "screen" ? `画面判定: ${probe.screenState}` : `受付状態: ${probe.screenState || "不明"}`,
        probe.signatureChanged ? "ボタンの表示が変化" : probe.hasBaseline === false ? "基準を記録" : "",
        probe.detail || ""
      ].filter(Boolean).join(" / ");
      return `<tr><td>${esc(time)}</td><td>${esc(courseNameById(probe.classId))}</td><td>${esc(outcome)}</td><td>${esc(detail)}</td></tr>`;
    }).join("");
    return `<div class="attendance-probe-log"><table><thead><tr><th>時刻</th><th>科目</th><th>結果</th><th>内訳</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  function courseNameById(classId) {
    return array(state.snapshot?.courses).find((course) => String(course.classId) === String(classId))?.name || `科目 ${classId ?? "不明"}`;
  }

  const ATTENDANCE_REASON_LABELS = Object.freeze({
    disabled: "見張りは無効です",
    snoozed: "今日は停止中です",
    "no-lesson": "今日の時間割に授業がありません。トップ画面で時間割を取得すると対象になります",
    "outside-window": "いまは授業時間外です",
    detected: "この授業回では受付を検知済みです",
    completed: "この授業回では出席済みを確認しました",
    failed: "取得に続けて失敗したため、この授業回は諦めました",
    budget: "この授業回の確認回数が上限に達しました",
    backoff: "取得に失敗したため、少し待っています",
    interval: "確認したばかりです。次の確認を待っています"
  });

  const clockLabel = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

  function attendanceWatchStatus(watchState) {
    const settings = attendanceWatchPrefs();
    const blocks = watchState?.blocks || {};
    const slots = array(state.snapshot?.timetableSlots);
    const now = dashboardNow();
    const plan = StudylogAttendanceWatchRules.plan({
      now: now.valueOf(),
      slots,
      periodTimes: PERIOD_TIMES,
      state: blocks,
      enabled: settings.enabled,
      snoozedUntil: settings.snoozedUntil
    });
    const { date: today, minutes } = schoolClock(now);
    const todaysBlocks = StudylogAttendanceWatchRules.blocks(slots, PERIOD_TIMES, today);
    const upcoming = todaysBlocks.find((block) => StudylogAttendanceWatchRules.windowFor(block).openMinutes > minutes);
    const active = plan.block || todaysBlocks.find((block) => {
      const bounds = StudylogAttendanceWatchRules.windowFor(block);
      return bounds.openMinutes <= minutes && minutes < bounds.closeMinutes;
    });
    const lastChecked = active ? blocks[active.key]?.lastCheckedAt : null;
    return {
      watching: plan.watching,
      headline: plan.watching ? "監視中です" : ATTENDANCE_REASON_LABELS[plan.reason] || "監視していません",
      nextLine: upcoming
        ? `次の監視は ${clockLabel(StudylogAttendanceWatchRules.windowFor(upcoming).openMinutes)} から（${esc(courseNameById(upcoming.classId))}）`
        : active ? "この授業回の監視時間内です" : todaysBlocks.length ? "今日の授業はすべて終わりました" : "",
      lastLine: lastChecked ? `最後の確認: ${new Date(lastChecked).toLocaleTimeString("ja-JP", JAPAN_TIME)}` : "",
      todaysBlocks
    };
  }

  function attendanceProbeCourses() {
    const todayIds = new Set(array(state.snapshot?.timetableSlots).filter((slot) => slot.date === schoolClock().date).map((slot) => String(slot.classId)));
    const courses = array(state.snapshot?.courses).map((course) => ({ classId: String(course.classId), name: course.name }));
    return [...courses].sort((left, right) => Number(todayIds.has(right.classId)) - Number(todayIds.has(left.classId)));
  }

  // 画面そのものを調べる旧screen方式だけは、スタログのタブで読み取る。
  async function askStudylogTab(type, classId) {
    if (!globalThis.chrome?.tabs) throw new Error("この画面からは確認できません。");
    const tabs = await chrome.tabs.query({ url: `${PORTAL_ORIGIN}/lms/*` });
    if (!tabs.length) throw new Error("スタログのタブを開いてから、もう一度押してください。");
    const preferred = tabs.find((tab) => tab.url?.includes(`/lms/class/${classId}/`)) || tabs[0];
    const response = await chrome.tabs.sendMessage(preferred.id, { type, classId });
    if (!response) throw new Error("スタログのタブが応答しません。ページを再読み込みしてください。");
    if (!response.ok) throw new Error(response.error || "確認できませんでした。");
    return response.result;
  }

  async function askAttendanceBackground(type, classId) {
    if (!globalThis.chrome?.runtime?.sendMessage) throw new Error("この画面からは確認できません。");
    const response = await chrome.runtime.sendMessage({ type, classId });
    if (!response?.ok) throw new Error(response?.error || "確認できませんでした。");
    return response.result;
  }

  const probeAttendanceNow = (classId) => attendanceWatchPrefs().mode === "screen"
    ? askStudylogTab("studylog-bridge:attendance-probe", classId)
    : askAttendanceBackground("studylog-bridge:attendance-background-probe", classId);

  const ATTENDANCE_SCREEN_LABELS = Object.freeze({
    open: "受付中と判定しました",
    closed: "受付していないと判定しました",
    done: "出席済みと判定しました",
    unknown: "判定できませんでした（この状態では通知しません）"
  });

  const ATTENDANCE_ENTRY_LABELS = Object.freeze({
    open: "受付中です。いま出席確認に応じられます。",
    quiet: "受付はありません（新たな出席確認は行われていません）。",
    unknown: "スタログが想定と違う応答を返しました。この状態では通知しません。"
  });

  function attendanceEntryLine(entryCheck) {
    if (!entryCheck) return "";
    if (!entryCheck.ok) return `<p><strong>受付状態: 確認できませんでした</strong>（${esc(entryCheck.error || "")}）</p>`;
    return `<p><strong>受付状態: ${esc(ATTENDANCE_ENTRY_LABELS[entryCheck.state] || entryCheck.state)}</strong><br><span class="help-text">スタログが返した値: <code>is_accepted = ${esc(entryCheck.isAccepted || "(なし)")}</code></span></p>`;
  }

  function attendanceFactsText(facts) {
    if (!facts) return "見ていません";
    if (facts.loginScreen) return `ログイン画面が返りました（${facts.url}）`;
    if (!facts.entry) return `出席確認ボタンが見つかりません（タイトル: ${facts.title || "不明"}）`;
    const how = { clickable: "押せる要素", text: "文字列のみ", "text-ancestor": "文字列から親要素をたどって特定" }[facts.entry.via] || facts.entry.via;
    return `出席確認ボタンを見つけました（<${facts.entry.tag}> / ${facts.entry.label} / ${how}）`;
  }

  function attendanceSourceLine(label, facts) {
    if (!facts) return "";
    return `<li>${esc(label)}: ${esc(attendanceFactsText(facts))}</li>`;
  }

  // 結果を一度に渡せるようにする。氏名や学籍番号が混じりうる画面の抜粋だけは含めない。
  function attendanceProbeReport(result) {
    const entry = result.entryCheck;
    const lines = [
      `科目ID: ${result.classId || "(不明)"}`,
      entry?.ok
        ? `受付状態: ${ATTENDANCE_ENTRY_LABELS[entry.state] || entry.state} (is_accepted = ${entry.isAccepted || "(なし)"})`
        : `受付状態: 確認できませんでした (${entry?.error || "理由不明"})`,
      `表示中の画面: ${attendanceFactsText(result.live)}`,
      `取得したHTML: ${attendanceFactsText(result.fetched)}`,
      `出席確認の画面: ${result.screen ? ATTENDANCE_SCREEN_LABELS[result.screen.state] || result.screen.state : "開いていません"}`,
      `リンク先: ${result.entryUrl || "(リンクではありません)"}`,
      `署名: ${result.signature || "(なし)"}`
    ];
    const handlers = Object.entries(result.handlers || {});
    if (handlers.length) lines.push("", ...handlers.map(([name, source]) => `// ${name}\n${source}`));
    return lines.join("\n");
  }

  function attendanceReportBlock(result) {
    return `<pre class="attendance-probe-report" hidden>${esc(attendanceProbeReport(result))}</pre>`
      + `<button class="quiet-button" id="attendance-handler-copy" type="button">この結果をまとめてコピー</button>`;
  }

  function attendanceProbeMarkup(result, watchState) {
    if (result.background) return `<div class="attendance-probe-result"><p><strong>タブなし方式で受付状態を確認できました。</strong></p>${attendanceEntryLine(result.entryCheck)}<p class="help-text">本番の見張りと同じ、拡張機能の裏側から問い合わせました。出席の登録は行っていません。</p>${attendanceReportBlock(result)}</div>`;
    const usingEntry = attendanceWatchPrefs().mode !== "screen";
    const entryOk = Boolean(result.entryCheck?.ok);
    const foundLive = Boolean(result.live?.entry);
    const foundFetched = Boolean(result.fetched?.entry);
    const foundButton = foundLive || foundFetched;

    // 見出しは、見張りが実際に使っている判定材料を映す。
    // 「受付状態を問い合わせる」方式では、ボタンが見つかるかどうかは判定に関係しない。
    const headline = usingEntry
      ? entryOk ? "受付状態を確認できました。" : "受付状態を確認できませんでした。"
      : foundButton ? "出席確認ボタンを見つけました。" : "出席確認ボタンが見つかりませんでした。";

    const notes = [];
    if (!foundButton) {
      notes.push(usingEntry
        ? "出席確認ボタンは見つかりませんでしたが、いまの方式では判定に使っていないので支障ありません。ボタンはJavaScriptで描かれるため、その科目のトップページを開いているタブがないと見つかりません。"
        : result.fetched?.loginScreen
          ? "スタログにログインし直してから、もう一度お試しください。"
          : "画面の作りが想定と違う可能性があります。科目トップを開いた状態でもう一度押すと、表示中の画面からも探します。");
    }
    if (foundLive && !foundFetched) {
      notes.push("ボタンは表示中の画面にだけありました。JavaScriptで描かれているため、取得したHTMLの中には存在しません。");
    }
    if (usingEntry && result.fetched?.loginScreen) {
      notes.push("HTMLの取得ではログイン画面が返っています。受付状態の問い合わせはページ側の通信を使うため、こちらは影響を受けません。");
    }

    const handlers = Object.entries(result.handlers || {});
    const handlerText = handlers.map(([name, source]) => `// ${name}\n${source}`).join("\n\n");
    const handlerBlock = handlers.length
      ? `<details class="attendance-probe-excerpt"><summary>ボタンが呼ぶ処理（${handlers.length}件）</summary><p class="help-text">受付状態をどこへ問い合わせているかを知るための、ページ側の関数の中身です。実行はしていません。</p><pre class="attendance-handler-source">${esc(handlerText)}</pre></details>`
      : "";
    const excerpt = result.screen?.excerpt
      ? `<details class="attendance-probe-excerpt"><summary>読み取った画面の文言を見る</summary><p class="help-text">氏名や学籍番号が含まれる場合があります。共有する前に必ず確認してください。この抜粋は保存もコピーもされません。</p><p>${esc(result.screen.excerpt)}</p></details>`
      : "";
    const buttonDetail = foundButton
      ? `<p class="help-text">出席確認の画面: ${result.screen ? esc(ATTENDANCE_SCREEN_LABELS[result.screen.state] || result.screen.state) : "開けません（ボタンがリンクではなくJavaScriptで動くため）"}</p>
        <p class="help-text">リンク先: <code>${esc(result.entryUrl || "(リンクではありません)")}</code></p>
        <p class="help-text">署名: <code>${esc(result.signature)}</code></p>`
      : "";
    const survey = `<details class="attendance-probe-excerpt"${usingEntry ? "" : " open"}><summary>ボタンの探索結果${usingEntry ? "（参考）" : ""}</summary><ul class="attendance-probe-sources">${attendanceSourceLine("表示中の画面", result.live)}${attendanceSourceLine("取得したHTML", result.fetched)}</ul>${buttonDetail}</details>`;

    return `<div class="attendance-probe-result">
      <p><strong>${esc(headline)}</strong></p>
      ${attendanceEntryLine(result.entryCheck)}
      ${notes.map((line) => `<p class="help-text">${esc(line)}</p>`).join("")}
      ${survey}
      ${attendanceReportBlock(result)}
      ${handlerBlock}
      ${excerpt}
    </div>`;
  }

  async function renderAttendanceWatchDialog({ probeMarkup = "" } = {}) {
    const settings = attendanceWatchPrefs();
    const stored = await storageGet([ATTENDANCE_WATCH_STATE_KEY]);
    const watchState = stored[ATTENDANCE_WATCH_STATE_KEY] || {};
    const probes = array(watchState.probes);
    const snoozed = settings.snoozedUntil > dashboardNow().valueOf();
    const lessons = todayTimetableBlocks();
    const status = attendanceWatchStatus(watchState);
    let session = null;
    if (globalThis.chrome?.runtime?.sendMessage) {
      try { session = await chrome.runtime.sendMessage({ type: "studylog-bridge:attendance-status" }); } catch { session = { active: false }; }
    }
    if (settings.enabled && settings.mode === "entry" && session && !session.active) {
      status.watching = false;
      status.headline = "スタログのトップページを開いて時間割を取得してください";
      status.nextLine = "このChrome起動中は、まだタブなし監視を開始していません";
    } else if (settings.enabled && settings.mode === "entry" && session?.error) {
      status.watching = false;
      if (!Object.values(watchState.blocks || {}).some((block) => Number(block.failures || 0) >= StudylogAttendanceWatchRules.maxFailures)) status.headline = "受付状態を確認できていません";
      status.nextLine = esc(session.error);
    }
    const courses = attendanceProbeCourses();
    // 開いている間の描き直し（設定の切り替えなど）では、試した結果を消さない。消すと下の設定が上へずれる。
    const dialogOpen = $("#attendance-watch-dialog")?.open;
    const probeOutput = probeMarkup || (dialogOpen ? $("#attendance-probe-output")?.innerHTML || "" : "");
    const probeCourse = dialogOpen ? $("#attendance-probe-course")?.value : "";
    $("#attendance-watch-body").innerHTML = `
      <p class="help-text">今日の時間割にある科目だけを、授業開始5分前から終了10分後までのあいだ確認します。それ以外の時間は通信しません。受付を検知しても、出席の登録は行いません。必ず自分でスタログの「出席確認」を押してください。</p>
      <section class="attendance-watch-status" data-watching="${status.watching}">
        <strong>${esc(status.headline)}</strong>
        ${status.nextLine ? `<span>${status.nextLine}</span>` : ""}
        ${status.lastLine ? `<span>${esc(status.lastLine)}</span>` : ""}
      </section>
      <section class="attendance-watch-section">
        <h3>いま何が見えているか試す</h3>
        <p class="help-text">監視の時間帯でなくても、選んだ科目を1回だけ読み取って結果を表示します。「受付中として予行演習」を押すと、受付状態の問い合わせは本物のまま、その答えを受付中とみなして本番と同じ通知を一度だけ流します。どちらも表示と通知だけで、コードの送信も受付ボタンの押下も行いません。</p>
        <div class="attendance-probe-controls">
          <select id="attendance-probe-course">${courses.map((course) => `<option value="${esc(course.classId)}">${esc(course.name)}</option>`).join("") || `<option value="">科目が未取得です</option>`}</select>
          <button class="secondary-button" id="attendance-probe-run" type="button" ${courses.length ? "" : "disabled"}>今すぐ確認</button>
          <button class="secondary-button" id="attendance-rehearse" type="button" ${courses.length ? "" : "disabled"}>受付中として予行演習</button>
          <button class="quiet-button" id="attendance-notify-test" type="button">通知を試す</button>
        </div>
        <div id="attendance-probe-output">${probeOutput}</div>
      </section>
      <section class="attendance-watch-section">
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="enabled" ${settings.enabled ? "checked" : ""}><span><strong>見張りを有効にする</strong><small>推奨方式では、トップページで時間割を取得したあとは、スタログのタブを閉じてもChromeを終了するまで続きます。Chromeを起動し直したら、再びトップページを開いてください。${esc(lessons)}</small></span></label>
      </section>
      <section class="attendance-watch-section">
        <h3>確認のしかた</h3>
        <label class="attendance-watch-toggle"><input type="radio" name="attendance-watch-mode" data-attendance-mode="entry" ${settings.mode !== "screen" ? "checked" : ""}><span><strong>受付状態を問い合わせる（推奨）</strong><small>出席確認ボタンを押した時にスタログ自身が行う問い合わせと同じものを送り、返ってきた受付状態だけを読みます。受付フォームは開かず、コードの送信も受付の確定も行いません。</small></span></label>
        <label class="attendance-watch-toggle"><input type="radio" name="attendance-watch-mode" data-attendance-mode="screen" ${settings.mode === "screen" ? "checked" : ""}><span><strong>出席確認の画面まで開いて読む</strong><small>タブなし監視には対応していません。出席確認ボタンが普通のリンクである場合だけ使えます。この学校では機能しないため、推奨方式を選んでください。</small></span></label>
      </section>
      <section class="attendance-watch-section">
        <h3>知らせかた</h3>
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="desktop" ${settings.channels.desktop ? "checked" : ""}><span><strong>デスクトップ通知</strong><small>Chromeの通知を出します。通知を押すとその科目のページを開きます。</small></span></label>
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="sound" ${settings.channels.sound ? "checked" : ""}><span><strong>音を鳴らす</strong><small>3回まで繰り返します。授業ページを開いている場合の扱いは、下の設定で切り替えられます。</small></span></label>
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="notifyWhileViewing" ${settings.notifyWhileViewing ? "checked" : ""}><span><strong>授業ページを開いていても通知する</strong><small>対象の授業ページを見ていても、デスクトップ通知・音・Slack・Discordを通常どおり送ります。</small></span></label>
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="slack" ${settings.channels.slack ? "checked" : ""} ${settings.slack ? "" : "disabled"}><span><strong>Slackへ送る</strong><small>スマートフォンで受け取れます。送るのは科目名・時限・リンクだけです。${settings.slack ? "" : "下の「通知の送り先」で先に連携してください。"}</small></span></label>
        <label class="attendance-watch-toggle"><input type="checkbox" data-attendance-watch="discord" ${settings.channels.discord ? "checked" : ""} ${settings.discord ? "" : "disabled"}><span><strong>Discordへ送る</strong><small>Slackと同じ内容を、Discordのチャンネルへも送ります。${settings.discord ? "" : "下の「通知の送り先」で先に連携してください。"}</small></span></label>
      </section>
      <section class="attendance-watch-section">
        <h3>通知の送り先</h3>
        ${connectionSummaryMarkup()}
      </section>
      <div class="modal-actions">
        <button class="secondary-button" id="attendance-watch-snooze" type="button">${snoozed ? "今日の停止を解除" : "今日はもう鳴らさない"}</button>
        <button class="quiet-button" id="attendance-watch-copy" type="button">記録をコピー</button>
      </div>
      <section class="attendance-watch-section">
        <h3>確認の記録</h3>
        ${attendanceProbeSummary(probes)}
      </section>`;
    if (probeCourse && courses.some((course) => String(course.classId) === probeCourse)) $("#attendance-probe-course").value = probeCourse;
  }

  // ログインを伴う外部サービスの連携は、ほかの設定と地続きにせず「サービス連携」のダイアログにまとめる。
  // 新しいサービスを足す時は、この配列に1件加えれば、一覧・状態表示・本文がそろう。
  function connectionServices() {
    const settings = attendanceWatchPrefs();
    return [
      {
        id: "slack",
        name: "Slack",
        summary: "出席確認の受付を検知した時に、選んだチャンネルへ知らせを送ります。スマートフォンで受け取れます。",
        linked: Boolean(settings.slack),
        state: settings.slack ? StudylogSlackLinkRules.summarizeLink(settings.slack) : "未連携",
        body: () => slackLinkMarkup(settings)
      },
      {
        id: "discord",
        name: "Discord",
        summary: "同じ知らせを Discord のチャンネルへ送ります。Webhook のURLを貼るだけで、アプリの作成もログインの許可も要りません。",
        linked: Boolean(settings.discord),
        state: settings.discord ? StudylogDiscordWebhookRules.summarizeLink(settings.discord) : "未連携",
        body: () => discordLinkMarkup(settings)
      }
    ];
  }

  function connectionService(serviceId) {
    return connectionServices().find((service) => service.id === serviceId) || null;
  }

  // 出席確認の見張りの画面には、状態と入口だけを置く。手順は連携のダイアログ側にある。
  function connectionSummaryMarkup() {
    return connectionServices().map((service) => `
      <div class="connection-summary" data-service="${esc(service.id)}" data-linked="${service.linked}">
        <div>
          <strong>${esc(service.linked ? `${service.name}: ${service.state} に送ります` : `${service.name}: まだ連携していません`)}</strong>
          <span>${service.linked ? "送り先の変更や解除も、連携の画面から行えます。" : esc(`連携すると「${service.name}へ送る」を選べるようになります。`)}</span>
        </div>
        <button class="secondary-button" data-open-connection="${esc(service.id)}" type="button">${service.linked ? "連携を管理" : "連携をはじめる"}</button>
      </div>`).join("");
  }

  function renderConnectionDialog() {
    const services = connectionServices();
    $("#connection-dialog-body").innerHTML = `
      <p class="help-text">ログインが必要な外部サービスとの連携を、ここでまとめて行います。連携しなくても、ほかの機能はそのまま使えます。</p>
      ${services.map((service) => `
        <section class="connection-card" data-service="${esc(service.id)}">
          <div class="connection-card-head">
            <div>
              <strong>${esc(service.name)}</strong>
              <span>${esc(service.summary)}</span>
            </div>
            <span class="connection-state" data-linked="${service.linked}">${esc(service.state)}</span>
          </div>
          ${service.body()}
          <p class="help-text connection-progress" data-service="${esc(service.id)}" role="status" aria-live="polite"></p>
        </section>`).join("")}`;
  }

  function openConnectionDialog() {
    renderConnectionDialog();
    $("#connection-dialog").showModal();
  }

  // 戻り先は拡張機能IDから決まる。利用者が考える余地はなく、Slackアプリ側にもこの値をそのまま登録する。
  function slackRedirectUri() {
    try {
      return globalThis.chrome?.identity?.getRedirectURL ? chrome.identity.getRedirectURL() : "";
    } catch {
      return "";
    }
  }

  function slackLinkMarkup(settings) {
    const link = settings.slack;
    if (link) {
      const linkedAt = link.linkedAt ? new Date(link.linkedAt).toLocaleString("ja-JP", JAPAN_TIME) : "";
      return `
        <div class="connection-status" data-linked="true">
          <strong>${esc(StudylogSlackLinkRules.summarizeLink(link))} につながっています</strong>
          <span>送り先: ${esc(StudylogSlackLinkRules.maskWebhookUrl(link.webhookUrl))}</span>
          ${linkedAt ? `<span>連携した日時: ${esc(linkedAt)}</span>` : ""}
        </div>
        <div class="connection-actions">
          <button class="secondary-button" id="slack-send-test" type="button">Slackへテスト送信</button>
          ${link.configurationUrl ? `<a class="quiet-button" href="${esc(link.configurationUrl)}" target="_blank" rel="noreferrer noopener">Slack側の設定を開く</a>` : ""}
          <button class="quiet-button" id="slack-unlink" type="button">連携を解除</button>
        </div>
        <p class="help-text">送り先のURLはこの端末の <code>chrome.storage.local</code> にだけ保存されます。これを知っている相手は同じチャンネルへ書き込めるため、他人と共有しないでください。</p>`;
    }
    const redirectUri = slackRedirectUri();
    return `
      <p class="help-text">出席確認の知らせを、スマートフォンのSlackアプリで受け取れるようにします。この拡張機能に入力するのは Client ID と Client Secret の2つだけで、あとは自動です。Slack側の画面は英語ですが、押す場所は下に書いてあります。</p>
      <ol class="connection-steps">
        <li>
          <strong>どのワークスペースに送るかを決める</strong>
          <p class="help-text">学校のワークスペースは、管理者の承認がないとアプリを追加できないことがあります（その場合、あとの許可画面が申請フォームに変わり、承認されるまで進めません）。すぐ使いたい場合は、自分専用の無料ワークスペースを作るのが確実です。スマートフォンのSlackアプリから同じアカウントでそのワークスペースに入っておけば、通知はそちらに届きます。</p>
          <div class="connection-actions">
            <button class="secondary-button" id="slack-create-workspace" type="button">自分専用のワークスペースを作る</button>
          </div>
          <p class="help-text">学校のワークスペースをそのまま使う場合は、この手順は不要です。</p>
        </li>
        <li>
          <strong>Slackアプリを作る</strong>
          <p class="help-text">必要な権限（incoming-webhook）と戻り先URLを入れた状態で、Slackの作成画面を開きます。</p>
          <div class="connection-actions">
            <button class="secondary-button" id="slack-create-app" type="button">Slackアプリの作成画面を開く</button>
            <button class="quiet-button" id="slack-copy-manifest" type="button">設定内容(JSON)をコピー</button>
          </div>
          <details class="connection-note">
            <summary>Slack側で何が表示され、どこを押すか</summary>
            <ol class="connection-substeps">
              <li>ログインを求められたら、<strong>通知を受け取りたいワークスペース</strong>のアカウントでログインします。別のワークスペースに入ってしまった場合は、画面の「Sign in to another workspace」から入り直せます。</li>
              <li>ログイン後にチャンネル一覧（いつものSlackの画面）へ飛ばされた場合は、<strong>もう一度この「Slackアプリの作成画面を開く」を押します</strong>。今度は開発者向けの画面が開きます。</li>
              <li>「Create an app」の内容が入力済みで開くので、<strong>Pick a workspace to develop your app in</strong> で送り先のワークスペースを選び、<strong>Next</strong> →（設定内容の確認）→ <strong>Create</strong> を押します。</li>
              <li>作成できると、そのアプリの「Basic Information」の画面に移ります。次の手順で使うのはこの画面です。</li>
            </ol>
            <p class="help-text">事前入力の画面が開かない場合は、「設定内容(JSON)をコピー」を押し、Slackの Your Apps → Create New App → <strong>From an app manifest</strong> で貼り付けても同じ結果になります。</p>
          </details>
          <p class="help-text">手で作る場合に登録する戻り先URL: <code>${esc(redirectUri || "（拡張機能として読み込むと表示されます）")}</code> <button class="quiet-button" id="slack-copy-redirect" type="button" ${redirectUri ? "" : "disabled"}>コピー</button></p>
        </li>
        <li>
          <strong>Client ID と Client Secret を貼る</strong>
          <p class="help-text">作ったアプリの「Basic Information」を下にたどると「App Credentials」があり、その中の Client ID と Client Secret です。Client Secret は初め隠れているので「Show」を押すと出ます。Signing Secret や Verification Token ではありません。</p>
          <div class="connection-actions">
            <button class="quiet-button" id="slack-open-apps" type="button">作ったアプリの一覧を開く</button>
          </div>
          <label class="attendance-watch-field"><span>Client ID</span><input type="text" id="slack-client-id" autocomplete="off" spellcheck="false" placeholder="1234567890123.1234567890123" value="${esc(settings.slackClientId)}"></label>
          <label class="attendance-watch-field"><span>Client Secret（この端末にも保存しません）</span><input type="password" id="slack-client-secret" autocomplete="off" spellcheck="false" placeholder="連携の時に一度だけ使います"></label>
        </li>
        <li>
          <strong>連携する</strong>
          <p class="help-text">押すとSlackの許可画面（Where should <em>アプリ名</em> post?）が開きます。知らせを受け取るチャンネルを選んで <strong>Allow</strong> を押せば、送り先の取得・権限の追加・テスト送信まで自動で終わります。</p>
          <button class="primary-button" id="slack-link-start" type="button">Slackと連携する</button>
        </li>
      </ol>
      <details class="connection-note">
        <summary>うまくいかない時</summary>
        <ul class="connection-substeps">
          <li><strong>ログインしたら普段のSlack画面に飛ばされた。</strong> 開発者向けの画面とチャンネルの画面は別物です。「Slackアプリの作成画面を開く」をもう一度押してください。</li>
          <li><strong>選びたいワークスペースが出てこない。</strong> そのワークスペースにログインできていません。Slackの画面右上から「Sign in to another workspace」で入り直してください。</li>
          <li><strong>許可画面に「承認を依頼」などと出て進めない。</strong> そのワークスペースが管理者の承認を必須にしています。承認を待つか、手順1で自分専用のワークスペースを作ってやり直してください。</li>
          <li><strong>Client Secret が見つからない。</strong> 「Basic Information」→「App Credentials」の中にあります。「OAuth &amp; Permissions」の画面ではありません。</li>
        </ul>
      </details>
      <details class="connection-manual">
        <summary>すでに Incoming Webhook のURLを持っている場合</summary>
        <label class="attendance-watch-field"><span>Slack Incoming Webhook のURL</span><input type="url" id="attendance-slack-url" placeholder="https://hooks.slack.com/services/..."></label>
        <p class="help-text">貼り付けると、権限の追加と「Slackへ送る」の有効化まで自動で行います。</p>
      </details>`;
  }

  function showConnectionProgress(serviceId, message) {
    const element = $(`.connection-progress[data-service="${serviceId}"]`);
    if (element) element.textContent = message;
  }

  const showSlackProgress = (message) => showConnectionProgress("slack", message);

  function setSlackLinkBusy(busy) {
    ["#slack-link-start", "#slack-create-app", "#slack-send-test", "#slack-unlink"].forEach((selector) => {
      const button = $(selector);
      if (button) button.disabled = busy;
    });
  }

  function openExternalPage(url) {
    window.open(url, "_blank", "noreferrer,noopener");
  }

  function openSlackAppCreatePage() {
    const manifest = StudylogSlackLinkRules.buildAppManifest({ redirectUri: slackRedirectUri() });
    openExternalPage(StudylogSlackLinkRules.buildAppCreateUrl(manifest));
  }

  async function copySlackAppManifest() {
    const manifest = StudylogSlackLinkRules.buildAppManifest({ redirectUri: slackRedirectUri() });
    try {
      await navigator.clipboard.writeText(JSON.stringify(manifest, null, 2));
      toast("Slackアプリの設定内容をコピーしました");
    } catch {
      toast("コピーできませんでした");
    }
  }

  async function copySlackRedirectUri() {
    try {
      await navigator.clipboard.writeText(slackRedirectUri());
      toast("戻り先URLをコピーしました");
    } catch {
      toast("コピーできませんでした");
    }
  }

  // 連携が成立した時に共通で行う後始末。ここまで来れば、あとは本番の通知と同じ経路になる。
  async function completeSlackLink(link, { announce = true, clientId } = {}) {
    const settings = attendanceWatchPrefs();
    await updateAttendanceWatch({
      slack: link,
      slackClientId: clientId === undefined ? settings.slackClientId : clientId,
      slackWebhookUrl: link.webhookUrl,
      channels: { ...settings.channels, slack: true }
    });
    if (announce) {
      const delivered = await sendSlackTestMessage(link.webhookUrl);
      showSlackProgress(delivered ? "連携できました。Slackにテストの1通を送っています。" : "連携しましたが、テスト送信は届きませんでした。Slack側でアプリが削除されていないか確認してください。");
      toast(delivered ? `Slackとつながりました（${StudylogSlackLinkRules.summarizeLink(link)}）` : "連携しましたが、テスト送信は届きませんでした");
      return;
    }
    toast(`Slackとつながりました（${StudylogSlackLinkRules.summarizeLink(link)}）`);
  }

  async function sendSlackTestMessage(webhookUrl) {
    try {
      const delivered = await chrome.runtime.sendMessage({
        type: "studylog-bridge:attendance-test",
        channels: ["slack"],
        courseName: "通知のテスト",
        periodLabel: "テスト",
        url: `${PORTAL_ORIGIN}/lms/`,
        slackWebhookUrl: webhookUrl
      });
      return Boolean(delivered?.slack);
    } catch {
      return false;
    }
  }

  // 権限 → 許可画面 → 送り先の受け取り → 保存 → テスト送信、までを一続きで行う。
  async function startSlackLink() {
    const idInput = $("#slack-client-id");
    const secretInput = $("#slack-client-secret");
    const credentials = StudylogSlackLinkRules.validateCredentials({ clientId: idInput?.value, clientSecret: secretInput?.value });
    if (!credentials.ok) {
      showSlackProgress(credentials.message);
      (credentials.field === "clientId" ? idInput : secretInput)?.focus();
      return;
    }
    const redirectUri = slackRedirectUri();
    if (!redirectUri) {
      showSlackProgress("拡張機能として読み込まれていないため、連携できません。");
      return;
    }
    setSlackLinkBusy(true);
    try {
      showSlackProgress("Slackへの接続の許可を求めています…");
      if (!(await requestExtensionPermission({ origins: StudylogSlackLinkRules.REQUIRED_ORIGINS }))) {
        showSlackProgress("Slackへの接続が許可されなかったため、連携できません。");
        return;
      }
      showSlackProgress("Slackの許可画面を開いています。通知を受け取るチャンネルを選んでください…");
      const state = crypto.randomUUID();
      let redirected = "";
      try {
        redirected = await chrome.identity.launchWebAuthFlow({
          url: StudylogSlackLinkRules.buildAuthorizeUrl({ clientId: credentials.clientId, redirectUri, state }),
          interactive: true
        });
      } catch {
        redirected = "";
      }
      const auth = StudylogSlackLinkRules.parseAuthRedirect(redirected, state);
      if (!auth.ok) {
        showSlackProgress(auth.message);
        return;
      }
      showSlackProgress("送り先を受け取っています…");
      const response = await fetch(StudylogSlackLinkRules.TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: StudylogSlackLinkRules.buildTokenExchangeBody({ ...credentials, code: auth.code, redirectUri })
      });
      const payload = await response.json().catch(() => null);
      const result = StudylogSlackLinkRules.parseTokenResponse(payload);
      if (!result.ok) {
        showSlackProgress(result.message);
        return;
      }
      // Client Secret はここで役目を終える。保存も再表示もしない。
      if (secretInput) secretInput.value = "";
      await completeSlackLink(result.link, { clientId: credentials.clientId });
    } catch (error) {
      showSlackProgress(`連携できませんでした: ${error.message}`);
    } finally {
      setSlackLinkBusy(false);
    }
  }

  async function unlinkSlack() {
    const settings = attendanceWatchPrefs();
    const link = settings.slack;
    setSlackLinkBusy(true);
    try {
      // Slack側の許可も取り消す。取り消せなくても、端末に残る送り先は必ず消す。
      if (link?.accessToken) {
        try {
          await fetch(StudylogSlackLinkRules.REVOKE_ENDPOINT, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
            body: StudylogSlackLinkRules.buildRevokeBody(link.accessToken)
          });
        } catch {
          // 取り消せない場合も、この下で端末側の記録は消す。
        }
      }
      await updateAttendanceWatch({ slack: null, slackWebhookUrl: "", channels: { ...settings.channels, slack: false } });
      try {
        await chrome.permissions.remove({ origins: StudylogSlackLinkRules.REQUIRED_ORIGINS });
      } catch {
        // 権限を返せなくても連携の解除は済んでいる。
      }
      showSlackProgress("連携を解除しました。Slackへは送らなくなります。");
      toast("Slack連携を解除しました");
    } finally {
      setSlackLinkBusy(false);
    }
  }

  async function useManualSlackWebhook(rawUrl) {
    const link = StudylogSlackLinkRules.linkFromWebhookUrl(rawUrl);
    if (!link) {
      showSlackProgress("SlackのWebhook URLは https://hooks.slack.com/services/ で始まる必要があります。");
      return;
    }
    if (!(await requestExtensionPermission({ origins: StudylogSlackLinkRules.REQUIRED_ORIGINS }))) {
      showSlackProgress("Slackへの接続が許可されなかったため、連携できません。");
      return;
    }
    await completeSlackLink(link);
  }

  // Discord は Webhook だけで完結する。アプリの作成もログインの許可も要らないため、手順はURLを貼る1つだけ。
  function discordLinkMarkup(settings) {
    const rules = StudylogDiscordWebhookRules;
    const link = settings.discord;
    if (link) {
      const linkedAt = link.linkedAt ? new Date(link.linkedAt).toLocaleString("ja-JP", JAPAN_TIME) : "";
      return `
        <div class="connection-status" data-linked="true">
          <strong>${esc(rules.summarizeLink(link))} に送ります</strong>
          <span>送り先: ${esc(rules.maskWebhookUrl(link.webhookUrl))}</span>
          ${linkedAt ? `<span>連携した日時: ${esc(linkedAt)}</span>` : ""}
        </div>
        <div class="connection-actions">
          <button class="secondary-button" id="discord-send-test" type="button">Discordへテスト送信</button>
          <button class="quiet-button" id="discord-unlink" type="button">連携を解除</button>
        </div>
        <p class="help-text">このURLはこの端末の <code>chrome.storage.local</code> にだけ保存されます。URLを知っている相手は同じチャンネルへ書き込めるため、他人と共有しないでください。解除してもDiscord側のウェブフックは残るので、完全に消す場合はチャンネル設定から削除してください。</p>`;
    }
    return `
      <ol class="connection-steps">
        <li>
          <strong>通知を受け取るチャンネルを決める</strong>
          <p class="help-text">自分だけのサーバーを作ってそこへ送るのが手軽です（Discordの左端の「＋」→「オリジナルの作成」）。ほかの人のサーバーでは、ウェブフックを作るのに「ウェブフックの管理」権限が要ります。</p>
          <div class="connection-actions">
            <button class="secondary-button" id="discord-open-app" type="button">Discordを開く</button>
          </div>
        </li>
        <li>
          <strong>ウェブフックを作ってURLをコピーする</strong>
          <p class="help-text">チャンネル名の横の歯車（チャンネルの編集）→「連携サービス」→「ウェブフックを作成」→ 名前を決めて「ウェブフックURLをコピー」を押します。</p>
          <div class="connection-actions">
            <button class="quiet-button" id="discord-open-guide" type="button">Discordの説明を開く</button>
          </div>
        </li>
        <li>
          <strong>URLを貼る</strong>
          <p class="help-text">貼って押すと、権限の追加・送り先の確認・「Discordへ送る」の有効化・テスト送信まで自動で行います。</p>
          <label class="attendance-watch-field"><span>ウェブフックURL</span><input type="url" id="discord-webhook-url" autocomplete="off" spellcheck="false" placeholder="https://discord.com/api/webhooks/..."></label>
          <button class="primary-button" id="discord-link-start" type="button">Discordと連携する</button>
        </li>
      </ol>
      <details class="connection-note">
        <summary>うまくいかない時</summary>
        <ul class="connection-substeps">
          <li><strong>「連携サービス」が見当たらない。</strong> サーバー名の横の「サーバー設定」→「連携サービス」→「ウェブフック」からも作れます。</li>
          <li><strong>ウェブフックを作れない。</strong> そのサーバーで権限がありません。自分のサーバーを作るか、管理者に作ってもらったURLを貼ってください。</li>
          <li><strong>URLの形が違うと言われる。</strong> 「ウェブフックURLをコピー」で得られる <code>https://discord.com/api/webhooks/…</code> の形が必要です。チャンネルのリンク（<code>/channels/…</code>）ではありません。</li>
          <li><strong>スマートフォンに通知が来ない。</strong> Discordアプリでそのチャンネルの通知がミュートになっていないか確認してください。</li>
        </ul>
      </details>`;
  }

  function setDiscordLinkBusy(busy) {
    ["#discord-link-start", "#discord-send-test", "#discord-unlink"].forEach((selector) => {
      const button = $(selector);
      if (button) button.disabled = busy;
    });
  }

  const showDiscordProgress = (message) => showConnectionProgress("discord", message);

  async function sendDiscordTestMessage(webhookUrl) {
    try {
      const delivered = await chrome.runtime.sendMessage({
        type: "studylog-bridge:attendance-test",
        channels: ["discord"],
        courseName: "通知のテスト",
        periodLabel: "テスト",
        url: `${PORTAL_ORIGIN}/lms/`,
        discordWebhookUrl: webhookUrl
      });
      return Boolean(delivered?.discord);
    } catch {
      return false;
    }
  }

  // 権限 → 送り先の確認 → 保存 → テスト送信。貼り付けたあとは押す操作が1回で済む。
  async function linkDiscord() {
    const rules = StudylogDiscordWebhookRules;
    const input = $("#discord-webhook-url");
    const webhookUrl = rules.normalizeWebhookUrl(input?.value);
    if (!webhookUrl) {
      showDiscordProgress("ウェブフックURLは https://discord.com/api/webhooks/ で始まる形です。「ウェブフックURLをコピー」で得られるものを貼ってください。");
      input?.focus();
      return;
    }
    setDiscordLinkBusy(true);
    try {
      showDiscordProgress("Discordへの接続の許可を求めています…");
      if (!(await requestExtensionPermission({ origins: rules.REQUIRED_ORIGINS }))) {
        showDiscordProgress("Discordへの接続が許可されなかったため、連携できません。");
        return;
      }
      showDiscordProgress("送り先を確かめています…");
      let payload = null;
      try {
        const response = await fetch(rules.buildInspectUrl(webhookUrl));
        payload = await response.json();
      } catch {
        showDiscordProgress("Discordへつながりませんでした。通信を確かめて、もう一度お試しください。");
        return;
      }
      const parsed = rules.parseWebhookInfo(payload);
      if (!parsed.ok) {
        showDiscordProgress(parsed.message);
        return;
      }
      const link = rules.linkFromWebhookUrl(webhookUrl, { info: parsed.info });
      const settings = attendanceWatchPrefs();
      await updateAttendanceWatch({
        discord: link,
        discordWebhookUrl: link.webhookUrl,
        channels: { ...settings.channels, discord: true }
      });
      const delivered = await sendDiscordTestMessage(link.webhookUrl);
      showDiscordProgress(delivered ? "連携できました。Discordにテストの1通を送っています。" : "連携しましたが、テスト送信は届きませんでした。ウェブフックが消えていないか確認してください。");
      toast(delivered ? `Discordとつながりました（${rules.summarizeLink(link)}）` : "連携しましたが、テスト送信は届きませんでした");
    } catch (error) {
      showDiscordProgress(`連携できませんでした: ${error.message}`);
    } finally {
      setDiscordLinkBusy(false);
    }
  }

  async function unlinkDiscord() {
    const settings = attendanceWatchPrefs();
    setDiscordLinkBusy(true);
    try {
      // ウェブフックはDiscord側に残す。消すかどうかは持ち主が決めることなので、こちらからは削除しない。
      await updateAttendanceWatch({ discord: null, discordWebhookUrl: "", channels: { ...settings.channels, discord: false } });
      try {
        await chrome.permissions.remove({ origins: StudylogDiscordWebhookRules.REQUIRED_ORIGINS });
      } catch {
        // 権限を返せなくても連携の解除は済んでいる。
      }
      showDiscordProgress("連携を解除しました。Discordへは送らなくなります。ウェブフック自体はDiscord側に残っています。");
      toast("Discord連携を解除しました");
    } finally {
      setDiscordLinkBusy(false);
    }
  }

  function todayTimetableBlocks() {
    const slots = array(state.snapshot?.timetableSlots).filter((slot) => slot.date === schoolClock().date);
    if (!slots.length) return "今日の時間割は収集できていないため、いまは何も確認しません。";
    const names = [...new Set(slots.map((slot) => courseNameById(slot.classId)))];
    return `今日の対象: ${names.join("、")}`;
  }

  async function updateAttendanceWatch(changes) {
    state.prefs.attendanceWatch = normalizeAttendanceWatch({ ...attendanceWatchPrefs(), ...changes });
    await savePreferences();
    await renderAttendanceWatchDialog();
    if ($("#connection-dialog").open) renderConnectionDialog();
  }

  async function handleAttendanceWatchChange(event) {
    const field = event.target.dataset?.attendanceWatch;
    const mode = event.target.dataset?.attendanceMode;
    if (event.target.id === "attendance-slack-url") {
      const url = event.target.value.trim();
      if (url) await useManualSlackWebhook(url);
      return;
    }
    // 連携の入力欄は、連携が成立した時にまとめて保存する。ここで保存すると画面を描き直してしまい、
    // 入力中の値が消える。
    if (["slack-client-id", "slack-client-secret", "discord-webhook-url"].includes(event.target.id)) return;
    if (mode) {
      await updateAttendanceWatch({ mode });
      return;
    }
    if (!field) return;
    const settings = attendanceWatchPrefs();
    const checked = event.target.checked;
    if (field === "enabled") {
      await updateAttendanceWatch({ enabled: checked });
      toast(checked ? "出席確認の見張りを有効にしました" : "出席確認の見張りを止めました");
      return;
    }
    if (field === "desktop" && checked && !(await requestExtensionPermission({ permissions: ["notifications"] }))) {
      toast("通知の権限が許可されなかったため、デスクトップ通知は使えません");
      await renderAttendanceWatchDialog();
      return;
    }
    if (field === "notifyWhileViewing") {
      await updateAttendanceWatch({ notifyWhileViewing: checked });
      return;
    }
    if ((field === "slack" || field === "discord") && checked) {
      const name = field === "slack" ? "Slack" : "Discord";
      const origins = field === "slack" ? StudylogSlackLinkRules.REQUIRED_ORIGINS : StudylogDiscordWebhookRules.REQUIRED_ORIGINS;
      if (!settings[field]) {
        toast(`先に「通知の送り先」で${name}と連携してください`);
        await renderAttendanceWatchDialog();
        return;
      }
      if (!(await requestExtensionPermission({ origins }))) {
        toast(`${name}への送信が許可されなかったため、この通知は使えません`);
        await renderAttendanceWatchDialog();
        return;
      }
      await updateAttendanceWatch({ channels: { ...settings.channels, [field]: true } });
      return;
    }
    await updateAttendanceWatch({ channels: { ...settings.channels, [field]: checked } });
  }

  async function runAttendanceProbe() {
    const select = $("#attendance-probe-course");
    const classId = select?.value;
    if (!classId) return;
    const button = $("#attendance-probe-run");
    const output = $("#attendance-probe-output");
    button.disabled = true;
    output.innerHTML = `<p class="help-text">確認しています…</p>`;
    try {
      const stored = await storageGet([ATTENDANCE_WATCH_STATE_KEY]);
      const result = await probeAttendanceNow(classId);
      output.innerHTML = attendanceProbeMarkup(result, stored[ATTENDANCE_WATCH_STATE_KEY] || {});
    } catch (error) {
      output.innerHTML = `<p class="help-text">確認できませんでした: ${esc(error.message)}</p>`;
    } finally {
      button.disabled = false;
    }
  }

  const REHEARSAL_CHANNEL_LABELS = Object.freeze({ badge: "アイコンの印", desktop: "デスクトップ通知", sound: "音", slack: "Slack", discord: "Discord" });

  async function rehearseAttendance() {
    const classId = $("#attendance-probe-course")?.value;
    if (!classId) return;
    const button = $("#attendance-rehearse");
    const output = $("#attendance-probe-output");
    button.disabled = true;
    output.innerHTML = `<p class="help-text">予行演習をしています…</p>`;
    try {
      const result = attendanceWatchPrefs().mode === "screen"
        ? await askStudylogTab("studylog-bridge:attendance-rehearse", classId)
        : await askAttendanceBackground("studylog-bridge:attendance-background-rehearse", classId);
      const notes = [];
      if (!result.notify) {
        notes.push(result.reason === "snoozed"
          ? "今日は停止中なので、何も鳴らしませんでした。停止を解除してからもう一度お試しください。"
          : "通知は送られませんでした。");
      } else {
        notes.push(`送った通知: ${result.channels.map((name) => REHEARSAL_CHANNEL_LABELS[name] || name).join("、")}`);
      }
      if (result.quiet) notes.push("その科目のページを自分で開いているため、本番と同じ扱いで音とデスクトップ通知は止めています。設定で「授業ページを開いていても通知する」を有効にすると、この抑制を解除できます。");
      if (!result.scheduledToday) notes.push("この科目は今日の時間割にないため、時限は「予行演習」と表示されます。本番では時限が入ります。");
      notes.push(`受付状態の問い合わせ自体は成功しています（is_accepted = ${result.isAccepted || "(なし)"} → ${ATTENDANCE_ENTRY_LABELS[result.screenState] || result.screenState}）。予行演習では、この結果に関わらず受付中として通知します。`);
      output.innerHTML = `<div class="attendance-probe-result"><p><strong>予行演習を行いました（${esc(result.courseName)}）。</strong></p>${notes.map((line) => `<p class="help-text">${esc(line)}</p>`).join("")}<p class="help-text">見張りの記録には検知として残していないので、このあと本物の受付が来ても通常どおり通知します。</p></div>`;
    } catch (error) {
      output.innerHTML = `<p class="help-text">予行演習できませんでした: ${esc(error.message)}</p>`;
    } finally {
      button.disabled = false;
    }
  }

  async function testAttendanceNotification() {
    const settings = attendanceWatchPrefs();
    const channels = ["badge"];
    if (settings.channels.desktop) channels.push("desktop");
    if (settings.channels.sound) channels.push("sound");
    if (settings.channels.slack) channels.push("slack");
    if (settings.channels.discord) channels.push("discord");
    try {
      const delivered = await chrome.runtime.sendMessage({
        type: "studylog-bridge:attendance-test",
        channels,
        courseName: "通知のテスト",
        periodLabel: "テスト",
        url: `${PORTAL_ORIGIN}/lms/`,
        slackWebhookUrl: settings.slackWebhookUrl,
        discordWebhookUrl: settings.discordWebhookUrl
      });
      const failed = channels.filter((channel) => delivered && delivered[channel] === false);
      toast(failed.length ? `届かなかった通知: ${failed.join("、")}` : "通知を送りました");
    } catch {
      toast("通知を送れませんでした");
    }
  }

  async function openAttendanceWatchDialog() {
    await renderAttendanceWatchDialog();
    $("#attendance-watch-dialog").showModal();
  }

  // 記録は相談のために外へ貼られることがあるため、送り先と権限の証書は伏せる。
  function attendanceWatchSettingsForLog() {
    const settings = attendanceWatchPrefs();
    return {
      ...settings,
      slackWebhookUrl: StudylogSlackLinkRules.maskWebhookUrl(settings.slackWebhookUrl),
      slack: settings.slack
        ? { channelName: settings.slack.channelName, teamName: settings.slack.teamName, linkedAt: settings.slack.linkedAt }
        : null,
      discordWebhookUrl: StudylogDiscordWebhookRules.maskWebhookUrl(settings.discordWebhookUrl),
      discord: settings.discord
        ? { name: settings.discord.name, webhookId: settings.discord.webhookId, linkedAt: settings.discord.linkedAt }
        : null
    };
  }

  async function copyAttendanceProbeLog() {
    const stored = await storageGet([ATTENDANCE_WATCH_STATE_KEY]);
    const payload = JSON.stringify({
      schemaVersion: 1,
      copiedAt: new Date().toISOString(),
      settings: attendanceWatchSettingsForLog(),
      probes: array(stored[ATTENDANCE_WATCH_STATE_KEY]?.probes)
    }, null, 2);
    try {
      await navigator.clipboard.writeText(payload);
      toast("確認の記録をコピーしました");
    } catch {
      toast("コピーできませんでした");
    }
  }

  async function toggleAttendanceSnooze() {
    const settings = attendanceWatchPrefs();
    // 「今日は停止」は、学校（日本時間）の今日の終わりまで。
    const endOfDay = StudylogDateRules.schoolInstant(StudylogDateRules.addDays(schoolClock().date, 1)).valueOf() - 1;
    await updateAttendanceWatch({ snoozedUntil: settings.snoozedUntil > dashboardNow().valueOf() ? 0 : endOfDay });
  }

  function toast(message) {
    const element = document.createElement("div");
    element.className = "toast";
    element.textContent = message;
    $("#toast-region").append(element);
    setTimeout(() => element.remove(), 2800);
  }

  function updateDataSummary() {
    const summary = $("#data-summary");
    const quality = $("#data-quality");
    if (!snapshotReady()) {
      summary.textContent = "まだデータを読み込んでいません。";
      quality.innerHTML = `<div class="empty-inline">データ読み込み後に確認できます。</div>`;
      return;
    }
    const freshness = state.snapshot.freshnessByYear?.[state.snapshot.academicYear] || {};
    const freshnessLine = freshness.reportStatusCollectedAt || freshness.subjectStatusCollectedAt || freshness.lastDirectoryCollectedAt
      ? `<br>課題状態 ${esc(formatDateTime(freshness.reportStatusCollectedAt))} · 出席状態 ${esc(formatDateTime(freshness.subjectStatusCollectedAt))} · 科目回 ${esc(formatDateTime(freshness.lastDirectoryCollectedAt || freshness.directoriesCollectedAt))}`
      : "";
    summary.innerHTML = `<strong>最終取得: ${esc(formatDateTime(state.snapshot.collectedAt))}</strong><br>${array(state.snapshot.courses).length}科目 · ${array(state.snapshot.reports).length}課題/テスト · ${array(state.snapshot.directories).length}授業回 · 手動完了${state.prefs.manualCompleted.length}件 · 対応不要${state.prefs.notRequired.length}件${freshnessLine}<br>スキーマ v${esc(state.snapshot.schemaVersion || "?")} · 履修年度 ${esc(state.snapshot.academicYear || "不明")}`;
    quality.innerHTML = renderQuality();
  }

  function download(filename, type, content) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // バックアップとJSONの書き出しは、保存先を2択（save-destination.js）から選ぶ。
  const Destination = globalThis.StudylogSaveDestination;
  const exportDestinations = {};
  const exportStatus = (id, text) => { $(`#${id}-export-status`).textContent = text; };

  function setupExportDestinations() {
    for (const id of ["backup", "json"]) {
      exportDestinations[id] = Destination.create({
        onChange: updateExportButtons,
        onPick: () => exportStatus(id, ""),
        onError: (message) => exportStatus(id, message)
      });
      $(`#${id}-destination`).append(exportDestinations[id].element);
    }
  }

  function updateExportButtons() {
    $("#backup-export").disabled = selectedValues("backup-export-category").length === 0 || Boolean(exportDestinations.backup?.missing());
    $("#json-export").disabled = Boolean(exportDestinations.json?.missing());
  }

  // 書き出し先を決める。null は Chromeのダウンロード、undefined は保存できない。
  // 許可の確認は利用者の操作が有効なうちに出す必要があるため、ほかの処理より先に呼ぶ。
  async function exportFolder(id) {
    const target = exportDestinations[id];
    exportStatus(id, "");
    if (target.missing()) return undefined;
    const folder = target.folder();
    if (folder && !await target.allow()) {
      exportStatus(id, Destination.DENIED);
      return undefined;
    }
    return folder;
  }

  async function writeExport(id, folder, filename, content) {
    if (!folder) return download(filename, "application/json", content);
    const name = await Destination.write(folder, { filename, content });
    exportStatus(id, `「${folder.name} / ${name}」に保存しました。`);
  }

  async function exportDashboardJson() {
    if (!snapshotReady()) return toast("書き出すデータがありません");
    const folder = await exportFolder("json");
    if (folder === undefined) return;
    const payload = { ...state.snapshot, studylogDashboard: { schemaVersion: 4, manualCompleted: state.prefs.manualCompleted, notRequired: state.prefs.notRequired, completionIncludedCourseIds: state.prefs.completionIncludedCourseIds, layoutSchemaVersion: state.prefs.layoutSchemaVersion, customPages: state.prefs.customPages, pageOrder: state.prefs.pageOrder, lastPageId: state.prefs.lastPageId, startPageId: state.prefs.startPageId, showPortalScheduleMemo: state.prefs.showPortalScheduleMemo, quizFeatures: state.prefs.quizFeatures } };
    await writeExport("json", folder, `studylog-lab-dashboard-${isoDay(new Date())}.json`, JSON.stringify(payload, null, 2));
  }

  async function importJson(file) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || !Array.isArray(parsed.courses) || !Array.isArray(parsed.reports)) throw new Error("STUDYLOG-LAB形式ではありません");
      StudylogDateRules.reconcileSnapshot(parsed);
      state.snapshot = parsed;
      if (Array.isArray(parsed.studylogDashboard?.manualCompleted)) {
        state.prefs.manualCompleted = parsed.studylogDashboard.manualCompleted;
      }
      if (Array.isArray(parsed.studylogDashboard?.notRequired)) {
        state.prefs.notRequired = parsed.studylogDashboard.notRequired;
      }
      if (Object.hasOwn(parsed.studylogDashboard || {}, "completionIncludedCourseIds")) {
        state.prefs.completionIncludedCourseIds = Array.isArray(parsed.studylogDashboard.completionIncludedCourseIds)
          ? parsed.studylogDashboard.completionIncludedCourseIds.map(String)
          : null;
      }
      if (Array.isArray(parsed.studylogDashboard?.customPages)) state.prefs.customPages = parsed.studylogDashboard.customPages;
      if (Array.isArray(parsed.studylogDashboard?.pageOrder)) state.prefs.pageOrder = parsed.studylogDashboard.pageOrder;
      if (parsed.studylogDashboard?.lastPageId) state.prefs.lastPageId = String(parsed.studylogDashboard.lastPageId);
      if (parsed.studylogDashboard?.startPageId) state.prefs.startPageId = String(parsed.studylogDashboard.startPageId);
      if (typeof parsed.studylogDashboard?.showPortalScheduleMemo === "boolean") state.prefs.showPortalScheduleMemo = parsed.studylogDashboard.showPortalScheduleMemo;
      if (parsed.studylogDashboard?.quizFeatures) state.prefs.quizFeatures = parsed.studylogDashboard.quizFeatures;
      state.prefs = normalizePreferences(state.prefs);
      if (!pageExists(state.view)) state.view = state.prefs.startPageId;
      await storageSet({ [SNAPSHOT_KEY]: parsed, [PREFS_KEY]: state.prefs, [AUTO_COLLECT_STATE_KEY]: null });
      updateDataSummary();
      $("#data-dialog").close();
      render();
      toast(`${parsed.courses.length}科目のデータを読み込みました`);
    } catch (error) { toast(`読み込み失敗: ${error.message}`); }
  }

  // ---- バックアップと復元（完全なデータファイル） ----
  const Backup = globalThis.StudylogBackupRules;
  let pendingBackup = null;

  async function storageGetAll() {
    if (globalThis.chrome?.storage?.local) return chrome.storage.local.get(null);
    const all = {};
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key?.startsWith("studylog")) continue;
      try { all[key] = JSON.parse(localStorage.getItem(key)); }
      catch { /* 読めない値は書き出さない。 */ }
    }
    return all;
  }

  async function storageRemove(keys) {
    if (!keys.length) return;
    if (globalThis.chrome?.storage?.local) return chrome.storage.local.remove(keys);
    keys.forEach((key) => localStorage.removeItem(key));
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function backupOptionRow(item, { name, checked }) {
    const meta = item.available
      ? (item.id === "connections" ? `${item.count}件の連携` : `${item.count}項目 · ${formatBytes(item.bytes)}`)
      : "データなし";
    return `<label class="backup-option${item.sensitive ? " is-sensitive" : ""}${item.available ? "" : " is-empty"}">
      <input type="checkbox" name="${name}" value="${esc(item.id)}"${checked && item.available ? " checked" : ""}${item.available ? "" : " disabled"}>
      <span><strong>${esc(item.label)}${item.sensitive ? ` <em class="backup-secret-badge">秘密の値</em>` : ""}</strong><small>${esc(item.description)}</small></span>
      <span class="backup-option-meta">${esc(meta)}</span>
    </label>`;
  }

  async function renderBackupExportOptions() {
    const container = $("#backup-export-options");
    if (!container) return;
    const summary = Backup.summarizeStorage(await storageGetAll());
    container.innerHTML = summary
      .filter((item) => item.id !== "other" || item.available)
      .map((item) => backupOptionRow(item, { name: "backup-export-category", checked: item.defaultSelected }))
      .join("");
    updateBackupSecretWarning();
  }

  function selectedValues(name, root = document) {
    return $$(`input[name="${name}"]:checked`, root).map((input) => input.value);
  }

  function updateBackupSecretWarning() {
    $("#backup-secret-warning").hidden = !selectedValues("backup-export-category").includes("connections");
    updateExportButtons();
  }

  async function exportBackup() {
    const categories = selectedValues("backup-export-category");
    if (!categories.length) return toast("書き出す内容を選んでください");
    const folder = await exportFolder("backup");
    if (folder === undefined) return;
    const extensionVersion = globalThis.chrome?.runtime?.getManifest?.().version || "";
    const backup = Backup.buildBackup(await storageGetAll(), { categories, extensionVersion });
    if (!backup.categories.length) return toast("書き出すデータがありません");
    await writeExport("backup", folder, Backup.fileName(), JSON.stringify(backup, null, 2));
    toast(backup.includesSecrets ? "連携情報を含むバックアップを書き出しました。取り扱いに注意してください" : "バックアップを書き出しました");
  }

  async function openBackupFile(file) {
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(await file.text()); }
    catch { return toast("読み込み失敗: JSONとして読めません"); }
    // 以前の「学習データだけのJSON」が選ばれたときは、そちらの読み込みに回す。
    if (!Backup.isBackup(parsed) && Array.isArray(parsed?.courses)) return importJson(file);
    const result = Backup.parseBackup(parsed);
    if (!result.ok) return toast(`読み込み失敗: ${result.message}`);
    pendingBackup = result.backup;
    renderBackupRestore();
  }

  function renderBackupRestore() {
    const panel = $("#backup-restore");
    if (!pendingBackup) {
      panel.hidden = true;
      panel.innerHTML = "";
      return;
    }
    const summary = Backup.summarizeBackup(pendingBackup).filter((item) => item.available);
    const exportedAt = pendingBackup.exportedAt ? formatDateTime(pendingBackup.exportedAt) : "不明";
    const version = pendingBackup.extensionVersion ? ` · 拡張機能 v${esc(pendingBackup.extensionVersion)}` : "";
    panel.innerHTML = `
      <p class="backup-file-meta"><strong>${esc(exportedAt)} に書き出したファイル</strong>${version}</p>
      <p class="help-text">復元する内容を選んでください。選んだ内容は、いまこのブラウザにあるデータと<strong>置き換わり、元に戻せません</strong>。選ばなかった内容はそのまま残ります。心配なときは、先にこのブラウザのバックアップを書き出してください。</p>
      <div class="backup-options">${summary.map((item) => backupOptionRow(item, { name: "backup-restore-category", checked: true })).join("")}</div>
      ${pendingBackup.includesSecrets ? `<div class="backup-warning" role="note"><strong>連携情報が入っています</strong><span>復元するときに、Slack・Discord へ送るための権限をブラウザが確認します。許可しないと、その通知だけ止まります。復元が終わったら、このファイルは削除しておくと安全です。</span></div>` : ""}
      <div class="modal-actions">
        <button class="quiet-button" id="backup-restore-cancel" type="button">やめる</button>
        <button class="primary-button" id="backup-restore-run" type="button">置き換えて復元する</button>
      </div>`;
    panel.hidden = false;
  }

  function closeBackupRestore() {
    pendingBackup = null;
    const input = $("#backup-import");
    if (input) input.value = "";
    renderBackupRestore();
  }

  function connectionOrigins(needs) {
    return [
      ...(needs.slack ? StudylogSlackLinkRules.REQUIRED_ORIGINS : []),
      ...(needs.discord ? StudylogDiscordWebhookRules.REQUIRED_ORIGINS : [])
    ];
  }

  // クリック直後に呼ぶ。権限の確認はユーザー操作の中でしか出せないため、ほかの await より先に始める。
  function runBackupRestore() {
    const backup = pendingBackup;
    if (!backup) return;
    const selected = selectedValues("backup-restore-category", $("#backup-restore"));
    if (!selected.length) return toast("復元する内容を選んでください");
    const origins = selected.includes("connections")
      ? connectionOrigins(Backup.planRestore({}, backup, ["connections"]).needs)
      : [];
    const permission = origins.length ? requestExtensionPermission({ origins }) : Promise.resolve(true);
    permission
      .then((granted) => applyBackupRestore(backup, selected, granted))
      .catch((error) => toast(`復元に失敗しました: ${error.message}`));
  }

  async function applyBackupRestore(backup, selected, connectionsGranted) {
    const plan = Backup.planRestore(await storageGetAll(), backup, selected);
    if (plan.set[Backup.SNAPSHOT_KEY]) StudylogDateRules.reconcileSnapshot(plan.set[Backup.SNAPSHOT_KEY]);
    if (plan.categories.includes("connections") && !connectionsGranted && plan.set[Backup.PREFS_KEY]?.attendanceWatch?.channels) {
      // 送信の権限がない連携は、送り先だけ残して通知を止めておく。サービス連携の画面から有効にし直せる。
      plan.set[Backup.PREFS_KEY].attendanceWatch.channels.slack = false;
      plan.set[Backup.PREFS_KEY].attendanceWatch.channels.discord = false;
    }
    await storageRemove(plan.remove);
    await storageSet(plan.set);
    await reloadStateFromStorage();
    closeBackupRestore();
    await renderBackupExportOptions();
    updateDataSummary();
    render();
    const blocked = plan.categories.includes("connections") && !connectionsGranted;
    toast(blocked
      ? "復元しました。Slack・Discord への通知は権限がないため止めています（サービス連携から有効にできます）"
      : `${plan.categories.length}種類のデータを復元しました`);
  }

  async function reloadStateFromStorage() {
    const stored = await storageGet([SNAPSHOT_KEY, PREFS_KEY, StudylogReportFeedback.STORE_KEY, StudylogReportFeedback.READ_KEY]);
    state.snapshot = stored[SNAPSHOT_KEY] || null;
    StudylogDateRules.reconcileSnapshot(state.snapshot);
    state.feedbackStore = StudylogReportFeedback.normalizeStore(stored[StudylogReportFeedback.STORE_KEY]);
    state.feedbackRead = stored[StudylogReportFeedback.READ_KEY] || {};
    state.prefs = normalizePreferences(stored[PREFS_KEY] || {});
    $("#show-portal-schedule-memo").checked = state.prefs.showPortalScheduleMemo;
    syncQuizFeatureSettingsUi();
    if (!pageExists(state.view)) state.view = state.prefs.startPageId;
  }

  async function toggleManual(key) {
    keepInPlace([key]);
    const completed = new Set(state.prefs.manualCompleted);
    const notRequired = new Set(state.prefs.notRequired);
    const wasCompleted = completed.has(key);
    if (wasCompleted) completed.delete(key);
    else {
      completed.add(key);
      notRequired.delete(key);
    }
    state.prefs.manualCompleted = [...completed];
    state.prefs.notRequired = [...notRequired];
    await storageSet({ [PREFS_KEY]: state.prefs });
    render();
    const dialog = $("#course-dialog");
    if (dialog.open && dialog.dataset.currentClassId) renderCourseDialog(dialog.dataset.currentClassId, dialog.dataset.currentAcademicYear);
    toast(wasCompleted ? "手動完了を解除しました" : "手動で完了にしました");
  }

  async function toggleNotRequired(key) {
    keepInPlace([key]);
    const notRequired = new Set(state.prefs.notRequired);
    const completed = new Set(state.prefs.manualCompleted);
    const wasNotRequired = notRequired.has(key);
    if (wasNotRequired) notRequired.delete(key);
    else {
      notRequired.add(key);
      completed.delete(key);
    }
    state.prefs.notRequired = [...notRequired];
    state.prefs.manualCompleted = [...completed];
    // 自分で解除した項目は、一括の確認で聞き直さない。
    rememberReview({ excluded: wasNotRequired ? [key] : [], answered: [key] });
    await storageSet({ [PREFS_KEY]: state.prefs });
    render();
    const dialog = $("#course-dialog");
    if (dialog.open && dialog.dataset.currentClassId) renderCourseDialog(dialog.dataset.currentClassId, dialog.dataset.currentAcademicYear);
    toast(wasNotRequired ? "対応不要を解除しました" : "対応不要にしました");
    if (!wasNotRequired) promptNotRequired({ source: array(state.snapshot?.reports).find((report) => reportKey(report) === key), overDialog: true });
  }

  // 一括の確認への答えを覚える。excluded は利用者が対象外にした項目、skipped は答えずに閉じた項目。
  // answered の項目は、いったん両方から外してから登録し直す。
  function rememberReview({ answered = [], excluded = [], skipped = [] }) {
    const reset = new Set(answered);
    const merge = (current, added) => [...new Set([...array(current).filter((key) => !reset.has(key)), ...added])];
    state.prefs.notRequiredExcluded = merge(state.prefs.notRequiredExcluded, excluded);
    state.prefs.notRequiredSkipped = merge(state.prefs.notRequiredSkipped, skipped);
  }

  function possibleNotRequiredTasks() {
    return pendingTasks().filter((report) => report.possibleNotRequired);
  }

  // まだ聞いていない「対応不要の可能性」があれば確認する。
  // source は今「対応不要」にした課題で、前に答えずに閉じた項目でも、これに似ていれば聞き直す。
  function promptNotRequired({ source = null, overDialog = false } = {}) {
    if (!snapshotReady() || state.layoutEditMode) return;
    if (!overDialog && document.querySelector("dialog[open]")) return;
    const excluded = new Set(state.prefs.notRequiredExcluded);
    const skipped = new Set(state.prefs.notRequiredSkipped);
    openNotRequiredReview(possibleNotRequiredTasks().filter((report) => !excluded.has(report.key)
      && (!skipped.has(report.key) || Boolean(source && StudylogTaskRules.isSimilar(report, source)))));
  }

  function reviewRow(report) {
    const link = reportLink(report);
    const date = report.context.date ? `${report.context.label} ${formatDate(report.context.date)}` : "日付なし";
    return `<div class="task-row review-row" data-review-key="${esc(report.key)}">
      <button class="task-check" data-review-toggle type="button">✓</button>
      <span class="kind-pill">${esc(report.kind || "項目")}</span>
      <div class="row-main"><strong>${esc(report.title || "名称なし")}</strong><span>${esc(courseName(report.classId))} · ${esc(date)}</span><span>${esc(report.possibleNotRequired.reason)}</span></div>
      <span class="not-required-pill" data-review-state></span>
      <div class="task-actions"><button class="not-required-button" data-review-toggle type="button"></button>${link ? `<a class="secondary-button" href="${esc(link)}" target="_blank" rel="noreferrer">開く</a>` : ""}</div>
    </div>`;
  }

  // 対象と対象外を切り替えても、行の位置は変えない。
  function updateReviewRows() {
    const { keys, off } = state.review;
    $("#not-required-review-body").querySelectorAll("[data-review-key]").forEach((row) => {
      const included = !off.has(row.dataset.reviewKey);
      const label = included ? "チェックを外して対象外にする" : "チェックして対象に戻す";
      const check = row.querySelector(".task-check");
      row.classList.toggle("is-not-required", !included);
      check.classList.toggle("is-manual", included);
      check.setAttribute("aria-pressed", String(included));
      check.setAttribute("aria-label", label);
      check.title = label;
      row.querySelector("[data-review-state]").textContent = included ? "対応不要にする" : "対象外";
      row.querySelector(".not-required-button").textContent = included ? "対象外にする" : "対象に戻す";
    });
    const count = keys.length - off.size;
    const confirmButton = $("#not-required-review-confirm");
    confirmButton.textContent = `${count}件を対応不要にする`;
    confirmButton.disabled = !count;
  }

  function openNotRequiredReview(items, off = []) {
    const dialog = $("#not-required-review-dialog");
    if (!items.length || dialog.open) return;
    const sorted = [...items].sort((a, b) => courseName(a.classId).localeCompare(courseName(b.classId), "ja") || compareByDate("asc")(a, b));
    state.review = { keys: sorted.map((report) => report.key), off: new Set(off) };
    $("#not-required-review-body").innerHTML = `<div class="task-list">${sorted.map(reviewRow).join("")}</div>`;
    updateReviewRows();
    dialog.showModal();
    dialog.querySelector(".modal-card").scrollTop = 0;
  }

  // 一括ボタンからは、答えた項目も含めて全部を出す。前に対象外にした項目は対象外のまま始める。
  function reviewAllPossibleNotRequired() {
    const items = possibleNotRequiredTasks();
    const excluded = new Set(state.prefs.notRequiredExcluded);
    openNotRequiredReview(items, items.filter((report) => excluded.has(report.key)).map((report) => report.key));
  }

  function toggleReviewRow(key) {
    if (!state.review) return;
    if (!state.review.off.delete(key)) state.review.off.add(key);
    updateReviewRows();
  }

  async function confirmNotRequiredReview() {
    if (!state.review) return;
    const { keys, off } = state.review;
    const pending = new Set(pendingTasks().map((report) => report.key));
    const selected = keys.filter((key) => !off.has(key) && pending.has(key));
    state.review = null;
    $("#not-required-review-dialog").close();
    keepInPlace(selected);
    state.prefs.notRequired = [...new Set([...state.prefs.notRequired, ...selected])];
    rememberReview({ answered: keys, excluded: [...off] });
    await storageSet({ [PREFS_KEY]: state.prefs });
    render();
    const dialog = $("#course-dialog");
    if (dialog.open && dialog.dataset.currentClassId) renderCourseDialog(dialog.dataset.currentClassId, dialog.dataset.currentAcademicYear);
    toast(`${selected.length}件を対応不要にしました`);
    // 対応不要が増えたことで新しく該当した項目があれば、続けて確認する。
    promptNotRequired({ overDialog: true });
  }

  // 対応不要にせずに閉じた（×・Esc・「今は対応不要にしない」）。
  async function dismissNotRequiredReview() {
    // 続けて次の確認を開いた場合は、前の画面の close を無視する。
    if ($("#not-required-review-dialog").open) return;
    $("#not-required-review-body").replaceChildren();
    if (!state.review) return;
    const { keys, off } = state.review;
    state.review = null;
    rememberReview({ answered: keys, excluded: [...off], skipped: keys.filter((key) => !off.has(key)) });
    await storageSet({ [PREFS_KEY]: state.prefs });
  }

  function legacyUpdateSimulator(value) {
    const course = simulatorCourse();
    if (!course) return;
    const projection = simulatorProjection(course, value);
    state.simulatorAbsences = projection.selectedAbsences;
    const range = $("#sim-absence");
    if (range) range.value = projection.selectedAbsences;
    $("#sim-absence-label").textContent = `${projection.selectedAbsences}回`;
    $("#sim-rate").textContent = `${Math.round(projection.rate * 100)}%`;
    const judgement = $("#sim-judgement");
    judgement.textContent = projection.meetsRequirement ? "基準内" : "基準未満";
    judgement.className = `status-pill ${projection.meetsRequirement ? "done" : "pending"}`;
  }

  // 書き出す内容の一覧を入れてから開く（開いた後に一覧が入ると、高さが変わって中身が動くため）。
  async function openDataDialog() {
    updateDataSummary();
    closeBackupRestore();
    await renderBackupExportOptions().catch(() => {});
    for (const [id, target] of Object.entries(exportDestinations)) {
      target.reset();
      exportStatus(id, "");
    }
    $("#data-dialog").showModal();
  }

  function positionFeatureInfo(button) {
    if (!button?.isConnected) return hideFeatureInfo();
    const wrapper = button.closest(".feature-info");
    const popover = wrapper?.querySelector(".feature-info-popover");
    if (!popover) return;
    const viewportGap = 12;
    const anchorGap = 9;
    wrapper.classList.add("is-open");
    popover.style.left = `${viewportGap}px`;
    popover.style.top = `${viewportGap}px`;
    const buttonRect = button.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const maxLeft = Math.max(viewportGap, window.innerWidth - popoverRect.width - viewportGap);
    const left = clamp(buttonRect.left + buttonRect.width / 2 - popoverRect.width / 2, viewportGap, maxLeft);
    const fitsBelow = buttonRect.bottom + anchorGap + popoverRect.height <= window.innerHeight - viewportGap;
    const placement = fitsBelow ? "bottom" : "top";
    const preferredTop = fitsBelow ? buttonRect.bottom + anchorGap : buttonRect.top - anchorGap - popoverRect.height;
    const maxTop = Math.max(viewportGap, window.innerHeight - popoverRect.height - viewportGap);
    const top = clamp(preferredTop, viewportGap, maxTop);
    const arrowLeft = clamp(buttonRect.left + buttonRect.width / 2 - left, 14, popoverRect.width - 14);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.style.setProperty("--feature-arrow-left", `${Math.round(arrowLeft)}px`);
    popover.dataset.placement = placement;
  }

  function showFeatureInfo(button) {
    if (activeFeatureInfoButton && activeFeatureInfoButton !== button) hideFeatureInfo();
    activeFeatureInfoButton = button;
    positionFeatureInfo(button);
  }

  function hideFeatureInfo(button = activeFeatureInfoButton) {
    button?.closest?.(".feature-info")?.classList.remove("is-open");
    if (!button || button === activeFeatureInfoButton) activeFeatureInfoButton = null;
  }

  function renderQuizFeatureSettingsList() {
    const list = $("#quiz-features-list");
    if (!list) return;
    list.innerHTML = QuizSettings.QUIZ_FEATURE_ITEMS.map((item) => `
      <label class="attendance-watch-toggle">
        <input type="checkbox" data-quiz-feature="${esc(item.id)}">
        <span><strong>${esc(item.label)}</strong><small>${esc(item.description)}</small></span>
      </label>`).join("");
  }

  function syncQuizFeatureSettingsUi() {
    const features = QuizSettings.normalizeQuizFeatures(state.prefs.quizFeatures);
    const allBox = $("#quiz-features-all");
    if (allBox) {
      const count = QuizSettings.enabledCount(features);
      allBox.checked = count === QuizSettings.QUIZ_FEATURE_IDS.length;
      allBox.indeterminate = count > 0 && count < QuizSettings.QUIZ_FEATURE_IDS.length;
    }
    $$("[data-quiz-feature]").forEach((input) => {
      input.checked = Boolean(features[input.dataset.quizFeature]);
    });
    const hideBox = $("#quiz-features-hide-controls");
    if (hideBox) hideBox.checked = Boolean(features.hideControls);
  }

  async function updateQuizFeaturePrefs(nextFeatures, successMessage) {
    const previous = QuizSettings.normalizeQuizFeatures(state.prefs.quizFeatures);
    state.prefs.quizFeatures = QuizSettings.normalizeQuizFeatures(nextFeatures);
    syncQuizFeatureSettingsUi();
    try {
      await savePreferences();
      toast(successMessage);
    } catch {
      state.prefs.quizFeatures = previous;
      syncQuizFeatureSettingsUi();
      toast("設定を保存できませんでした。もう一度お試しください。");
    }
  }

  function installEvents() {
    $("#main-nav").addEventListener("click", (event) => {
      const button = event.target.closest("[data-view]");
      if (button) setView(button.dataset.view);
    });
    $("#menu-toggle").addEventListener("click", () => $(".sidebar").classList.toggle("is-open"));
    fillRailIcons();
    $$(".rail-popover-anchor > [aria-haspopup]").forEach((button) => button.addEventListener("click", () => toggleRailMenu(button)));
    $$(".rail-menu").forEach((menu) => menu.addEventListener("click", (event) => {
      const item = event.target.closest("button");
      if (!item) return;
      closeRailMenus();
      if (item.dataset.view) setView(item.dataset.view);
    }));
    document.addEventListener("click", (event) => {
      if (!event.target.closest?.(".rail-popover-anchor")) closeRailMenus();
    });
    document.addEventListener("keydown", (event) => {
      const open = $(".rail-menu:not([hidden])");
      if (event.key !== "Escape" || !open) return;
      closeRailMenus();
      $(`[aria-controls="${open.id}"]`)?.focus();
    });
    $("#organize-pages").addEventListener("click", () => setPageManageMode(!state.pageManageMode));
    $("#finish-organize-pages").addEventListener("click", () => setPageManageMode(false));
    $("#add-custom-page").addEventListener("click", () => openPageSettings());
    $("#page-settings-form").addEventListener("submit", savePageSettings);
    $("#delete-custom-page").addEventListener("click", () => deleteCustomPage());
    $("#open-data-dialog").addEventListener("click", openDataDialog);
    $("#open-display-settings-dialog").addEventListener("click", () => {
      $("#show-portal-schedule-memo").checked = state.prefs.showPortalScheduleMemo;
      syncQuizFeatureSettingsUi();
      $("#display-settings-dialog").showModal();
    });
    renderQuizFeatureSettingsList();
    $("#quiz-features-all").addEventListener("change", (event) => {
      const checked = event.currentTarget.checked;
      updateQuizFeaturePrefs(
        QuizSettings.setAllFeatures(state.prefs.quizFeatures, checked),
        checked ? "クイズ画面の拡張機能をすべて有効にしました" : "クイズ画面の拡張機能をすべて無効にしました"
      );
    });
    $("#quiz-features-list").addEventListener("change", (event) => {
      const input = event.target.closest("[data-quiz-feature]");
      if (!input) return;
      const item = QuizSettings.QUIZ_FEATURE_ITEMS.find((entry) => entry.id === input.dataset.quizFeature);
      updateQuizFeaturePrefs(
        { ...state.prefs.quizFeatures, [input.dataset.quizFeature]: input.checked },
        `${item?.label || "機能"}を${input.checked ? "有効" : "無効"}にしました`
      );
    });
    $("#quiz-features-hide-controls").addEventListener("change", (event) => {
      const hidden = event.currentTarget.checked;
      updateQuizFeaturePrefs(
        { ...state.prefs.quizFeatures, hideControls: hidden },
        hidden ? "クイズ画面の「表示設定」ボタンを隠しました" : "クイズ画面の「表示設定」ボタンを表示しました"
      );
    });
    $("#quiz-features-exam-off").addEventListener("click", () => {
      updateQuizFeaturePrefs(
        QuizSettings.examDisableAll(),
        "クイズ画面の拡張機能をすべて無効にし、画面上のボタンも隠しました"
      );
    });
    $("#show-portal-schedule-memo").addEventListener("change", async (event) => {
      const toggle = event.currentTarget;
      const previous = state.prefs.showPortalScheduleMemo;
      state.prefs.showPortalScheduleMemo = toggle.checked;
      toggle.disabled = true;
      try {
        await savePreferences();
        toast(state.prefs.showPortalScheduleMemo ? "標準のメモボタンを表示しました" : "標準のメモボタンを非表示にしました");
      } catch {
        state.prefs.showPortalScheduleMemo = previous;
        toggle.checked = previous;
        toast("表示設定を保存できませんでした。もう一度お試しください。");
      } finally {
        toggle.disabled = false;
      }
    });
    $("#open-attendance-watch-dialog").addEventListener("click", () => { openAttendanceWatchDialog().catch((error) => toast(`見張りを表示できません: ${error.message}`)); });
    $("#attendance-watch-body").addEventListener("change", (event) => { handleAttendanceWatchChange(event).catch(() => {}); });
    $("#attendance-watch-body").addEventListener("click", (event) => {
      if (event.target.closest("#attendance-watch-snooze")) toggleAttendanceSnooze().catch(() => {});
      if (event.target.closest("#attendance-watch-copy")) copyAttendanceProbeLog().catch(() => {});
      if (event.target.closest("#attendance-probe-run")) runAttendanceProbe().catch(() => {});
      if (event.target.closest("#attendance-rehearse")) rehearseAttendance().catch(() => {});
      if (event.target.closest("#attendance-notify-test")) testAttendanceNotification().catch(() => {});
      if (event.target.closest("[data-open-connection]")) openConnectionDialog();
      if (event.target.closest("#attendance-handler-copy")) {
        navigator.clipboard.writeText($(".attendance-probe-report")?.textContent || "").then(
          () => toast("確認結果をコピーしました（画面の抜粋は含みません）"),
          () => toast("コピーできませんでした")
        );
      }
    });
    $("#open-connection-dialog").addEventListener("click", openConnectionDialog);
    $("#not-required-review-dialog").addEventListener("close", () => { dismissNotRequiredReview(); });
    $("#connection-dialog").addEventListener("close", () => {
      // 連携の結果を、開いたままの見張りの画面へ反映する。
      if ($("#attendance-watch-dialog").open) renderAttendanceWatchDialog().catch(() => {});
    });
    $("#connection-dialog-body").addEventListener("change", (event) => { handleAttendanceWatchChange(event).catch(() => {}); });
    $("#connection-dialog-body").addEventListener("click", (event) => {
      if (event.target.closest("#slack-create-app")) openSlackAppCreatePage();
      if (event.target.closest("#slack-create-workspace")) openExternalPage(StudylogSlackLinkRules.WORKSPACE_CREATE_URL);
      if (event.target.closest("#slack-open-apps")) openExternalPage(StudylogSlackLinkRules.APP_DIRECTORY_URL);
      if (event.target.closest("#slack-copy-manifest")) copySlackAppManifest().catch(() => {});
      if (event.target.closest("#slack-copy-redirect")) copySlackRedirectUri().catch(() => {});
      if (event.target.closest("#slack-link-start")) startSlackLink().catch(() => {});
      if (event.target.closest("#slack-unlink")) unlinkSlack().catch(() => {});
      if (event.target.closest("#slack-send-test")) {
        const webhookUrl = attendanceWatchPrefs().slackWebhookUrl;
        showSlackProgress("Slackへ送っています…");
        sendSlackTestMessage(webhookUrl).then(
          (delivered) => showSlackProgress(delivered ? "Slackへ届きました。" : "Slackへ届きませんでした。連携を解除して、もう一度つなぎ直してください。"),
          () => showSlackProgress("Slackへ届きませんでした。")
        );
      }
      if (event.target.closest("#discord-open-app")) openExternalPage(StudylogDiscordWebhookRules.APP_URL);
      if (event.target.closest("#discord-open-guide")) openExternalPage(StudylogDiscordWebhookRules.WEBHOOK_GUIDE_URL);
      if (event.target.closest("#discord-link-start")) linkDiscord().catch(() => {});
      if (event.target.closest("#discord-unlink")) unlinkDiscord().catch(() => {});
      if (event.target.closest("#discord-send-test")) {
        const webhookUrl = attendanceWatchPrefs().discordWebhookUrl;
        showDiscordProgress("Discordへ送っています…");
        sendDiscordTestMessage(webhookUrl).then(
          (delivered) => showDiscordProgress(delivered ? "Discordへ届きました。" : "Discordへ届きませんでした。ウェブフックが消えていないか確認してください。"),
          () => showDiscordProgress("Discordへ届きませんでした。")
        );
      }
    });
    $("#json-import").addEventListener("change", (event) => importJson(event.target.files?.[0]));
    $("#backup-export-options").addEventListener("change", updateBackupSecretWarning);
    setupExportDestinations();
    const exportFailed = (id) => (error) => { exportStatus(id, `書き出しに失敗しました: ${error.message}`); toast(`書き出しに失敗しました: ${error.message}`); };
    $("#backup-export").addEventListener("click", () => { exportBackup().catch(exportFailed("backup")); });
    $("#backup-import").addEventListener("change", (event) => { openBackupFile(event.target.files?.[0]).catch((error) => toast(`読み込み失敗: ${error.message}`)); });
    $("#backup-restore").addEventListener("click", (event) => {
      if (event.target.closest("#backup-restore-cancel")) closeBackupRestore();
      if (event.target.closest("#backup-restore-run")) runBackupRestore();
    });
    $("#json-export").addEventListener("click", () => { exportDashboardJson().catch(exportFailed("json")); });
    document.addEventListener("pointerover", (event) => {
      const button = event.target.closest?.(".feature-info-button");
      if (button) showFeatureInfo(button);
    });
    document.addEventListener("pointerout", (event) => {
      const button = event.target.closest?.(".feature-info-button");
      if (!button) return;
      const wrapper = button.closest(".feature-info");
      if (!wrapper.contains(event.relatedTarget) && document.activeElement !== button) hideFeatureInfo(button);
    });
    document.addEventListener("focusin", (event) => {
      const button = event.target.closest?.(".feature-info-button");
      if (button) showFeatureInfo(button);
    });
    document.addEventListener("focusout", (event) => {
      const button = event.target.closest?.(".feature-info-button");
      if (button && !button.closest(".feature-info").contains(event.relatedTarget)) hideFeatureInfo(button);
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && activeFeatureInfoButton) {
        const button = activeFeatureInfoButton;
        hideFeatureInfo();
        button.blur();
      }
    });
    window.addEventListener("resize", () => positionFeatureInfo(activeFeatureInfoButton));
    document.addEventListener("scroll", () => positionFeatureInfo(activeFeatureInfoButton), true);
    document.addEventListener("mousemove", updateSplitHover);
    document.addEventListener("mouseleave", () => document.querySelectorAll("[data-hover-half]").forEach((item) => item.removeAttribute("data-hover-half")));
    document.addEventListener("click", (event) => {
      const backdrop = event.target.closest?.("dialog.modal");
      if (backdrop && event.target === backdrop) return backdrop.close();
      const dataOpen = event.target.closest("[data-open-data]");
      if (dataOpen) return openDataDialog();
      const completionSettings = event.target.closest("[data-open-completion-settings]");
      if (completionSettings) return renderCompletionSettingsDialog();
      const completionSelection = event.target.closest("[data-completion-selection]");
      if (completionSelection) return setAllCompletionCourses(completionSelection.dataset.completionSelection === "all");
      const iconChoice = event.target.closest("[data-icon-choice]");
      if (iconChoice) return renderPageIconPicker(iconChoice.dataset.iconChoice);
      const startPage = event.target.closest("[data-set-start-page]");
      if (startPage) return setStartPage(startPage.closest("[data-page-entry]")?.dataset.pageEntry);
      const editPage = event.target.closest("[data-edit-custom-page]");
      if (editPage) return openPageSettings(editPage.dataset.editCustomPage);
      const deletePage = event.target.closest("[data-delete-custom-page]");
      if (deletePage) return deleteCustomPage(deletePage.dataset.deleteCustomPage);
      const layoutEdit = event.target.closest("[data-toggle-layout-edit]");
      if (layoutEdit) { state.layoutEditMode = !state.layoutEditMode; return render(); }
      const cardCatalog = event.target.closest("[data-open-card-catalog]");
      if (cardCatalog) return openCardCatalog();
      const addCardButton = event.target.closest("[data-add-card]");
      if (addCardButton) return addCard(addCardButton.dataset.addCard);
      const removeCardButton = event.target.closest("[data-remove-card]");
      if (removeCardButton) return removeCard(Number(removeCardButton.dataset.removeCard));
      const sizeButton = event.target.closest("[data-card-size]");
      if (sizeButton) return changeCardSize(Number(sizeButton.closest("[data-custom-card]")?.dataset.customCardIndex), sizeButton.dataset.cardSize);
      const view = event.target.closest("[data-view-target]");
      if (view) return setView(view.dataset.viewTarget);
      const filter = event.target.closest("[data-task-filter]");
      if (filter) { state.taskFilter = filter.dataset.taskFilter; return render(); }
      const feedbackToggle = event.target.closest("[data-feedback-toggle]");
      if (feedbackToggle) {
        const read = feedbackToggle.getAttribute("aria-pressed") === "true";
        return setFeedbackReadState([feedbackToggle.dataset.feedbackToggle], read ? "unread" : "read");
      }
      const readAll = event.target.closest("[data-feedback-read-all]");
      if (readAll) {
        // 折りたたみの見出しの中のボタンなので、開閉させない。
        event.preventDefault();
        return setFeedbackReadState(feedbackFilter(feedbackEntries()).filter((entry) => entry.unread).map((entry) => entry.key), "read");
      }
      if (event.target.closest("[data-open-feedback]") && !state.layoutEditMode) {
        state.view = "tasks";
        state.taskFilter = "feedback";
        return render();
      }
      const taskGroupBy = event.target.closest("[data-task-view-group]");
      if (taskGroupBy) return updateTaskView({ group: taskGroupBy.dataset.taskViewGroup });
      const taskOrder = event.target.closest("[data-task-view-order]");
      if (taskOrder) return updateTaskView({ order: taskOrder.dataset.taskViewOrder });
      const taskReset = event.target.closest("[data-task-view-reset]");
      if (taskReset) return updateTaskView({ course: "", kind: "", status: "" });
      const lessonSave = event.target.closest("[data-lesson-save]");
      if (lessonSave) return openLessonDownload(lessonsByKeys([lessonSave.dataset.lessonSave]), lessonSave);
      const lessonManual = event.target.closest("[data-lesson-manual]");
      if (lessonManual) return toggleLessonManual(lessonManual.dataset.lessonManual);
      // 行の左半分は手動完了の操作、右半分は保存する回の選択。ボタン・リンク・入力欄はそれぞれの操作を優先する。
      const splitRow = event.target.closest("[data-split-row]");
      if (splitRow && !event.target.closest("button, a, input, select, label, summary")) {
        const half = splitHalf(splitRow, event.clientX);
        if (half === "left" && splitRow.dataset.splitLeft) return toggleManual(splitRow.dataset.splitLeft);
        if (half === "left" && splitRow.dataset.splitLeftLesson) return toggleLessonManual(splitRow.dataset.splitLeftLesson);
        if (half === "right" && splitRow.dataset.splitRight) return setLessonSelection([splitRow.dataset.splitRight], !state.lessonSelection.has(splitRow.dataset.splitRight));
      }
      const quizBulkExport = event.target.closest("[data-quiz-bulk-export]");
      if (quizBulkExport) return openQuizBulkExport(quizBulkExport);
      const lessonSaveSelected = event.target.closest("[data-lesson-save-selected]");
      if (lessonSaveSelected) return openLessonDownload(selectedLessons(), lessonSaveSelected);
      if (event.target.closest("[data-lesson-clear]")) { state.lessonSelection.clear(); return render(); }
      const lessonGroup = event.target.closest("[data-lesson-select-group]");
      if (lessonGroup) {
        // 折りたたみの見出しの中のボタンなので、開閉させない。
        event.preventDefault();
        const group = groupLessons(filteredLessons()).find((item) => item.id === lessonGroup.dataset.lessonSelectGroup);
        return setLessonSelection((group?.items || []).filter((lesson) => !lesson.orphan).map((lesson) => lesson.key), lessonGroup.dataset.select === "on");
      }
      const bulkManual = event.target.closest("[data-bulk-manual]");
      if (bulkManual) { event.preventDefault(); return bulkManualComplete(bulkManual.dataset.bulkManual); }
      const manual = event.target.closest("[data-manual-toggle]");
      if (manual) return toggleManual(manual.dataset.manualToggle);
      const notRequired = event.target.closest("[data-not-required-toggle]");
      if (notRequired) return toggleNotRequired(notRequired.dataset.notRequiredToggle);
      const markPossibleNotRequiredButton = event.target.closest("[data-mark-possible-not-required]");
      if (markPossibleNotRequiredButton) return reviewAllPossibleNotRequired();
      if (event.target.closest("#not-required-review-confirm")) return confirmNotRequiredReview();
      const reviewKey = event.target.closest("[data-review-key]");
      if (reviewKey && !event.target.closest("a")) return toggleReviewRow(reviewKey.dataset.reviewKey);
      const course = event.target.closest("[data-course-open]");
      if (course) return renderCourseDialog(course.dataset.courseOpen, course.dataset.courseYear);
      const close = event.target.closest("[data-close-dialog]");
      if (close) return $(`#${close.dataset.closeDialog}`).close();
      const simCourseButton = event.target.closest("[data-sim-course]");
      if (simCourseButton) {
        state.simulatorCourseId = simCourseButton.dataset.simCourse;
        state.simulatorAbsences = 0;
        const simulator = simCourseButton.closest(".simulator");
        const wrapper = document.createElement("div");
        wrapper.innerHTML = renderSimulator();
        simulator.replaceWith(wrapper.firstElementChild);
        return;
      }
      const simAbsenceButton = event.target.closest("[data-sim-absence]");
      if (simAbsenceButton) return updateSimulator(Number(simAbsenceButton.dataset.simAbsence));
      const step = event.target.closest("[data-sim-step]");
      if (step) return updateSimulator(state.simulatorAbsences + Number(step.dataset.simStep));
      const archives = event.target.closest("[data-toggle-archives]");
      if (archives) {
        if (archives.dataset.toggleArchives === "attendance") {
          state.showArchivedAttendance = !state.showArchivedAttendance;
          state.simulatorCourseId = null;
          state.simulatorAbsences = 0;
        } else {
          state.showArchivedCourses = !state.showArchivedCourses;
        }
        return render();
      }
    });
    $("#main-nav").addEventListener("dragstart", (event) => {
      const entry = event.target.closest?.("[data-page-entry]");
      if (!state.pageManageMode || !entry) return event.preventDefault();
      draggedPageId = entry.dataset.pageEntry;
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", draggedPageId);
      const placeholder = document.createElement("div");
      placeholder.className = "nav-drop-placeholder";
      placeholder.style.height = `${entry.offsetHeight}px`;
      // ドラッグ画像が作られた後で元の行を隠し、同じ場所にグレーの枠を置く。
      setTimeout(() => {
        if (draggedPageId !== entry.dataset.pageEntry) return;
        entry.after(placeholder);
        entry.classList.add("is-drag-source");
      });
    });
    $("#main-nav").addEventListener("dragover", (event) => {
      if (!draggedPageId) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      placePageDropPlaceholder(event.clientY);
    });
    $("#main-nav").addEventListener("drop", (event) => {
      if (!draggedPageId) return;
      event.preventDefault();
      placePageDropPlaceholder(event.clientY);
      const order = pageOrderFromPlaceholder();
      cleanupPageDrag();
      savePageOrder(order);
    });
    $("#main-nav").addEventListener("dragend", cleanupPageDrag);
    document.addEventListener("dragstart", (event) => {
      const card = event.target.closest?.("[data-custom-card]");
      if (!state.layoutEditMode || !card) return;
      draggedCardIndex = Number(card.dataset.customCardIndex);
      const cardBounds = card.getBoundingClientRect();
      draggedCardOffset = { x: event.clientX - cardBounds.left, y: event.clientY - cardBounds.top };
      card.classList.add("is-dragging");
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(draggedCardIndex));
      createTransparentDragImage(event);
      const definition = cardDefinition(card.dataset.customCard);
      cardDropPreview = document.createElement("div");
      cardDropPreview.className = "grid-drop-preview";
      cardDropPreview.innerHTML = `<strong>${esc(definition?.name || "カード")}</strong><span>ここに配置</span>`;
      card.closest(".custom-grid")?.append(cardDropPreview);
    });
    document.addEventListener("dragover", (event) => {
      const grid = event.target.closest?.(".custom-grid");
      if (draggedCardIndex === null || !grid) return;
      event.preventDefault();
      const position = updateCardDropPreview(event, grid);
      event.dataTransfer.dropEffect = position?.valid ? "move" : "none";
    });
    document.addEventListener("drop", (event) => {
      const grid = event.target.closest?.(".custom-grid");
      if (draggedCardIndex === null || !grid) return;
      event.preventDefault();
      const movedIndex = draggedCardIndex;
      const position = updateCardDropPreview(event, grid);
      cleanupCardDrag();
      if (!position?.valid) return toast("その位置には別のカードがあります");
      moveCard(movedIndex, position.x, position.y);
    });
    document.addEventListener("dragend", cleanupCardDrag);
    // 区切りの開閉は描き直さずに覚えておく（toggle は伝播しないため捕捉で受ける）。
    document.addEventListener("toggle", (event) => {
      const group = event.target.closest?.("details[data-task-group]");
      if (!group || group !== event.target) return;
      updateTaskView({ collapsed: { ...taskView().collapsed, [group.dataset.taskGroup]: !group.open } }, { rerender: false }).catch(() => {});
    }, true);
    document.addEventListener("change", (event) => {
      if (event.target.matches("[data-task-view-select]")) return updateTaskView({ [event.target.dataset.taskViewSelect]: event.target.value });
      if (event.target.matches("[data-lesson-select]")) return setLessonSelection([event.target.dataset.lessonSelect], event.target.checked);
      if (event.target.matches("[data-completion-course]")) return setCompletionCourseSelection(event.target.dataset.completionCourse, event.target.checked);
      if (event.target.id === "sim-course") {
        state.simulatorCourseId = event.target.value;
        state.simulatorAbsences = 0;
        const simulator = event.target.closest(".simulator");
        const wrapper = document.createElement("div");
        wrapper.innerHTML = renderSimulator();
        simulator.replaceWith(wrapper.firstElementChild);
      }
    });
    document.addEventListener("input", (event) => { if (event.target.id === "sim-absence") updateSimulator(Number(event.target.value)); });
  }

  function refreshNextCourseCard() {
    const current = $('[data-dashboard-card="next-course"]');
    if (!current || state.layoutEditMode || !snapshotReady()) return;
    const size = current.classList.contains("card-size-small") ? "small" : "medium";
    current.querySelector(".custom-widget-content").innerHTML = renderNextCourseWidget(size);
  }

  // お知らせ一覧。開いた時点の未読に「新着」を付け、開いたらすべて既読にする。
  // 取得とポップアップは notices.js が受け持ち、ここでは一覧とサイドバーの未読数だけを扱う。
  const NoticeRules = globalThis.StudylogNoticeRules;
  let noticeHighlightIds = new Set();

  function noticesAvailable() {
    return Boolean(NoticeRules && globalThis.StudylogNotices && globalThis.chrome?.storage?.local && chrome.storage.onChanged);
  }

  async function refreshNoticeBadge() {
    if (!noticesAvailable()) return;
    const { notices, state: noticeState } = await StudylogNotices.load();
    const count = NoticeRules.unread(notices, noticeState).length;
    const badge = $("#notices-badge");
    badge.hidden = !count;
    badge.textContent = count > 99 ? "99+" : String(count);
    $("#open-notices-dialog").setAttribute("aria-label", count ? `お知らせ（未読${count}件）` : "お知らせ");
  }

  function noticeStatusText(cache) {
    if (cache.error && !cache.fetchedAt) return "お知らせを確認できませんでした。ネットにつながっているか確かめてください。";
    if (cache.error) return `最終確認: ${formatDateTime(cache.fetchedAt)}（その後の確認に失敗しました）`;
    if (cache.fetchedAt) return `最終確認: ${formatDateTime(cache.fetchedAt)}`;
    return "まだ確認していません。";
  }

  function renderNoticeItem(item) {
    const tags = [
      noticeHighlightIds.has(item.id) ? `<span class="notice-tag is-new">新着</span>` : "",
      item.important ? `<span class="notice-tag is-important">重要</span>` : "",
      item.kind === "version" ? `<span class="notice-tag is-version">アップデート</span>` : ""
    ].join("");
    const date = item.date ? `<time datetime="${esc(item.date)}">${esc(NoticeRules.formatDate(item.date))}</time>` : "";
    const link = item.url ? `<a class="secondary-button notice-link" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.urlLabel || "リンクを開く")}</a>` : "";
    const classes = ["notice-item", noticeHighlightIds.has(item.id) ? "is-unread" : "", item.important ? "is-important" : "", item.kind === "version" ? "is-version" : ""].filter(Boolean).join(" ");
    return `<li class="${classes}">
      ${tags || date ? `<div class="notice-meta">${tags}${date}</div>` : ""}
      <h3>${esc(item.title)}</h3>
      ${item.body ? `<p>${esc(item.body)}</p>` : ""}
      ${link}
    </li>`;
  }

  async function renderNoticesDialog() {
    const { notices, cache } = await StudylogNotices.load();
    $("#notices-dialog-body").innerHTML = notices.length
      ? `<ol class="notices-list">${notices.map(renderNoticeItem).join("")}</ol>`
      : `<div class="notices-empty"><strong>お知らせはまだありません</strong><span>新しいお知らせが届くと、スタログやダッシュボードを開いたときに右下でお知らせします。</span></div>`;
    $("#notices-status").textContent = noticeStatusText(cache);
  }

  // 開いている一覧に出ている未読は、その場で既読にする（「新着」の印は閉じるまで残す）。
  async function readVisibleNotices() {
    const { notices, state: noticeState } = await StudylogNotices.load();
    const unread = NoticeRules.unread(notices, noticeState).map((item) => item.id);
    unread.forEach((id) => noticeHighlightIds.add(id));
    await renderNoticesDialog();
    if (unread.length) await StudylogNotices.markRead(unread);
  }

  async function openNoticesDialog() {
    if (!noticesAvailable()) return;
    noticeHighlightIds = new Set();
    await readVisibleNotices();
    const dialog = $("#notices-dialog");
    if (!dialog.open) dialog.showModal();
  }

  async function refreshNoticesNow() {
    const button = $("#notices-refresh");
    button.disabled = true;
    button.textContent = "確認中…";
    try {
      const result = await StudylogNotices.requestRefresh({ manual: true });
      if (!result?.ok) toast("お知らせを確認できませんでした");
      else if (!result.fetched) toast("少し前に確認したばかりです。1分ほどおいてください");
      else toast("お知らせを確認しました");
      await readVisibleNotices();
    } finally {
      button.disabled = false;
      button.textContent = "今すぐ確認";
    }
  }

  function installNotices() {
    if (!noticesAvailable()) {
      $("#open-notices-dialog").hidden = true;
      return;
    }
    $("#open-notices-dialog").addEventListener("click", () => openNoticesDialog().catch(() => {}));
    $("#notices-refresh").addEventListener("click", () => refreshNoticesNow().catch(() => {}));
    $("#notices-dialog").addEventListener("close", () => { noticeHighlightIds = new Set(); });
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !(changes[NoticeRules.CACHE_KEY] || changes[NoticeRules.STATE_KEY])) return;
      refreshNoticeBadge().catch(() => {});
      if ($("#notices-dialog").open) readVisibleNotices().catch(() => {});
    });
    StudylogNotices.mount({ surface: "dashboard", openList: () => openNoticesDialog().catch(() => {}) });
    refreshNoticeBadge().catch(() => {});
    const params = new URLSearchParams(location.search);
    if (params.get("notices") === "1") {
      params.delete("notices");
      history.replaceState(history.state, "", `${location.pathname}${params.size ? `?${params}` : ""}${location.hash}`);
      openNoticesDialog().catch(() => {});
    }
  }

  function installStorageSync() {
    if (!globalThis.chrome?.storage?.onChanged) return;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      let changed = false;
      let dismissedElsewhere = false;
      if (changes[SNAPSHOT_KEY]) {
        state.snapshot = changes[SNAPSHOT_KEY].newValue || null;
        StudylogDateRules.reconcileSnapshot(state.snapshot);
        changed = true;
      }
      if (changes[PREFS_KEY]) {
        const before = new Set(state.prefs.notRequired);
        state.prefs = normalizePreferences(changes[PREFS_KEY].newValue || {});
        dismissedElsewhere = state.prefs.notRequired.some((key) => !before.has(key));
        $("#show-portal-schedule-memo").checked = state.prefs.showPortalScheduleMemo;
        syncQuizFeatureSettingsUi();
        if (!pageExists(state.view)) state.view = state.prefs.startPageId;
        changed = true;
      }
      if (changes[StudylogReportFeedback.STORE_KEY]) {
        state.feedbackStore = StudylogReportFeedback.normalizeStore(changes[StudylogReportFeedback.STORE_KEY].newValue);
        changed = true;
      }
      if (changes[StudylogReportFeedback.READ_KEY]) {
        state.feedbackRead = changes[StudylogReportFeedback.READ_KEY].newValue || {};
        changed = true;
      }
      if (!changed) return;
      updateDataSummary();
      render();
      // 取り直した課題や、スタログ側で「対応不要」にした操作で、該当する項目が増えることがある。
      if (changes[SNAPSHOT_KEY] || dismissedElsewhere) promptNotRequired();
    });
  }

  async function initialize() {
    const stored = await storageGet([SNAPSHOT_KEY, PREFS_KEY, StudylogReportFeedback.STORE_KEY, StudylogReportFeedback.READ_KEY]);
    state.snapshot = stored[SNAPSHOT_KEY] || null;
    state.feedbackStore = StudylogReportFeedback.normalizeStore(stored[StudylogReportFeedback.STORE_KEY]);
    state.feedbackRead = stored[StudylogReportFeedback.READ_KEY] || {};
    if (StudylogDateRules.reconcileSnapshot(state.snapshot)) await storageSet({ [SNAPSHOT_KEY]: state.snapshot });
    state.prefs = normalizePreferences(stored[PREFS_KEY] || {});
    state.view = state.prefs.startPageId;
    const requestedView = new URLSearchParams(location.search).get("view");
    if (pageExists(requestedView)) state.view = requestedView;
    $("#data-quality-help").innerHTML = featureInfo("data-quality");
    installEvents();
    syncQuizFeatureSettingsUi();
    installStorageSync();
    try {
      installNotices();
    } catch (error) {
      // お知らせが使えなくても、ダッシュボード本体は開く。
      console.warn(error);
    }
    updateDataSummary();
    render();
    promptNotRequired();
    try { globalThis.chrome?.runtime?.sendMessage?.({ type: "studylog-bridge:agent-export" })?.catch?.(() => {}); } catch {}
    // 開いたまま日付が変わったら、「今日」・日付の区切りを含めて描き直す。
    let renderedDay = memoDay();
    setInterval(() => {
      const day = memoDay();
      if (day !== renderedDay && !state.layoutEditMode && !document.querySelector("dialog[open]")) {
        renderedDay = day;
        render();
        return;
      }
      refreshNextCourseCard();
    }, 30_000);
  }

  initialize().catch((error) => {
    console.error(error);
    $("#app-view").innerHTML = `<div class="empty-state"><h1>ダッシュボードを開けませんでした</h1><p>${esc(error.message)}</p></div>`;
  });
})();
