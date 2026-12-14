(() => {
  "use strict";

  // Agent（AIのコーディング支援など）が読むための書き出し。
  // 中身は chrome.storage.local の生データのまま。一時的なキーと秘密の値（Webhook URL・トークン）は入れない。
  // 代わりにインデックスで、データごとの場所・件数・取得日時・取得範囲・「取得済み／0件／未取得」を示す。
  // 依存: StudylogBackupRules・StudylogTaskRules・StudylogDigestRules。

  const FORMAT = "studylog-lab-agent-export";
  const FORMAT_VERSION = 1;
  const FILENAME = "studylog-lab-agent-data.json";

  const SNAPSHOT_KEY = "studylogBridgeSnapshotV1";
  const PREFS_KEY = "studylogDashboardPreferencesV1";
  const AUTO_COLLECT_STATE_KEY = "studylogBridgeAutoCollectV1";
  const FEEDBACK_KEY = "studylogReportFeedbackV1";
  const FEEDBACK_READ_KEY = "studylogReportFeedbackReadV1";
  const QUICK_MEMO_PREFIX = "studylogQuickMemoV1:";
  const LESSON_PAGES_KEY = "studylogLessonPagesV1";

  // 書き出しに入りうる保存キーの説明。ここに無い studylog* キーはテストで失敗させる。
  const KEY_DESCRIPTIONS = Object.freeze({
    [SNAPSHOT_KEY]: "スタログから取得した学習データ（科目・課題・授業回・配布物・時間割）",
    [PREFS_KEY]: "ダッシュボードの設定。manualCompleted（手動完了）・notRequired（対応不要）は課題のキー（reportKey）の配列。秘密の値は除いてある",
    [FEEDBACK_KEY]: "先生からの返信（レポートの評価コメント・得点・評価日時）。items のキーは課題のキー（reportKey）",
    [FEEDBACK_READ_KEY]: "先生からの返信の既読の記録",
    studylogCourseSectionsV1: "科目ページの各欄・サイドメニューの開閉の状態",
    studylogLessonPagesV1: "授業回ページの本文（教材一覧・お知らせ・授業内容）。pages のキーは「年度:classId:directoryId」。保存リンクの文字と拡張機能の表示は入っていない",
    studylogAttendanceWatchStateV1: "出席確認の見張りの履歴と、受付状態の基準",
    studylogDownloadSettingsV1: "一括ダウンロードの設定",
    studylogMsSigninV1: "Microsoft サインインの自動スキップの設定",
    studylogNoticesStateV1: "STUDYLOG-LAB からのお知らせの既読・表示の記録",
    [QUICK_MEMO_PREFIX]: "クイックメモ（キーの続きが weekday:曜日 または course:classId）"
  });

  // chrome.storage.session・sessionStorage にだけ置くキー。書き出しの対象にならない。
  const NOT_LOCAL_KEYS = Object.freeze(["studylogMsSigninTabMarksV1", "studylogSavePermissionWindowV1", "studylogMsSigninEntryV1", "studylogQuizImportJobV1", "studylogQuizReviewCacheV1"]);

  const README = Object.freeze([
    "STUDYLOG-LAB（スタログ用のChrome拡張機能）が書き出したデータ。読み取り専用で、ここを書き換えても拡張機能には反映されない。",
    "データは最後にスタログを開いて取得したときのもの。古さは index の collectedAt と exportedAt で判断する。",
    "index.datasets の status が not-collected のデータは「まだ取得していない」という意味。「存在しない」と言い切らない。empty は取得したうえで0件。",
    "取得範囲（coverage）の外のこと（ほかの年度・取得していない科目・時間割の範囲外の日付）は、このファイルからは分からない。",
    "課題（reports）の各要素の taskState がダッシュボードと同じ判定の状態。意味は index.taskStates。status はスタログの表示のまま。",
    "日時は ISO 8601。YYYY-MM-DD の日付はスタログ（日本時間）の暦の日付。academicYear は4月始まりの年度。",
    "href が / で始まるものは https://portal.iwasaki.ac.jp からのパス。"
  ]);

  const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const array = (value) => Array.isArray(value) ? value : [];
  const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const uniqueSorted = (values) => [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ""))].sort((a, b) => String(a).localeCompare(String(b), "ja", { numeric: true }));

  function latest(values) {
    const times = values.map((value) => [value, Date.parse(value || "")]).filter(([, time]) => Number.isFinite(time));
    if (!times.length) return null;
    return times.reduce((best, item) => item[1] > best[1] ? item : best)[0];
  }

  function knownKey(key) {
    return Object.hasOwn(KEY_DESCRIPTIONS, key) || String(key).startsWith(QUICK_MEMO_PREFIX);
  }

  function describeKey(key) {
    return String(key).startsWith(QUICK_MEMO_PREFIX) ? KEY_DESCRIPTIONS[QUICK_MEMO_PREFIX] : KEY_DESCRIPTIONS[key] || "説明の無いデータ";
  }

  // 秘密の値と一時的なキーを除いた、書き出してよい保存データ。
  function exportableStorage(all) {
    const groups = globalThis.StudylogBackupRules.classify(all);
    const data = {};
    for (const [id, content] of Object.entries(groups)) {
      if (id === "connections" || !isPlainObject(content)) continue;
      Object.assign(data, content);
    }
    return data;
  }

  // 課題に、ダッシュボードと同じ判定の状態を1項目添える。元の項目は変えない。
  function withTaskStates(snapshot, prefs) {
    if (!isPlainObject(snapshot) || !Array.isArray(snapshot.reports)) return snapshot;
    const Tasks = globalThis.StudylogTaskRules;
    const Digest = globalThis.StudylogDigestRules;
    const manual = new Set(array(prefs?.manualCompleted));
    const notRequired = new Set(array(prefs?.notRequired));
    const byLesson = new Map();
    for (const report of snapshot.reports) {
      const id = `${report?.classId || ""}:${report?.directoryId || ""}`;
      if (!byLesson.has(id)) byLesson.set(id, []);
      byLesson.get(id).push(report);
    }
    const reports = snapshot.reports.map((report) => {
      if (!isPlainObject(report)) return report;
      const digest = Digest.resolution(report, byLesson.get(`${report.classId || ""}:${report.directoryId || ""}`) || []);
      return { ...report, reportKey: Tasks.reportKey(report), taskState: Tasks.taskState(report, { manual, notRequired, digest }) };
    });
    return { ...snapshot, reports };
  }

  function statusOf(value) {
    if (value === undefined || value === null) return "not-collected";
    if (Array.isArray(value)) return value.length ? "collected" : "empty";
    if (isPlainObject(value)) return Object.keys(value).length ? "collected" : "empty";
    return "collected";
  }

  function countOf(value) {
    if (Array.isArray(value)) return value.length;
    if (isPlainObject(value)) return Object.keys(value).length;
    return value === undefined || value === null ? 0 : 1;
  }

  function yearsOf(items) {
    return uniqueSorted(array(items).map((item) => Number(item?.academicYear) || null));
  }

  function freshness(snapshot, field) {
    const byYear = {};
    for (const [year, value] of Object.entries(isPlainObject(snapshot?.freshnessByYear) ? snapshot.freshnessByYear : {})) {
      if (value?.[field]) byYear[year] = value[field];
    }
    return byYear;
  }

  // 授業回は科目ごとに取りに行くので、科目ごとの取得日時と、まだ取っていない科目を出す。
  function lessonCoverage(snapshot, autoCollect) {
    const years = isPlainObject(autoCollect?.years) ? autoCollect.years : {};
    const byClass = {};
    for (const [year, state] of Object.entries(years)) {
      for (const [classId, at] of Object.entries(isPlainObject(state?.directoriesByClass) ? state.directoriesByClass : {})) {
        if (at) byClass[`${year}:${classId}`] = at;
      }
    }
    const currentYear = Number(snapshot?.academicYear) || null;
    const currentCourses = array(snapshot?.courses).filter((course) => !currentYear || Number(course?.academicYear) === currentYear);
    const withLessons = new Set(array(snapshot?.directories).map((item) => `${item?.academicYear || ""}:${item?.classId || ""}`));
    const notCollectedClassIds = uniqueSorted(currentCourses
      .filter((course) => !byClass[`${course.academicYear}:${course.classId}`] && !withLessons.has(`${course.academicYear}:${course.classId}`))
      .map((course) => String(course.classId)));
    return { collectedAtByYearAndClass: byClass, notCollectedClassIdsInCurrentYear: notCollectedClassIds };
  }

  function dataset(id, label, path, value, extra = {}) {
    return { id, label, path, status: statusOf(value), count: countOf(value), ...extra };
  }

  function buildIndex(data, all, { now }) {
    const snapshot = isPlainObject(data[SNAPSHOT_KEY]) ? data[SNAPSHOT_KEY] : undefined;
    const autoCollect = all?.[AUTO_COLLECT_STATE_KEY];
    const snapPath = (field) => `data.${SNAPSHOT_KEY}.${field}`;
    const field = (name) => snapshot ? snapshot[name] : undefined;
    const reportAt = freshness(snapshot, "reportStatusCollectedAt");
    const subjectAt = freshness(snapshot, "subjectStatusCollectedAt");
    const lessons = lessonCoverage(snapshot, autoCollect);
    const slots = array(field("timetableSlots"));
    const slotDates = uniqueSorted(slots.map((slot) => slot?.date));
    const feedback = data[FEEDBACK_KEY];
    const feedbackItems = isPlainObject(feedback?.items) ? feedback.items : undefined;
    const memoKeys = Object.keys(data).filter((key) => key.startsWith(QUICK_MEMO_PREFIX));
    const lessonPages = isPlainObject(data[LESSON_PAGES_KEY]?.pages) ? data[LESSON_PAGES_KEY].pages : undefined;

    const datasets = [
      dataset("courses", "科目", snapPath("courses"), field("courses"), {
        collectedAt: latest([...Object.values(subjectAt), field("pastCoursesCollectedAt")]),
        collectedAtByYear: subjectAt,
        coverage: { academicYears: yearsOf(field("courses")), pastCoursesCollectedAt: field("pastCoursesCollectedAt") || null },
        joinKey: "academicYear + classId"
      }),
      dataset("reports", "課題・テスト（taskState 付き）", snapPath("reports"), field("reports"), {
        collectedAt: latest(Object.values(reportAt)),
        collectedAtByYear: reportAt,
        coverage: { academicYears: yearsOf(field("reports")), classIds: uniqueSorted(array(field("reports")).map((item) => String(item?.classId || ""))) },
        joinKey: "reportKey（返信・手動完了・対応不要と同じキー）／classId で科目、classId + directoryId で授業回"
      }),
      dataset("lessons", "授業回", snapPath("directories"), field("directories"), {
        collectedAt: latest([...Object.values(lessons.collectedAtByYearAndClass), field("lessonListCollectedAt")]),
        coverage: {
          academicYears: yearsOf(field("directories")),
          datedCount: array(field("directories")).filter((item) => item?.lessonDate).length,
          note: "lessonDate の根拠は dateSource（getLessonList・timetable・directoryTitle・reportDate が確定、lessonSchedule が起点からの回数順推定）",
          ...lessons
        },
        joinKey: "academicYear + classId + directoryId"
      }),
      dataset("lessonSchedules", "科目ごとの実施日・実施単元の一覧", snapPath("lessonSchedules"), field("lessonSchedules"), {
        collectedAt: latest([field("lessonListCollectedAt"), ...Object.values(isPlainObject(field("lessonSchedules")) ? field("lessonSchedules") : {}).map((item) => item?.updatedAt)]),
        joinKey: "キー「年度:classId」"
      }),
      dataset("lessonPages", "授業回ページの本文（教材一覧・お知らせ・授業内容）", `data.${LESSON_PAGES_KEY}.pages`, lessonPages, {
        collectedAt: latest(Object.values(lessonPages || {}).map((page) => page?.capturedAt)),
        coverage: {
          lessons: Object.values(lessonPages || {}).map((page) => ({ academicYear: page?.academicYear ?? null, classId: page?.classId, directoryId: page?.directoryId, capturedAt: page?.capturedAt })),
          note: "スタログで開いた授業回だけ。開いていない回の本文は分からない（「書かれていない」とは限らない）。各ページの capturedAt が読んだ日時"
        },
        joinKey: "pages のキー「年度:classId:directoryId」= 授業回（lessons）と同じ組"
      }),
      dataset("materials", "授業回の配布物・項目", snapPath("directoryItems"), field("directoryItems"), {
        coverage: { academicYears: yearsOf(field("directoryItems")), note: "開いた授業回のページと授業回の一覧から読んだもの。ファイルの中身は入っていない" },
        joinKey: "academicYear + classId + directoryId"
      }),
      dataset("timetable", "時間割のコマ", snapPath("timetableSlots"), field("timetableSlots"), {
        collectedAt: field("collectedAt") || null,
        coverage: {
          dateRange: slotDates.length ? { from: slotDates[0], to: slotDates.at(-1) } : null,
          dates: slotDates,
          slotsWithoutDate: slots.filter((slot) => !slot?.date).length,
          weekStart: field("timetableWeekStart") || null,
          note: "トップページで表示した週のコマだけ。範囲外の日付の授業の有無は分からない"
        }
      }),
      dataset("feedback", "先生からの返信", `data.${FEEDBACK_KEY}.items`, feedbackItems, {
        collectedAt: latest(Object.values(feedbackItems || {}).map((item) => item?.checkedAt)),
        coverage: { note: "採点済みのレポートの結果ページを読んだもの。読み直しは少しずつ行うので、最新でない項目がある。各項目の checkedAt が読んだ日時" },
        joinKey: "items のキー = reports の reportKey"
      }),
      dataset("feedbackRead", "返信の既読", `data.${FEEDBACK_READ_KEY}`, data[FEEDBACK_READ_KEY]),
      dataset("memos", "クイックメモ（1件ずつ別のキー。場所は paths）", "data", memoKeys.length ? memoKeys : undefined, { paths: memoKeys.map((key) => `data["${key}"]`) }),
      dataset("preferences", "ダッシュボードの設定（手動完了・対応不要を含む）", `data.${PREFS_KEY}`, data[PREFS_KEY]),
      dataset("attendanceWatch", "出席確認の見張りの記録", "data.studylogAttendanceWatchStateV1", data.studylogAttendanceWatchStateV1)
    ];

    const keys = Object.keys(data).sort().map((key) => ({ key, path: `data["${key}"]`, description: describeKey(key), known: knownKey(key) }));
    return {
      lastSyncAt: snapshot?.collectedAt || null,
      currentAcademicYear: Number(snapshot?.academicYear) || null,
      datasets,
      keys,
      taskStates: globalThis.StudylogTaskRules.TASK_STATES,
      generatedAt: new Date(now).toISOString()
    };
  }

  function buildExport(all, { now = Date.now(), extensionVersion = "" } = {}) {
    const data = exportableStorage(all);
    if (isPlainObject(data[SNAPSHOT_KEY])) data[SNAPSHOT_KEY] = withTaskStates(data[SNAPSHOT_KEY], data[PREFS_KEY]);
    return {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      exportedAt: new Date(now).toISOString(),
      extensionVersion: String(extensionVersion || ""),
      readme: README,
      index: buildIndex(data, all, { now }),
      data: clone(data)
    };
  }

  // 書き直しが要る変更か。一時的なキーだけの変更では書き出さない。
  function affectsExport(changedKeys) {
    const Backup = globalThis.StudylogBackupRules;
    return array(changedKeys).some((key) => String(key).startsWith("studylog") && Backup.categoryOfKey(key) !== "");
  }

  globalThis.StudylogAgentExportRules = Object.freeze({ FORMAT, FORMAT_VERSION, FILENAME, KEY_DESCRIPTIONS, NOT_LOCAL_KEYS, README, knownKey, exportableStorage, buildExport, affectsExport });
})();
