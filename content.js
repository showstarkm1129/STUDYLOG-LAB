(() => {
  "use strict";

  const STORAGE_KEY = "studylogBridgeSnapshotV1";
  const PREFS_KEY = "studylogDashboardPreferencesV1";
  const COURSE_SECTIONS_KEY = "studylogCourseSectionsV1";
  const COURSE_SECTION_IDS = ["div-class-contents", "div-class-news", "div-class-syllabuses"];
  const COURSE_SIDEBAR_STATE_KEY = "sidebar";
  const COURSE_SIDEBAR_REOPEN_ID = "studylog-course-sidebar-reopen";
  let courseSections = {};
  const AUTO_COLLECT_STATE_KEY = "studylogBridgeAutoCollectV1";
  const AUTO_COLLECT_INTERVAL_MS = 30 * 60 * 1000;
  const AUTO_COLLECT_RETRY_MS = 5 * 60 * 1000;
  const STATUS_REFRESH_DELAY_MS = 15 * 1000;
  const STATUS_REFRESH_SESSION_KEY = "studylogBridgeStatusRefreshV1";
  const ROOT_ID = "studylog-bridge-root";
  const QUICK_MEMO_ROOT_ID = "studylog-quick-memo";
  const QUICK_MEMO_PREFIX = "studylogQuickMemoV1:";
  const COURSE_NAVIGATION_WARNING = "受講中はWebブラウザの「←」ボタンを使用しないでください。また、一度に複数のタブやブラウザを開いて受講しないでください。成績が正しく送信されない可能性があります。";
  const WEEKDAY_NAMES = ["日", "月", "火", "水", "木", "金", "土"];
  const quickMemoTexts = new Map();
  const courseNavigationMarkup = new WeakMap();
  let quickMemoEditor = null;
  let quickMemoOpenRequest = 0;
  let pendingTimetableRequest = null;
  // この画面で切り替えを確かめた週の開始日。前の訪問で保存した週は、開き直した画面の週と一致するとは限らない。
  let displayedTimetableStart = null;
  const QUIZ_INSPECTOR_ROOT_ID = "studylog-quiz-inspector-root";
  const QUIZ_TRACE_SESSION_KEY = "studylogQuizTraceV1";
  const QUIZ_TRACE_LIMIT = 250;
  const CLASS_PATH = /\/lms\/class\/(?:grade\/)?(?<classId>\d+)(?:\/(?<directoryId>\d+))?/;
  const PERIOD_TIMES = StudylogAttendanceWatchRules.periodTimes;

  const text = (element) => (element?.textContent || "").replace(/\s+/g, " ").trim();
  const array = (value) => Array.isArray(value) ? value : [];
  const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" }[character]));
  const normalize = (value) => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const pad = (value) => String(value).padStart(2, "0");
  const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  // 今日・今の分は学校（日本時間）で決める。isoDay は暦の日付を表す Date（端末の0時）にだけ使う。
  const schoolClock = (now = new Date()) => StudylogDateRules.schoolParts(now);
  const JAPAN_TIME = { timeZone: "Asia/Tokyo" };
  const uniqueBy = (items, key) => [...new Map(items.map((item) => [key(item), item])).values()];
  const mergeBy = (existing, incoming, key) => {
    const merged = new Map(existing.map((item) => [key(item), item]));
    incoming.forEach((item) => merged.set(key(item), { ...merged.get(key(item)), ...Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) }));
    return [...merged.values()];
  };
  const numberOrUndefined = (value) => {
    const match = String(value ?? "").match(/\d+/);
    return match ? Number(match[0]) : undefined;
  };

  function parseClassLink(href) {
    const match = String(href || "").match(CLASS_PATH);
    return match?.groups ? { classId: match.groups.classId, directoryId: match.groups.directoryId } : {};
  }

  function pageKind() {
    const path = location.pathname;
    if (path.includes("sMyPage.php")) return "mypage";
    if (/^\/lms\/class\//.test(path)) return "class";
    if (path === "/lms/" || path === "/lms") return "top";
    if (path.includes("/lms/schedule/")) return "schedule";
    return "other";
  }

  function isQuizScreen() {
    return /\/quiz(?:\/|\.php(?:\/|$)|$)/i.test(location.pathname)
      || /quiz/i.test(location.search)
      || Boolean(document.querySelector('form[action*="/quiz/"][method="post"], #div-quiz-question, [data-page-type="quiz"]'));
  }

  function isQuizDebugMode() {
    return new URLSearchParams(location.search).get("studylogBridgeDebug") === "1";
  }

  function hideCourseNavigationWarning() {
    if (!/^\/lms\/class\//.test(location.pathname) || isQuizScreen()) return;
    const warning = normalize(COURSE_NAVIGATION_WARNING);
    for (const element of document.body?.querySelectorAll("p, div, li, td, th, span, section, aside, article") || []) {
      if (normalize(element.textContent) !== warning || element.hidden) continue;
      let target = element;
      for (let parent = element.parentElement, depth = 0; parent && parent !== document.body && depth < 4; parent = parent.parentElement, depth++) {
        if (normalize(parent.textContent) !== warning) break;
        target = parent;
      }
      target.hidden = true;
      target.style.setProperty("display", "none", "important");
      break;
    }
  }

  function pageScene() {
    if (isQuizScreen()) return "quiz";
    const kind = pageKind();
    if (kind === "class") return readClassContext().directoryId ? "directory" : "class";
    return kind;
  }

  function readScheduleStartDate(url) {
    try {
      const requestUrl = new URL(url, location.origin);
      const value = requestUrl.searchParams.get("startDate") || requestUrl.searchParams.get("startdate");
      return StudylogDateRules.validIsoDate(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  function readClassContext() {
    const fromDom = document.querySelector("#input-current-class-id")?.value;
    const fromPath = parseClassLink(location.pathname);
    return {
      classId: fromDom || fromPath.classId,
      directoryId: document.querySelector("#div-class-contents")?.getAttribute("directory_id") || fromPath.directoryId
    };
  }

  function readAcademicYear(fallbackYear) {
    const candidates = [
      document.querySelector("#select-year")?.value,
      text(document.querySelector("#select-year option:checked")),
      document.querySelector("[name='year']")?.value,
      document.querySelector("[data-academic-year]")?.getAttribute("data-academic-year")
    ];
    const found = candidates.map((value) => String(value || "").match(/(20\d{2})/)).find(Boolean);
    return found ? Number(found[1]) : Number(fallbackYear || StudylogAutoSyncRules.currentAcademicYear());
  }

  // 今の年度。年度の選択欄が無いページでは、保存済みの年度ではなく暦から決める（4月に前年度のまま残さない）。
  function currentPageAcademicYear() {
    return readAcademicYear(StudylogAutoSyncRules.currentAcademicYear());
  }

  function dateFromLessonText(value, academicYear) {
    return StudylogDateRules.fromText(value, { academicYear, compact: true });
  }

  function parseDirectoriesFromDocument(doc, classId, academicYear, source) {
    const links = [...doc.querySelectorAll(".a-open-contents[directory_id], .a-load-contents[directory_id], li[directory_id] > div .x-directory-name")];
    return uniqueBy(links.map((link) => ({
      classId,
      directoryId: link.getAttribute("directory_id") || link.closest("li[directory_id]")?.getAttribute("directory_id"),
      parentDirectoryId: link.closest("li[directory_id]")?.parentElement.closest("li[directory_id]")?.getAttribute("directory_id") || null,
      title: text(link),
      lessonNumber: Number(text(link).match(/第\s*0?(\d+)\s*回/)?.[1]) || undefined,
      lessonDate: dateFromLessonText(text(link), academicYear),
      dateSource: dateFromLessonText(text(link), academicYear) ? "directoryTitle" : undefined,
      source
    })).filter((item) => item.directoryId), (item) => `${item.classId}:${item.directoryId}`);
  }

  function readDirectories(fallbackYear) {
    const context = readClassContext();
    if (!context.classId) return [];
    return parseDirectoriesFromDocument(document, context.classId, readAcademicYear(fallbackYear), "classPageDom");
  }

  function storeLessonSchedule(snapshot, academicYear, classId, schedule) {
    if (!snapshot || !schedule || !classId) return;
    snapshot.lessonSchedules = {
      ...(snapshot.lessonSchedules && typeof snapshot.lessonSchedules === "object" ? snapshot.lessonSchedules : {}),
      [StudylogDateRules.scheduleKey(academicYear, classId)]: schedule
    };
  }

  function mergeScheduleAnchors(existing, incoming, now = new Date()) {
    const yearStart = `${StudylogAutoSyncRules.currentAcademicYear(now.getTime())}-04-01`;
    const valid = [...array(existing), ...array(incoming)].filter((anchor) => anchor
      && StudylogDateRules.validIsoDate(anchor.date) && anchor.date >= yearStart
      && /^\d+$/.test(String(anchor.classId || "")) && /^\d+$/.test(String(anchor.directoryId || "")));
    return uniqueBy(valid, (anchor) => `${anchor.date}:${anchor.period || ""}:${anchor.classId}:${anchor.directoryId}`);
  }

  function classifyLearningItem(value, href = "") {
    if (/レポート|課題/.test(value) || /\/report\//.test(href)) return "report";
    if (/クイズ|テスト|試験/.test(value) || /\/quiz\//.test(href)) return "test";
    if (/アンケート/.test(value)) return "survey";
    if (/動画/.test(value)) return "video";
    if (/資料|ファイル|教材/.test(value)) return "material";
    return "other";
  }

  function readDeadline(value) {
    const labelled = value.match(/(?:提出(?:期限|締切)?|締切|期限|回答期限|終了(?:日時|日)?)[^0-9０-９]{0,20}((?:20)?[0-9０-９]{2,4}\s*[\/年.\-]\s*[0-9０-９]{1,2}\s*[\/月.\-]\s*[0-9０-９]{1,2}(?:\s*日)?(?:\s*(?:[0-9０-９]{1,2}[:】【：][0-9０-９]{2}|[0-9０-９]{1,2}時(?:[0-9０-９]{1,2}分)?))?)/);
    if (!labelled) return undefined;
    const dueText = labelled[1].replace(/\s+/g, " ").trim();
    const normal = dueText.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xFEE0));
    const match = normal.match(/(?:(\d{4}|\d{2})\s*[\/年.\-]\s*)?(\d{1,2})\s*[\/月.\-]\s*(\d{1,2})(?:\s*日)?(?:\s*(\d{1,2})[:：](\d{2})|\s*(\d{1,2})時(?:\s*(\d{1,2})分)?)?/);
    if (!match) return { dueText };
    const month = Number(match[2]);
    const day = Number(match[3]);
    // 「27/01/10」の2桁は西暦の下2桁。年が無い期限は今の年度から補う（12月に「1/10」を前年にしない）。
    const year = match[1] ? Number(match[1].length === 2 ? `20${match[1]}` : match[1]) : StudylogAutoSyncRules.currentAcademicYear() + (month < 4 ? 1 : 0);
    const hour = Number(match[4] || match[6] || 0);
    const minute = Number(match[5] || match[7] || 0);
    // 「2/30」を3/2に繰り越さない。24:00 は翌日0時として扱う。
    if (!StudylogDateRules.calendarDate(year, month, day) || hour > 24 || minute > 59 || (hour === 24 && minute)) return { dueText };
    const date = hour === 24 ? StudylogDateRules.addDays(StudylogDateRules.calendarDate(year, month, day), 1) : StudylogDateRules.calendarDate(year, month, day);
    const dueAt = StudylogDateRules.schoolInstant(date, `${pad(hour % 24)}:${pad(minute)}`);
    return dueAt ? { dueText, dueAt: dueAt.toISOString() } : { dueText };
  }

  function closestContentBlock(element, root) {
    let current = element;
    while (current && current !== root) {
      const value = text(current);
      if (/提出|締切|期限|回答期限|レポート|課題|クイズ|テスト|試験/.test(value) && value.length <= 1600) return current;
      current = current.parentElement;
    }
    return element;
  }

  // 開いている授業回ページの本文（教材一覧・お知らせ・授業内容）を、授業回ごとに保存する。保存リンクと拡張機能の表示は入れない。
  let lessonPageWrite = Promise.resolve();
  function saveLessonPageText(academicYear) {
    const Rules = globalThis.StudylogPageTextRules;
    const context = readClassContext();
    if (!Rules || !context.classId || !context.directoryId || isQuizScreen()) return Promise.resolve();
    const sections = Rules.readSections(document, { origin: location.origin });
    if (!sections.length) return Promise.resolve();
    const entry = { academicYear, classId: context.classId, directoryId: context.directoryId, url: `${location.pathname}${location.search}`, sections };
    lessonPageWrite = lessonPageWrite.then(async () => {
      const stored = (await chrome.storage.local.get(Rules.STORE_KEY))[Rules.STORE_KEY];
      const next = Rules.mergeLessonPage(stored, entry);
      if (next) await chrome.storage.local.set({ [Rules.STORE_KEY]: next });
    }).catch(() => {});
    return lessonPageWrite;
  }

  function readCurrentDirectoryItems(reports = []) {
    const root = document.querySelector("#div-class-contents");
    const context = readClassContext();
    if (!root || !context.classId || !context.directoryId) return [];
    const knownReports = reports.filter((report) => report.classId === context.classId && report.directoryId === context.directoryId);
    const genericLabels = new Set(["受講", "結果", "実行", "開始", "詳細", ".", ""]);
    const candidates = [...root.querySelectorAll('a[href*="/lms/content/"], a[href*="/lms/file/"], a[href*="/lms/plugin/"]')];
    const items = candidates.map((candidate) => {
      const block = closestContentBlock(candidate, root);
      const blockText = text(block);
      const resolved = new URL(candidate.getAttribute("href"), location.origin);
      if (resolved.origin !== location.origin) return null;
      const candidateTitle = text(candidate);
      const matchingReport = knownReports.find((report) => blockText.includes(report.title)) || knownReports[0];
      const title = genericLabels.has(candidateTitle) ? matchingReport?.title : candidateTitle;
      const deadline = readDeadline(blockText);
      const href = `${resolved.pathname}${resolved.search}`;
      const kind = classifyLearningItem(`${title || ""} ${matchingReport?.kind || ""}`, href);
      if (!title || (!deadline && kind === "other")) return null;
      return {
        classId: context.classId,
        directoryId: context.directoryId,
        title,
        kind,
        href,
        ...deadline,
        source: "classPageDomV2"
      };
    }).filter(Boolean);
    return uniqueBy(items, (item) => `${item.classId}:${item.directoryId}:${item.title}:${item.dueText || ""}:${item.href || ""}`);
  }

  function tableGrid(table) {
    const grid = [];
    [...table.rows].forEach((row, rowIndex) => {
      grid[rowIndex] ||= [];
      let columnIndex = 0;
      [...row.cells].forEach((cell) => {
        while (grid[rowIndex][columnIndex]) columnIndex += 1;
        const rowSpan = Number(cell.rowSpan || 1);
        const colSpan = Number(cell.colSpan || 1);
        for (let rowOffset = 0; rowOffset < rowSpan; rowOffset += 1) {
          grid[rowIndex + rowOffset] ||= [];
          for (let colOffset = 0; colOffset < colSpan; colOffset += 1) grid[rowIndex + rowOffset][columnIndex + colOffset] = cell;
        }
        columnIndex += colSpan;
      });
    });
    return grid;
  }

  // 年のない見出しは、表示週（分からなければ今日）に最も近い年として読む。
  function dateFromLabel(value, referenceDate) {
    return StudylogDateRules.fromText(value, { referenceDate: StudylogDateRules.validIsoDate(referenceDate) ? referenceDate : schoolClock().date });
  }

  // 曜日見出しにある予定追加リンク（/lms/schedule/form/0/2026-09-29）の日付。年まで書かれているので最優先にする。
  function scheduleFormDate(element) {
    const href = element?.querySelector?.('a[href*="/lms/schedule/form/"]')?.getAttribute("href") || "";
    const value = href.match(/\/lms\/schedule\/form\/\d+\/(20\d{2}-\d{2}-\d{2})(?:[/?#]|$)/)?.[1];
    return StudylogDateRules.validIsoDate(value) ? value : undefined;
  }

  // 時間割の週の開始日。この画面で切り替えた週を使い、前の訪問で保存した週は今日を含むときだけ使う。
  function timetableStartDate(snapshot, now = new Date()) {
    if (displayedTimetableStart) return displayedTimetableStart;
    const stored = snapshot?.timetableWeekStart?.startDate;
    const today = schoolClock(now).date;
    return StudylogDateRules.validIsoDate(stored) && stored <= today && today <= StudylogDateRules.addDays(stored, 6) ? stored : undefined;
  }

  function periodFromLabel(value) {
    const explicit = value.match(/([1-6])\s*(?:時限|限)/);
    if (explicit) return Number(explicit[1]);
    const leading = value.match(/^([1-6])(?:\s|$)/);
    if (leading) return Number(leading[1]);
    return /^[1-6]$/.test(value) ? Number(value) : undefined;
  }

  function timetableDateAttribute(element, referenceDate) {
    return ["data-date", "date", "data-day"].map((name) => element?.getAttribute(name))
      .map((value) => dateFromLabel(value, referenceDate)).find(Boolean);
  }

  function readTimetableDates(table, grid, fallbackStartDate) {
    const scope = table.closest("#div-top-timetable1, #div-top-timetable2, #div-top-timetable, #timetable") || table;
    const explicitStart = [scope, ...scope.querySelectorAll("[data-start-date], [startdate]")]
      .flatMap((element) => [element.getAttribute("data-start-date"), element.getAttribute("startdate")])
      .find((value) => StudylogDateRules.validIsoDate(value));
    let startDate = explicitStart || (StudylogDateRules.validIsoDate(fallbackStartDate) ? fallbackStartDate : undefined);
    const firstRow = grid.find((row) => row.some((cell) => cell?.matches(".top-timetable-table-td"))) || [];
    // 空の曜日列も数える。授業がある列だけを詰めると月曜などの日付がずれる。
    const firstDayColumn = firstRow.findIndex((cell) => cell && !/^(?:時限|[1-6]\s*(?:時限|限)?)$/.test(text(cell))
      && (cell.tagName !== "TH" || timetableDateAttribute(cell, startDate)));
    if (firstDayColumn < 0) return new Map();
    // 実ページでは曜日見出しが授業の表とは別の表にある。年度selectは曜日ではない。
    const dayHeaders = [...(scope.closest(".table-responsive") || scope.parentElement || scope).querySelectorAll(".week-data")];
    const buttons = [...document.querySelectorAll("a.a-load-timetable-select, button.a-load-timetable-select")];
    const columnCount = Math.max(0, firstRow.length - firstDayColumn);
    const columns = Array.from({ length: columnCount }, (_, dayIndex) => {
      const columnIndex = firstDayColumn + dayIndex;
      const header = grid.map((row) => row[columnIndex]).find((cell) => cell
        && !cell.matches(".top-timetable-table-td") && !cell.querySelector('a[href*="/lms/class/"]')
        && (cell.tagName === "TH" || cell.closest("thead"))
        && (timetableDateAttribute(cell, startDate) || scheduleFormDate(cell) || dateFromLabel(text(cell), startDate))) || dayHeaders[dayIndex];
      const button = buttons[dayIndex];
      const datedCell = grid.map((row) => row[columnIndex]).find((cell) => timetableDateAttribute(cell, startDate));
      const dateLabel = header ? text(header) : button ? text(button) : undefined;
      const date = timetableDateAttribute(datedCell, startDate) || scheduleFormDate(header) || timetableDateAttribute(header, startDate) || timetableDateAttribute(button, startDate)
        || dateFromLabel(dateLabel, startDate);
      return { columnIndex, header, datedCell, dateLabel, date };
    });
    // 明示された列の日付から週開始日を復元し、年のない見出しの年も揃える。
    const datedColumn = columns.findIndex((column) => column.date);
    if (datedColumn >= 0) startDate = StudylogDateRules.addDays(columns[datedColumn].date, -datedColumn);
    for (const [index, column] of columns.entries()) {
      column.date = timetableDateAttribute(column.datedCell, startDate) || scheduleFormDate(column.header) || timetableDateAttribute(column.header, startDate) || timetableDateAttribute(buttons[index], startDate)
        || dateFromLabel(column.dateLabel, startDate) || StudylogDateRules.addDays(startDate, index);
    }
    return new Map(columns.map((column) => [column.columnIndex, column]));
  }

  function timetableSignature() {
    const table = document.querySelector(".top-timetable-table-td")?.closest("table");
    if (!table) return "";
    const scope = table.closest("#div-top-timetable1, #div-top-timetable2, #div-top-timetable, #timetable") || table;
    const attributes = ["data-date", "date", "data-day", "data-start-date", "startdate", "colspan", "rowspan"];
    const metadata = (element) => attributes.map((name) => element.getAttribute(name));
    // 空白や拡張側の強調クラスの変更を、学校側の時間割更新と取り違えない。
    return JSON.stringify([metadata(scope), [...table.querySelectorAll(".top-timetable-table-td, th, thead td"), ...document.querySelectorAll(".a-load-timetable-select")]
      .map((element) => {
        const link = element.querySelector('a[href*="/lms/class/"]');
        const label = element.matches(".top-timetable-table-td") ? periodFromLabel(text(element)) : text(element);
        return [label, link?.getAttribute("href"), ...metadata(element)];
      })]);
  }

  function readTimetableTeacherName(cell) {
    return [...cell.querySelectorAll(".div-class-name .text-right small")]
      .map(text)
      .find((value) => value && !/^教室\s*[:：]?$/.test(value));
  }

  function readNormalizedTimetable(fallbackStartDate) {
    const firstCell = document.querySelector(".top-timetable-table-td");
    const table = firstCell?.closest("table");
    if (!table) return [];
    const grid = tableGrid(table);
    const cells = [...table.querySelectorAll(".top-timetable-table-td")];
    const timetableDates = readTimetableDates(table, grid, fallbackStartDate);
    const lastCourseByColumn = new Map();
    const slots = [];
    cells.forEach((cell) => {
      const rowIndex = grid.findIndex((row) => row.includes(cell));
      const columnIndex = rowIndex >= 0 ? grid[rowIndex].indexOf(cell) : -1;
      if (rowIndex < 0 || columnIndex < 0) return;
      const rowLabels = grid[rowIndex].slice(0, columnIndex).map(text).filter(Boolean);
      const link = cell.querySelector('a[href*="/lms/class/"]');
      const route = parseClassLink(link?.getAttribute("href"));
      const rawText = text(cell);
      const parsedRoom = rawText.match(/教室\s*[:：]\s*([0-9]{2,4}[A-Za-z]?)/)?.[1];
      const parsedTeacherName = readTimetableTeacherName(cell);
      // 連続時限は「2 〃」のように時限番号の後へ省略記号が付く。
      const continuation = !route.classId && /^(?:[1-6]\s*)?〃(?:\s|$)/.test(rawText);
      const inherited = continuation ? lastCourseByColumn.get(columnIndex) : undefined;
      const course = route.classId ? { classId: route.classId, directoryId: route.directoryId, courseName: text(link), teacherName: parsedTeacherName, room: parsedRoom } : inherited;
      if (!course?.classId) return;
      if (route.classId) lastCourseByColumn.set(columnIndex, course);
      const dateLabel = timetableDates.get(columnIndex)?.dateLabel;
      const date = timetableDateAttribute(cell, fallbackStartDate) || timetableDates.get(columnIndex)?.date;
      const period = rowLabels.map(periodFromLabel).find(Boolean) || periodFromLabel(rawText);
      const room = parsedRoom || inherited?.room;
      slots.push({
        date,
        dateLabel,
        period,
        rowIndex,
        columnIndex,
        ...course,
        room,
        continuation,
        rawText,
        source: "topTimetableDom"
      });
    });
    return uniqueBy(slots, (slot) => `${slot.rowIndex}:${slot.columnIndex}`);
  }

  function readVisibleTimetable() {
    const cells = [...document.querySelectorAll(".top-timetable-table-td")];
    return cells.map((cell, index) => {
      const link = cell.querySelector('a[href*="/lms/class/"]');
      const route = parseClassLink(link?.getAttribute("href"));
      return {
        cellIndex: index,
        classId: route.classId,
        directoryId: route.directoryId,
        courseName: text(link),
        teacherName: readTimetableTeacherName(cell),
        text: text(cell),
        href: link ? new URL(link.getAttribute("href"), location.origin).pathname : undefined
      };
    }).filter((item) => item.classId || item.text);
  }

  function parseSubjectStatus(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const rows = [...doc.querySelectorAll("tr")];
    const courses = rows.map((row) => {
      const cells = [...row.querySelectorAll("td")].map(text);
      const link = row.querySelector('a[href*="/lms/class/"]');
      const { classId } = parseClassLink(link?.getAttribute("href"));
      if (!classId || cells.length < 7) return null;
      return {
        classId,
        name: text(link),
        term: cells[0] || undefined,
        period: cells[2] || undefined,
        totalLessons: numberOrUndefined(cells[3]),
        attended: numberOrUndefined(cells[4]),
        absent: numberOrUndefined(cells[5]),
        publicAbsent: numberOrUndefined(cells[6]),
        source: "mySubjectStatus"
      };
    }).filter(Boolean);
    return uniqueBy(courses, (course) => course.classId);
  }

  function parseReportStatus(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    const rows = [...doc.querySelectorAll("tr")];
    const items = rows.map((row) => {
      const cells = [...row.querySelectorAll("td")].map(text);
      const link = row.querySelector('a[href*="/lms/class/"]');
      const route = parseClassLink(link?.getAttribute("href"));
      if (!route.classId || cells.length < 3) return null;
      return {
        classId: route.classId,
        directoryId: route.directoryId,
        kind: cells[0],
        title: text(link) || cells[1],
        scheduledAt: cells.length >= 4 ? cells[cells.length - 2] : undefined,
        status: cells[cells.length - 1],
        href: new URL(link.getAttribute("href"), location.origin).pathname,
        source: "myReportStatus"
      };
    }).filter(Boolean);
    return uniqueBy(items, (item) => `${item.classId}:${item.directoryId || ""}:${item.kind}:${item.title}:${item.status}`);
  }

  async function fetchText(path, signal) {
    const response = await fetch(path, { credentials: "include", signal });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.text();
  }

  function readPastCourses(currentYear) {
    const courses = [];
    for (const group of document.querySelectorAll(".list-group.classes.classes-student-view")) {
      const heading = [...group.children].find((child) => !child.classList.contains("list-group-item") && /20\d{2}\s*年度/.test(text(child)));
      const academicYear = Number(text(heading).match(/(20\d{2})\s*年度/)?.[1]);
      if (!academicYear || academicYear >= currentYear) continue;
      for (const item of group.querySelectorAll(".list-group-item")) {
        const nameLink = item.querySelector(".a-mypage-class");
        const classLink = item.querySelector('a[href*="/lms/class/"]');
        const { classId } = parseClassLink(classLink?.getAttribute("href"));
        if (classId && text(nameLink)) courses.push({ classId, name: text(nameLink), academicYear, source: "myPageCourseList" });
      }
    }
    return uniqueBy(courses, (course) => `${course.academicYear}:${course.classId}`);
  }

  async function collectPastCourses(onProgress) {
    const courses = readPastCourses(readAcademicYear());
    if (!courses.length) throw new Error("マイページに取得できる過年度の科目がありません");
    const lease = await acquireAutomaticCollectionLease(10 * 60 * 1000);
    if (!lease.granted) throw new Error("別の画面で取得中です。少し待ってからもう一度押してください");
    let failed = 0;
    try {
      const collectedAt = new Date().toISOString();
      const snapshot = prepareSnapshotForCurrentYear(await readSnapshot());
      // 一覧に出ない保存済み科目や、既に取得している出席情報も残す。
      snapshot.courses = mergeBy(snapshot.courses, courses, (item) => `${item.academicYear}:${item.classId}`);
      snapshot.collectedAt ||= collectedAt;
      snapshot.pastCoursesCollectedAt = collectedAt;
      snapshot.sourceOrigin = location.origin;
      await saveSnapshot(snapshot);
      for (const [index, course] of courses.entries()) {
        onProgress(`${index + 1}/${courses.length}科目を取得中… ${course.name}`);
        try {
          const pair = await fetchCourseLessonsPair(course.classId, course.academicYear);
          if (pair.scheduleError) failed += 1;
          const incoming = pair.directories.map((item) => ({ ...item, academicYear: course.academicYear }));
          const latest = await readSnapshot();
          latest.directories = mergeBy(latest.directories, incoming, (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
          if (pair.schedule) storeLessonSchedule(latest, course.academicYear, course.classId, pair.schedule);
          await saveSnapshot(latest);
        } catch { failed += 1; }
      }
      return { count: courses.length, failed };
    } finally { releaseAutomaticCollectionLease(lease.leaseId); }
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

  async function fetchAjaxHtml(action, params, signal) {
    const body = new URLSearchParams({ action, ...params });
    const response = await fetch("/lms/", {
      method: "POST",
      credentials: "include",
      signal,
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body
    });
    if (!response.ok) throw new Error(`${action}: HTTP ${response.status}`);
    return unwrapAjaxHtml(await response.text());
  }

  async function fetchLessonSchedule(classId, academicYear, signal) {
    const html = await fetchText(`/portal/lmsinc/getLessonList.php?classId=${encodeURIComponent(classId)}`, signal);
    return {
      ...StudylogDateRules.parseLessonSchedule(unwrapAjaxHtml(html), classId, academicYear),
      updatedAt: new Date().toISOString()
    };
  }

  async function fetchLessonDates(classId, academicYear, signal, directories) {
    const schedule = await fetchLessonSchedule(classId, academicYear, signal);
    return StudylogDateRules.explicitLessonListDates(schedule, classId, directories);
  }

  async function fetchCourseDirectories(classId, academicYear, signal) {
    // 通常画面が使う回一覧 API を読むだけで、別タブ・ページ内 JavaScript・受講操作は実行しない。
    const ajaxHtml = await fetchAjaxHtml("glexa_ajax_class_directory_list", { class_id: classId }, signal);
    const ajaxDirectories = parseDirectoriesFromDocument(new DOMParser().parseFromString(ajaxHtml, "text/html"), classId, academicYear, "classDirectoryAjax");
    if (ajaxDirectories.length) return ajaxDirectories;

    // 実装差異がある場合の読み取り専用フォールバック。
    const html = await fetchText(`/lms/class/${encodeURIComponent(classId)}/`, signal);
    const doc = new DOMParser().parseFromString(html, "text/html");
    return parseDirectoriesFromDocument(doc, classId, academicYear, "courseTopHtml");
  }

  // 1科目分のフォルダ一覧と授業回一覧を並行して読む。
  async function fetchCourseLessonsPair(classId, academicYear, signal) {
    const [dirOutcome, scheduleOutcome] = await Promise.allSettled([
      fetchCourseDirectories(classId, academicYear, signal),
      fetchLessonSchedule(classId, academicYear, signal)
    ]);
    if (dirOutcome.status === "rejected") throw dirOutcome.reason;
    const directories = dirOutcome.value;
    const schedule = scheduleOutcome.status === "fulfilled" ? scheduleOutcome.value : null;
    const lessonDates = schedule ? StudylogDateRules.explicitLessonListDates(schedule, classId, directories) : [];
    return {
      directories: mergeBy(directories, lessonDates, (entry) => `${entry.classId}:${entry.directoryId}`),
      schedule,
      scheduleError: scheduleOutcome.status === "rejected" ? scheduleOutcome.reason : null
    };
  }

  async function fetchAllCourseDirectories(classIds, academicYear) {
    const entries = [];
    const schedules = [];
    const succeededClassIds = [];
    const failedClassIds = [];
    const lessonDateFailedClassIds = [];
    // 科目ごとに順番に読み取る。複数科目への一斉アクセスはしない。
    for (const classId of classIds) {
      try {
        const pair = await fetchCourseLessonsPair(classId, academicYear);
        if (pair.scheduleError) lessonDateFailedClassIds.push(classId);
        if (pair.schedule) schedules.push({ classId, schedule: pair.schedule });
        entries.push(...pair.directories);
        succeededClassIds.push(classId);
      } catch {
        // 個別科目の失敗では、他科目の収集を止めない。保存済みの授業回はそのまま残る。
        failedClassIds.push(classId);
      }
    }
    return {
      entries: uniqueBy(entries, (entry) => `${entry.classId}:${entry.directoryId}`),
      schedules,
      succeededClassIds,
      failedClassIds,
      lessonDateFailedClassIds
    };
  }

  // 表示中の週の日付だけ最新の時間割で置き換え、それ以外の日付の保存済み時間割は残す。
  // 表示中の日付は置き換える。前年度以前の日付は、年を取り違えて保存した旧版の分も含めて消す。
  function mergeTimetableSlots(existing, incoming, now = new Date()) {
    const visibleDates = new Set(array(incoming).map((slot) => slot.date).filter(Boolean));
    const yearStart = `${StudylogAutoSyncRules.currentAcademicYear(now.getTime())}-04-01`;
    const kept = array(existing).filter((slot) => slot?.date && slot.date >= yearStart && !visibleDates.has(slot.date));
    return [...kept, ...array(incoming)];
  }

  async function readSnapshot() {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const snapshot = result[STORAGE_KEY] || {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      courses: [],
      reports: [],
      directories: [],
      directoryItems: [],
      visibleTimetable: [],
      timetableSlots: [],
      timetableWeekStart: undefined
    };
    // 旧版の説明本文つきエントリは、読み出し時点で端末内保存からも除去する。
    const oldItems = snapshot.directoryItems || [];
    const safeItems = oldItems.filter((item) => item.source !== "classPageDom");
    const datesChanged = StudylogDateRules.reconcileSnapshot(snapshot);
    if (safeItems.length !== oldItems.length || datesChanged) {
      snapshot.directoryItems = safeItems;
      await chrome.storage.local.set({ [STORAGE_KEY]: snapshot });
    }
    return snapshot;
  }

  async function saveSnapshot(snapshot) {
    StudylogDateRules.reconcileSnapshot(snapshot);
    await chrome.storage.local.set({ [STORAGE_KEY]: snapshot });
    startAttendanceWatchFromTop();
  }

  let attendanceTopAnnounced = false;
  function startAttendanceWatchFromTop() {
    if (attendanceTopAnnounced || pageKind() !== "top" || isQuizScreen()
      || !document.querySelector(".top-timetable-table-td") || document.querySelector('input[type="password"]')) return;
    attendanceTopAnnounced = true;
    chrome.runtime.sendMessage({ type: "studylog-bridge:attendance-start" }).then((reply) => {
      if (!reply?.ok) attendanceTopAnnounced = false;
    }).catch(() => { attendanceTopAnnounced = false; });
  }

  async function readAutoCollectState() {
    const result = await chrome.storage.local.get(AUTO_COLLECT_STATE_KEY);
    const state = result[AUTO_COLLECT_STATE_KEY] || {};
    return { ...state, years: state.years || {} };
  }

  function yearOf(item, fallbackYear) {
    return Number(item?.academicYear || fallbackYear || 0);
  }

  function itemsForYear(items, academicYear, fallbackYear) {
    return array(items).filter((item) => yearOf(item, fallbackYear) === Number(academicYear));
  }

  // 年度の切り替え直後は、同じ課題が前年度の分として残っている。新しく読んだ年度の分を正とし、重ねて数えない。
  function replaceYearItems(existing, incoming, academicYear, fallbackYear, key, sameItem = null) {
    const incomingItems = new Set(sameItem ? array(incoming).map(sameItem) : []);
    const kept = array(existing).filter((item) => yearOf(item, fallbackYear) !== Number(academicYear) && !incomingItems.has(sameItem?.(item)));
    const scoped = array(incoming).map((item) => ({ ...item, academicYear: Number(academicYear) }));
    return uniqueBy([...kept, ...scoped], key);
  }

  function stampLegacyAcademicYear(snapshot, academicYear) {
    for (const field of ["courses", "reports", "directories", "directoryItems"]) {
      snapshot[field] = array(snapshot[field]).map((item) => item?.academicYear ? item : { ...item, academicYear: Number(academicYear) });
    }
  }

  function prepareSnapshotForCurrentYear(snapshot) {
    const previousYear = Number(snapshot.academicYear || currentPageAcademicYear());
    stampLegacyAcademicYear(snapshot, previousYear);
    snapshot.academicYear = currentPageAcademicYear();
    return snapshot;
  }

  function markSnapshotFreshness(snapshot, academicYear, changes) {
    snapshot.freshnessByYear ||= {};
    snapshot.freshnessByYear[academicYear] = { ...(snapshot.freshnessByYear[academicYear] || {}), ...changes };
  }

  function mergeCurrentPage(snapshot) {
    snapshot.directories ||= [];
    snapshot.directoryItems ||= [];
    snapshot.visibleTimetable ||= [];
    snapshot.timetableSlots ||= [];
    let academicYear = currentPageAcademicYear();
    const kind = pageKind();
    if (kind === "class") {
      const course = array(snapshot.courses).find((item) => String(item.classId) === String(readClassContext().classId));
      academicYear = yearOf(course, academicYear);
      snapshot.directories = mergeBy(snapshot.directories, readDirectories(academicYear).map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
      snapshot.directoryItems = uniqueBy([...snapshot.directoryItems, ...readCurrentDirectoryItems(snapshot.reports).map((item) => ({ ...item, academicYear }))], (item) => `${item.academicYear}:${item.classId}:${item.directoryId}:${item.title}:${item.dueText || ""}:${item.href || ""}`);
      saveLessonPageText(academicYear).catch(() => {});
    }
    if (kind === "top") {
      // 読み込み途中で表が消えた場合は、保存済みの時間割を空で上書きしない。
      if (!document.querySelector(".top-timetable-table-td")) return;
      if (pendingTimetableRequest) {
        if (!pendingTimetableRequest.completed || (!pendingTimetableRequest.rendered && timetableSignature() === pendingTimetableRequest.before)) return;
        snapshot.timetableWeekStart = { startDate: pendingTimetableRequest.startDate, observedAt: new Date().toISOString() };
        displayedTimetableStart = pendingTimetableRequest.startDate;
        pendingTimetableRequest = null;
      }
      snapshot.visibleTimetable = readVisibleTimetable();
      snapshot.timetableSlots = mergeTimetableSlots(snapshot.timetableSlots, readNormalizedTimetable(timetableStartDate(snapshot)));
    }
  }

  async function collect() {
    const [subjectHtml, reportHtml, snapshot, state] = await Promise.all([
      fetchText("/portal/lmsinc/mySubjectStatus.php"),
      fetchText("/portal/lmsinc/myReportStatus.php"),
      readSnapshot(),
      readAutoCollectState()
    ]);
    const previousYear = Number(snapshot.academicYear || currentPageAcademicYear());
    const academicYear = currentPageAcademicYear();
    const collectedAt = new Date().toISOString();
    const subjects = parseSubjectStatus(subjectHtml);
    const reports = parseReportStatus(reportHtml);
    // ログイン切れなどで一覧が読めなかった場合は、保存済みデータを空で上書きしない。
    if (!subjects.length && !reports.length) throw new Error("科目・課題の一覧を読み取れませんでした。ログイン状態を確認してください");
    stampLegacyAcademicYear(snapshot, previousYear);
    snapshot.schemaVersion = 1;
    snapshot.collectedAt = collectedAt;
    snapshot.sourceOrigin = location.origin;
    // 科目は一覧から消えても過去の出席情報を残し、一覧にある科目だけ最新値で更新する。
    snapshot.courses = mergeBy(snapshot.courses || [], subjects.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}`);
    // 課題は状態が変わるため年度単位で最新一覧に置き換える。ただし空の応答では保存済みを残す。
    if (reports.length || !itemsForYear(snapshot.reports, academicYear, previousYear).length) {
      snapshot.reports = replaceYearItems(snapshot.reports, reports, academicYear, previousYear, (item) => `${item.academicYear}:${reportKey(item)}`, reportKey);
    }
    // 旧版は教材の説明本文まで保存していたため、安全な V2 形式へ置換する。
    snapshot.directoryItems = (snapshot.directoryItems || []).filter((item) => item.source !== "classPageDom");
    snapshot.academicYear = academicYear;
    mergeCurrentPage(snapshot);
    // 科目一覧に出ない時間割上の授業も、別年度の科目と分かっているもの以外は授業回を読む。
    const courseYears = new Map(array(snapshot.courses).map((course) => [String(course.classId), yearOf(course, previousYear)]));
    const timetableClassIds = [...array(snapshot.timetableSlots), ...array(snapshot.visibleTimetable)]
      .map((slot) => slot?.classId).filter(Boolean)
      .filter((classId) => !courseYears.has(String(classId)) || courseYears.get(String(classId)) === Number(academicYear));
    const classIds = [...new Set([
      ...itemsForYear(snapshot.courses, academicYear, previousYear).map((course) => course.classId),
      ...itemsForYear(snapshot.reports, academicYear, previousYear).map((report) => report.classId),
      ...timetableClassIds
    ].filter(Boolean).map(String))];
    const directoryResult = await fetchAllCourseDirectories(classIds, academicYear);
    // 授業回は追加・更新のみ。取得に失敗した科目や、今回日付が取れなかった回の保存済み日付は残す。
    snapshot.directories = mergeBy(array(snapshot.directories), directoryResult.entries.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
    for (const { classId, schedule } of directoryResult.schedules) storeLessonSchedule(snapshot, academicYear, classId, schedule);
    StudylogDateRules.reconcileSnapshot(snapshot);
    snapshot.lessonListCollectedAt = collectedAt;
    snapshot.collectedClassCount = classIds.length;
    snapshot.lastCollectReport = {
      collectedAt,
      classCount: classIds.length,
      failedClassIds: directoryResult.failedClassIds,
      lessonDateFailedClassIds: directoryResult.lessonDateFailedClassIds
    };
    markSnapshotFreshness(snapshot, academicYear, { reportStatusCollectedAt: collectedAt, subjectStatusCollectedAt: collectedAt, directoriesCollectedAt: collectedAt });
    const yearState = state.years[academicYear] || {};
    state.years[academicYear] = {
      ...yearState,
      reportStatusCollectedAt: collectedAt,
      subjectStatusCollectedAt: collectedAt,
      // 失敗した科目は取得済み扱いにせず、自動取得で再試行させる。
      directoriesByClass: {
        ...Object.fromEntries(Object.entries(yearState.directoriesByClass || {}).filter(([classId]) => !directoryResult.failedClassIds.includes(classId))),
        ...Object.fromEntries(directoryResult.succeededClassIds.map((classId) => [classId, collectedAt]))
      }
    };
    state.completedAt = collectedAt;
    delete state.lastError;
    await chrome.storage.local.set({ [STORAGE_KEY]: snapshot, [AUTO_COLLECT_STATE_KEY]: state });
    startAttendanceWatchFromTop();
    return snapshot;
  }

  async function readPreferences() {
    const result = await chrome.storage.local.get(PREFS_KEY);
    const stored = result[PREFS_KEY] || {};
    return { ...stored, manualCompleted: array(stored.manualCompleted), notRequired: array(stored.notRequired), completionIncludedCourseIds: Array.isArray(stored.completionIncludedCourseIds) ? stored.completionIncludedCourseIds.map(String) : null };
  }

  async function savePreferences(preferences) {
    await chrome.storage.local.set({ [PREFS_KEY]: preferences });
  }

  function reportKey(report) {
    return StudylogTaskRules.reportKey(report);
  }

  function isPortalPending(report) {
    return /未完了|未提出|未回答|未受験|未実施/.test(report?.status || "");
  }

  function isPortalDone(report) {
    return !isPortalPending(report) && /完了|提出済|回答済|受験済/.test(report?.status || "");
  }

  function isManualComplete(report, preferences) {
    return new Set(preferences.manualCompleted).has(reportKey(report));
  }

  function isNotRequired(report, preferences) {
    return isPortalPending(report) && StudylogTaskRules.isNotRequired(report, preferences);
  }

  function notRequiredMatch(report, snapshot, preferences) {
    return StudylogTaskRules.notRequiredMatch(report, array(snapshot.reports), preferences);
  }

  function digestResolution(report, snapshot) {
    return StudylogDigestRules.resolution(report, array(snapshot.reports));
  }

  function isDigestAutoComplete(report, snapshot) {
    return digestResolution(report, snapshot).state === "auto-complete";
  }

  function isDigestDeferred(report, snapshot) {
    return digestResolution(report, snapshot).state === "deferred";
  }

  function isCompletionCourseIncluded(report, preferences) {
    const selected = preferences.completionIncludedCourseIds;
    return !Array.isArray(selected) || selected.includes(String(report?.classId));
  }

  function isEffectivelyPending(report, snapshot, preferences) {
    return isPortalPending(report)
      && !isManualComplete(report, preferences)
      && !isNotRequired(report, preferences)
      && !isDigestAutoComplete(report, snapshot)
      && !isDigestDeferred(report, snapshot);
  }

  function attendanceRate(course) {
    const attended = Number(course?.attended || 0);
    const absent = Number(course?.absent || 0);
    const publicAbsent = Number(course?.publicAbsent || 0);
    const observed = attended + absent + publicAbsent;
    return observed ? (attended + publicAbsent) / observed : 0;
  }

  function absenceMargin(course) {
    return StudylogAttendanceRules.absenceMargin(course);
  }

  function courseEndDate(course, snapshot) {
    const matches = [...String(course?.period || "").normalize("NFKC").matchAll(/(?:(20\d{2})\s*[\/年.\-]\s*)?(\d{1,2})\s*[\/月.\-]\s*(\d{1,2})/g)];
    const last = matches.at(-1);
    if (last) {
      const month = Number(last[2]);
      const day = Number(last[3]);
      const academicYear = Number(course?.academicYear || snapshot.academicYear || StudylogAutoSyncRules.currentAcademicYear());
      const year = Number(last[1] || academicYear + (month <= 3 ? 1 : 0));
      const date = new Date(year, month - 1, day);
      if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return date;
    }
    return array(snapshot.directories)
      .filter((item) => String(item.classId) === String(course?.classId))
      .map((item) => item.lessonDate ? new Date(`${item.lessonDate}T00:00:00`) : null)
      .filter((date) => date && !Number.isNaN(date.valueOf()))
      .sort((a, b) => a - b)
      .at(-1) || null;
  }

  // ダッシュボードと同じく、前年度以前の科目は終了扱いにする。
  function isArchived(course, snapshot) {
    if (Number(course?.academicYear || snapshot.academicYear || 0) && Number(course?.academicYear || snapshot.academicYear) < StudylogAutoSyncRules.currentAcademicYear()) return true;
    const end = courseEndDate(course, snapshot);
    // 終了日の翌日（日本時間）から終了扱いにする。
    return Boolean(end) && isoDay(end) < schoolClock().date;
  }

  function clockMinutes(value) {
    const [hour, minute] = String(value || "").split(":").map(Number);
    return hour * 60 + minute;
  }

  function orderedSlots(snapshot) {
    return array(snapshot.timetableSlots)
      .filter((slot) => StudylogDateRules.validIsoDate(slot.date) && PERIOD_TIMES[Number(slot.period)])
      .sort((a, b) => String(a.date).localeCompare(String(b.date)) || Number(a.period) - Number(b.period));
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

  function nextDifferentCourse(snapshot, now = new Date(), { todayOnly = false } = {}) {
    const slots = orderedSlots(snapshot);
    const { date: today, minutes } = schoolClock(now);
    const todaysSlots = slots.filter((slot) => slot.date === today);
    const nextDate = todayOnly ? null : slots.find((slot) => slot.date > today);
    const activeIndex = todaysSlots.findIndex((slot) => {
      const period = PERIOD_TIMES[Number(slot.period)];
      return clockMinutes(period.start) <= minutes && minutes < clockMinutes(period.end);
    });
    if (activeIndex >= 0) {
      return slotAfterBlock(todaysSlots, activeIndex) || nextDate || null;
    }
    const futureIndex = todaysSlots.findIndex((slot) => clockMinutes(PERIOD_TIMES[Number(slot.period)].start) > minutes);
    if (futureIndex >= 0) {
      const future = todaysSlots[futureIndex];
      const previous = todaysSlots[futureIndex - 1];
      if (previous && Number(future.period) === Number(previous.period) + 1 && String(future.classId) === String(previous.classId)) {
        return slotAfterBlock(todaysSlots, futureIndex) || nextDate || null;
      }
      return future;
    }
    return nextDate || null;
  }

  function todayCourseBlocks(snapshot) {
    const slots = orderedSlots(snapshot).filter((slot) => slot.date === schoolClock().date);
    return slots.filter((slot, index) => index === 0 || String(slot.classId) !== String(slots[index - 1].classId) || Number(slot.period) !== Number(slots[index - 1].period) + 1);
  }

  // 指定日の授業回フォルダ。保存済みの授業日・授業回一覧・時間割リンクから決める。
  function lessonDirectoryForDate(snapshot, classId, date, period, options) {
    return StudylogDateRules.resolveLessonDirectory(snapshot, classId, date, period, options)?.directoryId || null;
  }

  function lessonHref(classId, directoryId, date) {
    return `/lms/class/${classId}/${directoryId ? `${directoryId}/` : ""}?studylogDate=${encodeURIComponent(date)}`;
  }

  // 押したときに、その日の授業回フォルダへ移動先を差し替えるリンクの印。
  function lessonLinkAttributes(date, period) {
    return StudylogDateRules.validIsoDate(date)
      ? ` data-studylog-lesson-date="${escapeHtml(date)}" data-studylog-lesson-period="${escapeHtml(period || "")}"` : "";
  }

  // 保存済みで確定している授業回は通信せずに即移動する。
  // 未取得・推定のみの回は授業回一覧とフォルダ一覧（必要なら前週の時間割）を並行取得し、結果を保存して次回以降も使い回す。
  async function resolveLessonHref(classId, date, period) {
    if (!/^\d+$/.test(String(classId || "")) || !StudylogDateRules.validIsoDate(date)) return null;
    const snapshot = await readSnapshot().catch(() => ({}));
    const course = array(snapshot.courses).find((item) => String(item.classId) === String(classId));
    const academicYear = yearOf(course, Number(snapshot.academicYear || readAcademicYear()));
    const slotPeriod = Number(period) || undefined;
    const hasDirectories = array(snapshot.directories).some((item) => String(item.classId) === String(classId));
    const confirmed = StudylogDateRules.resolveLessonDirectory(snapshot, classId, date, slotPeriod, { confirmedOnly: true, academicYear });
    if (confirmed && (confirmed.method === "anchor" || hasDirectories)) {
      return lessonHref(classId, confirmed.directoryId, date);
    }

    const startDate = StudylogDateRules.addDays(date, -7);
    const weekChecked = Boolean(startDate && array(snapshot.scheduleAnchorWeeks).includes(startDate));
    let local = StudylogDateRules.resolveLessonDirectory(snapshot, classId, date, slotPeriod, { academicYear });
    const scheduleFresh = hasDirectories && StudylogDateRules.isFreshLessonSchedule(snapshot, academicYear, classId);

    if (!scheduleFresh || ((!local || !local.confirmed) && !weekChecked)) {
      try {
        const signal = AbortSignal.timeout(8000);
        let changed = false;
        if (!scheduleFresh) {
          const [dirOutcome, scheduleOutcome] = await Promise.allSettled([
            fetchCourseDirectories(classId, academicYear, signal),
            fetchLessonSchedule(classId, academicYear, signal)
          ]);
          if (dirOutcome.status === "fulfilled" && dirOutcome.value.length) {
            snapshot.directories = mergeBy(array(snapshot.directories), dirOutcome.value.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
            changed = true;
          }
          if (scheduleOutcome.status === "fulfilled") {
            storeLessonSchedule(snapshot, academicYear, classId, scheduleOutcome.value);
            changed = true;
          }
          if (changed) StudylogDateRules.reconcileSnapshot(snapshot);
        }
        local = StudylogDateRules.resolveLessonDirectory(snapshot, classId, date, slotPeriod, { academicYear });
        if ((!local || !local.confirmed) && startDate && !weekChecked) {
          const scheduleHtml = await fetchText(`/portal/lmsinc/getScheduleCalendar.php?startDate=${encodeURIComponent(startDate)}`, signal).catch(() => null);
          if (scheduleHtml !== null) {
            const anchors = StudylogDateRules.parseScheduleAnchors(scheduleHtml, startDate);
            snapshot.scheduleAnchors = mergeScheduleAnchors(snapshot.scheduleAnchors, anchors);
            snapshot.scheduleAnchorWeeks = [...new Set([...array(snapshot.scheduleAnchorWeeks), startDate])].slice(-24);
            StudylogDateRules.reconcileSnapshot(snapshot);
            changed = true;
            local = StudylogDateRules.resolveLessonDirectory(snapshot, classId, date, slotPeriod, { academicYear });
          }
        }
        if (changed) await saveSnapshot(snapshot).catch(() => {});
      } catch {
        // 通信できない場合は保存済みの情報で判定する。
      }
    }
    const directoryId = local?.directoryId || lessonDirectoryForDate(snapshot, classId, date, slotPeriod);
    return directoryId ? lessonHref(classId, directoryId, date) : null;
  }

  // カレンダーの科目リンクを、そのコマの日付の授業回フォルダへの移動先に変える。
  async function timetableLessonTarget(link) {
    const route = parseClassLink(link.getAttribute("href"));
    if (!route.classId || route.directoryId) return null;
    const cell = link.closest(".top-timetable-table-td");
    const table = cell?.closest("table");
    if (!table) return null;
    const snapshot = await readSnapshot();
    const grid = tableGrid(table);
    const slot = readNormalizedTimetable(timetableStartDate(snapshot))
      .find((item) => grid[item.rowIndex]?.[item.columnIndex] === cell);
    return slot?.date ? resolveLessonHref(route.classId, slot.date, slot.period) : null;
  }

  function renderCalendarCourseShortcut(root, snapshot, now = new Date()) {
    const link = root?.querySelector("#studylog-calendar-course");
    if (!link) return;
    link.hidden = !["top", "schedule"].includes(pageScene());
    if (link.hidden) { link.removeAttribute("href"); return; }
    const { date: today, minutes } = schoolClock(now);
    const slots = orderedSlots(snapshot).filter((slot) => /^\d+$/.test(String(slot.classId || "")));
    const target = slots.find((slot) => slot.date > today || (slot.date === today
      && clockMinutes(PERIOD_TIMES[Number(slot.period)].end) > minutes));
    const active = target?.date === today && clockMinutes(PERIOD_TIMES[Number(target.period)].start) <= minutes;
    if (!target) { link.hidden = true; link.removeAttribute("href"); link.replaceChildren(); return; }
    const label = active ? "現在の授業へ" : "次の授業へ";
    const name = target.courseName || courseName(snapshot, target.classId);
    const markup = `<span>${label}</span><strong>${escapeHtml(name)}</strong>`;
    if (link.innerHTML !== markup) link.innerHTML = markup;
    link.setAttribute("aria-disabled", String(!target));
    if (target) {
      const directoryId = /^\d+$/.test(String(target.directoryId || "")) ? target.directoryId
        : lessonDirectoryForDate(snapshot, target.classId, target.date, target.period, { confirmedOnly: true });
      link.setAttribute("href", lessonHref(target.classId, directoryId, target.date));
      link.dataset.period = String(target.period || "");
      link.title = [`${label} · ${formatContextDate(target.date)} ${target.period}限 ${name}`, lessonRoomLabel([target])].filter(Boolean).join(" · ");
    } else {
      link.removeAttribute("href");
      link.title = name;
    }
  }

  function courseNavigationContext(snapshot) {
    if (!["class", "directory"].includes(pageScene())) return null;
    const { classId, directoryId } = readClassContext();
    const slots = orderedSlots(snapshot);
    const directories = mergeBy(array(snapshot.directories), readDirectories(snapshot.academicYear), (item) => `${item.classId}:${item.directoryId}`);
    const lineage = [];
    const directoryIds = new Set();
    for (let id = directoryId; id && !directoryIds.has(String(id));) {
      directoryIds.add(String(id));
      const directory = directories.find((item) => String(item.classId) === String(classId) && String(item.directoryId) === String(id));
      lineage.push(directory || { directoryId: id });
      id = directory?.parentDirectoryId;
    }
    const matchesDirectory = (item) => String(item.classId) === String(classId)
      && directoryIds.has(String(item.directoryId));
    // 字下げされた教材は、自身の日付がなければ近い親フォルダの授業日を使う。
    const dates = lineage.map((directory) => {
      const exactDates = [...new Set(slots.filter((slot) => String(slot.classId) === String(classId)
        && String(slot.directoryId) === String(directory.directoryId)).map((slot) => slot.date))];
      const lessonDate = StudylogDateRules.validIsoDate(directory.lessonDate) ? directory.lessonDate
        : dateFromLessonText(directory.title, Number(directory.academicYear || snapshot.academicYear));
      return exactDates.length ? exactDates : lessonDate ? [lessonDate] : [];
    }).find((dates) => dates.length)
      || [...new Set(slots.filter((slot) => String(slot.classId) === String(classId)).map((slot) => slot.date))];
    const contextKey = `${classId}:${directoryId || ""}`;
    const selector = document.querySelector("#studylog-course-navigation-date");
    const selectedDate = selector?.dataset.context === contextKey ? selector.value : "";
    const linkedDate = String(parseClassLink(location.pathname).classId) === String(classId)
      ? new URLSearchParams(location.search).get("studylogDate") : "";
    const date = dates.length === 1 ? dates[0]
      : dates.includes(selectedDate) ? selectedDate : dates.includes(linkedDate) ? linkedDate : null;
    const blocks = [...new Set(slots.map((slot) => slot.date))]
      .flatMap((day) => StudylogAttendanceWatchRules.blocks(slots, PERIOD_TIMES, day));
    const slotsFor = (block) => slots.filter((slot) => slot.date === block.date
      && String(slot.classId) === block.classId && block.periods.includes(Number(slot.period)));
    let candidates = blocks.filter((block) => block.date === date && block.classId === String(classId));
    if (directoryId) {
      const exact = candidates.filter((block) => slotsFor(block).some(matchesDirectory));
      candidates = exact.length ? exact : candidates.filter((block) => slotsFor(block).every((slot) => !slot.directoryId));
    }
    // 同じ日に複数のまとまりがあり、表示中の回を特定できない場合はリンクを推測しない。
    const current = candidates.length === 1 ? candidates[0] : null;
    return { classId, directoryId, slots, dates, date, contextKey, blocks, current, currentSlots: current ? slotsFor(current) : [] };
  }

  function updateCourseNavigationMarkup(element, markup) {
    // ブラウザが属性の表記を変えても、同じ内容なら選択中のDOMを作り直さない。
    if (courseNavigationMarkup.get(element) === markup) return;
    element.innerHTML = markup;
    courseNavigationMarkup.set(element, markup);
  }

  function lessonRoomLabel(slots) {
    const rooms = new Map();
    for (const slot of slots) {
      const room = String(slot.room || "").trim();
      if (!rooms.has(room)) rooms.set(room, []);
      rooms.get(room).push(slot.period);
    }
    // 教室が分からない時限は書かない。分かる教室が無ければ空にする。
    return [...rooms].filter(([room]) => room).map(([room, periods]) => `${rooms.size > 1 ? `${periods.join("・")}限：` : ""}${room}教室`).join(" / ");
  }

  function lessonTeacherLabel(slots) {
    return [...new Set(slots.map((slot) => String(slot.teacherName || "").trim()).filter(Boolean))].join("・");
  }

  function adjacentCourseFromCurrentPage(snapshot, offset, navigation) {
    if (!navigation?.current) return null;
    const { slots, blocks, current, currentSlots } = navigation;
    const adjacent = blocks[blocks.indexOf(current) + offset];
    if (!adjacent || !/^\d+$/.test(adjacent.classId)) return null;
    const adjacentSlots = slots.filter((slot) => slot.date === adjacent.date
      && String(slot.classId) === adjacent.classId && adjacent.periods.includes(Number(slot.period)));
    const target = adjacentSlots.find((slot) => /^\d+$/.test(String(slot.directoryId || ""))) || adjacentSlots[0];
    const needsDate = adjacent.date !== schoolClock().date || new Set(slots.filter((slot) => String(slot.classId) === adjacent.classId).map((slot) => slot.date)).size > 1;
    const href = `/lms/class/${adjacent.classId}/${target.directoryId && /^\d+$/.test(String(target.directoryId)) ? `${target.directoryId}/` : ""}${needsDate ? `?studylogDate=${encodeURIComponent(adjacent.date)}` : ""}`;
    const fromRoom = String((offset > 0 ? currentSlots.at(-1) : currentSlots[0])?.room || "").trim();
    const toRoom = String((offset > 0 ? adjacentSlots[0] : adjacentSlots.at(-1))?.room || "").trim();
    const movement = adjacent.date !== current.date ? "" : !fromRoom || !toRoom ? "移動は未確認"
      : fromRoom === toRoom ? "同じ教室" : "教室移動あり";
    const name = target.courseName || courseName(snapshot, adjacent.classId);
    const scheduleLabel = `${formatContextDate(adjacent.date)} ${adjacent.periods.join("・")}限`;
    return { href, name, scheduleLabel, date: adjacent.date, period: adjacent.periods[0], label: `${offset < 0 ? "← 前の授業へ" : "次の授業へ →"} ${scheduleLabel} ${name}`,
      roomLabel: lessonRoomLabel(adjacentSlots), teacherLabel: lessonTeacherLabel(adjacentSlots), movement };
  }

  function currentLessonRoomMarkup(navigation) {
    if (!navigation.current) return "";
    const room = lessonRoomLabel(navigation.currentSlots);
    const teacher = lessonTeacherLabel(navigation.currentSlots);
    if (!room && !teacher) return "";
    return `${room ? `<strong>${escapeHtml(room)}</strong>` : ""}${teacher ? `<small class="studylog-course-teacher">${escapeHtml(teacher)}</small>` : ""}<small>${escapeHtml(`${formatContextDate(navigation.date)} · ${navigation.current.periods.join("・")}限`)}</small>`;
  }

  function directChildContaining(parent, node) {
    let current = node;
    while (current && current.parentElement !== parent) current = current.parentElement;
    return current?.parentElement === parent ? current : null;
  }

  function isOwnExtensionElement(element) {
    return Boolean(element?.closest?.(`#${ROOT_ID}, #${QUIZ_INSPECTOR_ROOT_ID}, #${QUICK_MEMO_ROOT_ID}, #studylog-bulk-download, #${COURSE_SIDEBAR_REOPEN_ID}`));
  }

  function findCourseSidebarLayout() {
    if (isQuizScreen() || !document.body) return null;
    const isCoursePage = ["class", "directory"].includes(pageScene());
    const mainAnchor = COURSE_SECTION_IDS.map((id) => document.getElementById(id)).find(Boolean) || null;
    const outsideMain = (element) => Boolean(element && !isOwnExtensionElement(element) && (!mainAnchor || !mainAnchor.contains(element)));
    const panelHeadingByTitle = (titles) => [...document.querySelectorAll(".panel-heading")]
      .find((heading) => outsideMain(heading) && titles.includes(text(heading).replace(/閉じる$/, "").trim()));

    let sidebarAnchor = document.getElementById("div-class-directories");
    if (!outsideMain(sidebarAnchor)) sidebarAnchor = null;
    if (!sidebarAnchor && isCoursePage) {
      const dirHeading = panelHeadingByTitle(["ディレクトリ"]);
      sidebarAnchor = dirHeading?.closest(".panel") || dirHeading
        || [...document.querySelectorAll(".li-directories, .x-directory-drag, .a-open-contents[directory_id], .a-load-contents[directory_id]")].find(outsideMain)
        || (() => {
          const otherHeading = panelHeadingByTitle(["他のクラス"]);
          return otherHeading?.closest(".panel") || otherHeading || null;
        })();
    }
    if (!sidebarAnchor) return null;

    let container = null;
    let sidebarCol = null;
    let mainCol = null;
    if (mainAnchor && !sidebarAnchor.contains(mainAnchor) && !mainAnchor.contains(sidebarAnchor)) {
      const ancestors = new Set();
      for (let node = sidebarAnchor.parentElement; node && node !== document.documentElement; node = node.parentElement) ancestors.add(node);
      for (let node = mainAnchor.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        if (ancestors.has(node)) { container = node; break; }
      }
      if (container) {
        sidebarCol = directChildContaining(container, sidebarAnchor);
        mainCol = directChildContaining(container, mainAnchor);
      }
    } else if (sidebarAnchor.id === "div-class-directories") {
      // 科目サブページ等で #div-class-contents が無くても、#div-class-directories の隣にメイン列があれば対象にする。
      for (let node = sidebarAnchor, depth = 0; node && node.parentElement && node.parentElement !== document.body && depth < 5; node = node.parentElement, depth++) {
        const siblings = [...node.parentElement.children].filter((child) => child !== node
          && !child.matches("script, style, link, input, header, nav, footer")
          && !isOwnExtensionElement(child)
          && (child.matches('[class*="col-"], .div-flex-column, td, main') || child.querySelector(".panel, main, form, table")));
        if (siblings.length === 1) {
          container = node.parentElement;
          sidebarCol = node;
          mainCol = siblings[0];
          break;
        }
      }
    }

    if (!container || !sidebarCol || !mainCol || sidebarCol === mainCol) return null;
    if (sidebarCol === document.body || mainCol === document.body) return null;
    if (sidebarCol.contains(mainCol) || mainCol.contains(sidebarCol)) return null;
    if (sidebarCol.matches("header, nav, footer") || sidebarCol.querySelector(`#${ROOT_ID}, .navbar, .breadcrumb`)) return null;

    const mainCols = [mainCol];
    for (const id of COURSE_SECTION_IDS) {
      const section = document.getElementById(id);
      const col = section && container.contains(section) ? directChildContaining(container, section) : null;
      if (col && col !== sidebarCol && !mainCols.includes(col)) mainCols.push(col);
    }

    const headings = [...sidebarCol.querySelectorAll(".panel-heading")].filter((el) => !isOwnExtensionElement(el));
    const heading = headings.find((el) => text(el).replace(/閉じる$/, "").trim() === "ディレクトリ")
      || sidebarAnchor.closest(".panel")?.querySelector(":scope > .panel-heading")
      || headings[0]
      || null;

    return { container, sidebarCol, mainCols, heading };
  }

  function clearCourseSidebar() {
    document.getElementById(COURSE_SIDEBAR_REOPEN_ID)?.remove();
    document.querySelectorAll(".studylog-course-sidebar-toggle, .studylog-course-sidebar-bar").forEach((el) => el.remove());
    document.querySelectorAll("[data-studylog-sidebar-layout]").forEach((el) => {
      delete el.dataset.studylogSidebarLayout;
      delete el.dataset.studylogSidebarCollapsed;
    });
    document.querySelectorAll("[data-studylog-sidebar-pane]").forEach((el) => {
      delete el.dataset.studylogSidebarPane;
      delete el.dataset.studylogSidebarPadLeft;
      el.style.removeProperty("--studylog-sidebar-collapsed-pad-left");
    });
    document.querySelectorAll("[data-studylog-sidebar-heading]").forEach((el) => delete el.dataset.studylogSidebarHeading);
  }

  function setCourseSidebarCollapsed(collapsed, { restoreFocus = false } = {}) {
    courseSections[COURSE_SIDEBAR_STATE_KEY] = Boolean(collapsed);
    arrangeCourseSidebar();
    chrome.storage.local.set({ [COURSE_SECTIONS_KEY]: courseSections }).catch(() => {});
    if (!restoreFocus) return;
    if (collapsed) document.getElementById(COURSE_SIDEBAR_REOPEN_ID)?.focus();
    else document.querySelector(".studylog-course-sidebar-toggle")?.focus();
  }

  function alignCollapsedMainMargins(mainCols, collapsed) {
    for (const col of mainCols) {
      if (!collapsed) {
        delete col.dataset.studylogSidebarPadLeft;
        col.style.removeProperty("--studylog-sidebar-collapsed-pad-left");
        continue;
      }
      const sample = [document.getElementById("div-class-contents"), document.getElementById("studylog-course-room-banner"), col.firstElementChild, col]
        .find((el) => el && col.contains(el) && el.getBoundingClientRect().width > 0);
      if (!sample) continue;
      const viewportWidth = document.documentElement.clientWidth;
      if (!viewportWidth) continue;
      const rect = sample.getBoundingClientRect();
      const leftGap = rect.left;
      const rightGap = viewportWidth - rect.right;
      const diff = rightGap - leftGap;
      if (Math.abs(diff) <= 1) continue;
      const currentPadLeft = Number.parseFloat(getComputedStyle(col).paddingLeft) || 0;
      const nextPadLeft = Math.max(0, Math.min(80, Math.round(currentPadLeft + diff)));
      col.style.setProperty("--studylog-sidebar-collapsed-pad-left", `${nextPadLeft}px`);
      col.dataset.studylogSidebarPadLeft = "true";
    }
  }

  function arrangeCourseSidebar() {
    const layout = findCourseSidebarLayout();
    if (!layout) {
      document.getElementById(COURSE_SIDEBAR_REOPEN_ID)?.remove();
      return;
    }

    const { container, sidebarCol, mainCols, heading } = layout;
    document.querySelectorAll("[data-studylog-sidebar-layout]").forEach((el) => {
      if (el !== container) {
        delete el.dataset.studylogSidebarLayout;
        delete el.dataset.studylogSidebarCollapsed;
      }
    });
    document.querySelectorAll("[data-studylog-sidebar-pane]").forEach((el) => {
      if (el !== sidebarCol && !mainCols.includes(el)) {
        delete el.dataset.studylogSidebarPane;
        delete el.dataset.studylogSidebarPadLeft;
        el.style.removeProperty("--studylog-sidebar-collapsed-pad-left");
      }
    });

    const collapsed = courseSections[COURSE_SIDEBAR_STATE_KEY] === true;
    if (container.dataset.studylogSidebarLayout !== "true") container.dataset.studylogSidebarLayout = "true";
    if (container.dataset.studylogSidebarCollapsed !== String(collapsed)) container.dataset.studylogSidebarCollapsed = String(collapsed);
    if (sidebarCol.dataset.studylogSidebarPane !== "sidebar") sidebarCol.dataset.studylogSidebarPane = "sidebar";
    sidebarCol.id ||= "studylog-course-sidebar";
    for (const col of mainCols) {
      if (col.dataset.studylogSidebarPane !== "main") col.dataset.studylogSidebarPane = "main";
    }
    alignCollapsedMainMargins(mainCols, collapsed);

    let toggleHost = heading;
    if (toggleHost) {
      document.querySelectorAll(".studylog-course-sidebar-bar").forEach((el) => el.remove());
      document.querySelectorAll("[data-studylog-sidebar-heading]").forEach((el) => {
        if (el !== toggleHost) delete el.dataset.studylogSidebarHeading;
      });
      if (toggleHost.dataset.studylogSidebarHeading !== "true") toggleHost.dataset.studylogSidebarHeading = "true";
    } else if (text(sidebarCol).replace(/閉じる/g, "").trim()) {
      toggleHost = sidebarCol.querySelector(":scope > .studylog-course-sidebar-bar");
      if (!toggleHost) {
        toggleHost = document.createElement("div");
        toggleHost.className = "studylog-course-sidebar-bar";
        sidebarCol.prepend(toggleHost);
      }
      document.querySelectorAll(".studylog-course-sidebar-bar").forEach((el) => {
        if (el !== toggleHost) el.remove();
      });
    } else {
      document.querySelectorAll(".studylog-course-sidebar-bar").forEach((el) => el.remove());
    }

    const existingToggles = [...document.querySelectorAll(".studylog-course-sidebar-toggle")];
    let closeButton = null;
    for (const el of existingToggles) {
      if (toggleHost && el.parentElement === toggleHost && !closeButton) closeButton = el;
      else el.remove();
    }
    if (toggleHost) {
      if (!closeButton) {
        closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.className = "studylog-course-sidebar-toggle";
        closeButton.innerHTML = '<svg class="studylog-course-sidebar-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2"></rect><path d="M6 2.5v11M11.5 6.5L9.5 8l2 1.5"></path></svg><span>閉じる</span>';
        closeButton.setAttribute("aria-label", "サイドメニューを閉じる");
        closeButton.title = "サイドメニューを閉じる";
        closeButton.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          setCourseSidebarCollapsed(true, { restoreFocus: event.detail === 0 });
        });
        toggleHost.append(closeButton);
      }
      if (closeButton.getAttribute("aria-controls") !== sidebarCol.id) closeButton.setAttribute("aria-controls", sidebarCol.id);
      if (closeButton.getAttribute("aria-expanded") !== String(!collapsed)) closeButton.setAttribute("aria-expanded", String(!collapsed));
    }

    let reopenButton = document.getElementById(COURSE_SIDEBAR_REOPEN_ID);
    if (!reopenButton) {
      reopenButton = document.createElement("button");
      reopenButton.id = COURSE_SIDEBAR_REOPEN_ID;
      reopenButton.type = "button";
      reopenButton.className = "studylog-course-sidebar-reopen";
      reopenButton.innerHTML = '<svg class="studylog-course-sidebar-icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2"></rect><path d="M6 2.5v11M9.5 6.5L11.5 8l-2 1.5"></path></svg><span class="studylog-course-sidebar-reopen-label">メニュー</span>';
      reopenButton.setAttribute("aria-label", "サイドメニューを開く");
      reopenButton.title = "サイドメニューを開く";
      reopenButton.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        setCourseSidebarCollapsed(false, { restoreFocus: event.detail === 0 });
      });
      document.body.append(reopenButton);
    }
    if (reopenButton.getAttribute("aria-controls") !== sidebarCol.id) reopenButton.setAttribute("aria-controls", sidebarCol.id);
    if (reopenButton.getAttribute("aria-expanded") !== String(!collapsed)) reopenButton.setAttribute("aria-expanded", String(!collapsed));
    if (reopenButton.hidden !== !collapsed) reopenButton.hidden = !collapsed;
  }

  function arrangeCourseSections() {
    arrangeCourseSidebar();
    if (!["class", "directory"].includes(pageScene()) || isQuizScreen()) return;
    const contents = document.getElementById("div-class-contents");
    if (!contents) return;
    let previous = contents;
    for (const id of COURSE_SECTION_IDS) {
      const section = document.getElementById(id);
      if (!section) continue;
      if (section !== contents) {
        const container = section.parentElement;
        const movable = container.matches(".div-flex-columns") && container.children.length === 1 ? container : section;
        if (previous.nextElementSibling !== movable) previous.after(movable);
        previous = movable;
      }
      const panel = section.querySelector(".panel");
      const heading = panel?.querySelector(":scope > .panel-heading");
      if (!heading) continue;
      if (!panel.classList.contains("studylog-course-panel")) panel.classList.add("studylog-course-panel");
      let toggle = heading.querySelector(".studylog-course-section-toggle");
      if (!toggle) {
        toggle = document.createElement("button");
        toggle.type = "button";
        toggle.className = "studylog-course-section-toggle";
        const label = id === "div-class-contents" ? "教材一覧" : id === "div-class-news" ? "お知らせ" : "授業内容";
        const body = panel.querySelector(":scope > .panel-body");
        if (body) {
          body.id ||= `studylog-${id}-body`;
          toggle.setAttribute("aria-controls", body.id);
        }
        toggle.dataset.label = label;
        toggle.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          courseSections[id] = panel.dataset.collapsed !== "true";
          arrangeCourseSections();
          chrome.storage.local.set({ [COURSE_SECTIONS_KEY]: courseSections }).catch(() => {});
        });
        heading.append(toggle);
      }
      const collapsed = courseSections[id] === true;
      panel.dataset.collapsed = String(collapsed);
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.setAttribute("aria-label", `${toggle.dataset.label}を${collapsed ? "展開" : "折りたたむ"}`);
      const toggleText = collapsed ? "▸ 展開" : "▾ 折りたたむ";
      if (toggle.textContent !== toggleText) toggle.textContent = toggleText;
    }
  }

  function renderCourseRoomBanner(navigation, next) {
    let banner = document.getElementById("studylog-course-room-banner");
    if (!navigation) { banner?.remove(); return; }
    const contents = document.querySelector("#div-class-contents");
    if (!contents) { banner?.remove(); return; }
    if (!banner) {
      banner = document.createElement("aside");
      banner.id = "studylog-course-room-banner";
      banner.setAttribute("aria-label", "授業の教室");
      banner.setAttribute("aria-live", "polite");
      banner.addEventListener("change", (event) => {
        if (!event.target.matches("[data-room-date]")) return;
        document.querySelector("#studylog-course-navigation-date").value = event.target.value;
        renderCompanion(document.getElementById(ROOT_ID));
      });
    }
    const current = currentLessonRoomMarkup(navigation);
    const needsDate = !navigation.current && navigation.dates.length > 1;
    if (!current && !needsDate && !next) { banner.remove(); return; }
    if (contents.previousElementSibling !== banner) contents.before(banner);
    // 日付を選ぶと教室の情報が入る。選択欄が押し下げられないよう、選択欄を先頭に置く。
    const dateChoice = navigation.dates.length > 1 && (needsDate || current) ? `<label>時間割の日付 <select data-room-date><option value="">日付を選択</option>${navigation.dates.map((date) => `<option value="${escapeHtml(date)}"${date === navigation.date ? " selected" : ""}>${escapeHtml(formatContextDate(date))}</option>`).join("")}</select></label>` : "";
    const markup = `${current || dateChoice ? `<div class="studylog-course-room-current">${dateChoice}${current}</div>` : ""}${next ? `<a href="${escapeHtml(next.href)}"${lessonLinkAttributes(next.date, next.period)}><span>${escapeHtml(next.label)}</span>${next.roomLabel ? `<strong>${escapeHtml(next.roomLabel)}</strong>` : ""}${next.teacherLabel ? `<small class="studylog-course-teacher">${escapeHtml(next.teacherLabel)}</small>` : ""}${next.movement ? `<small>${escapeHtml(next.movement)}</small>` : ""}</a>` : ""}`;
    updateCourseNavigationMarkup(banner, markup);
  }

  function courseMap(snapshot) {
    return new Map(array(snapshot.courses).map((course) => [String(course.classId), course]));
  }

  function courseName(snapshot, classId) {
    return courseMap(snapshot).get(String(classId))?.name || `科目 ${classId || "不明"}`;
  }

  function isUnitExamTitle(value) {
    const title = String(value || "").normalize("NFKC");
    return title.includes("単位認定試験") && !/(練習|模擬|対策|弱点|過去)/.test(title);
  }

  function unitExamForSlot(snapshot, slot) {
    if (!slot?.date || !slot?.classId) return null;
    const academicYear = Number(snapshot.academicYear || StudylogAutoSyncRules.currentAcademicYear());
    if (slot.directoryId) {
      return array(snapshot.directories).find((directory) =>
        String(directory.classId) === String(slot.classId)
        && String(directory.directoryId) === String(slot.directoryId)
        && isUnitExamTitle(directory.title)
      ) || null;
    }
    return array(snapshot.directories).find((directory) => {
      if (String(directory.classId) !== String(slot.classId) || !isUnitExamTitle(directory.title)) return false;
      const lessonDate = directory.lessonDate || dateFromLessonText(directory.title, academicYear);
      return lessonDate === slot.date;
    }) || null;
  }

  function unitExamLabel() {
    return '<em class="studylog-unit-exam-label">重要：単位認定試験</em>';
  }

  function timetableCourseLine(slot, snapshot, { showTime = false } = {}) {
    const exam = unitExamForSlot(snapshot, slot);
    const courseHref = /^\d+$/.test(String(slot.classId || "")) ? `/lms/class/${slot.classId}` : "";
    const meta = [showTime ? PERIOD_TIMES[Number(slot.period)]?.start || "" : "", slot.room ? (showTime ? `${slot.room}教室` : slot.room) : ""].filter(Boolean).join(" · ");
    return `<div class="studylog-context-line${exam ? " studylog-context-unit-exam" : ""}"><strong>${escapeHtml(slot.period)}限 ${escapeHtml(slot.courseName || courseName(snapshot, slot.classId))}${exam ? unitExamLabel() : ""}</strong><span>${escapeHtml(meta)}</span>${courseHref ? `<a class="studylog-context-course-link" href="${escapeHtml(courseHref)}"${lessonLinkAttributes(slot.date, slot.period)}>科目を開く</a>` : ""}</div>`;
  }

  function markUnitExamTimetable(snapshot) {
    if (isQuizScreen()) return;
    const firstCell = document.querySelector(".top-timetable-table-td");
    const table = firstCell?.closest("table");
    if (!table) return;
    const grid = tableGrid(table);
    const examHeaders = new Set();
    const slots = readNormalizedTimetable(timetableStartDate(snapshot));
    const dateColumns = readTimetableDates(table, grid, timetableStartDate(snapshot));
    slots.forEach((slot) => {
      const cell = grid[slot.rowIndex]?.[slot.columnIndex];
      if (!cell) return;
      const exam = unitExamForSlot(snapshot, slot);
      cell.classList.toggle("studylog-unit-exam-cell", Boolean(exam));
      if (!exam) return;
      const header = dateColumns.get(slot.columnIndex)?.header;
      if (header) examHeaders.add(header);
    });
    const currentHeaders = document.querySelectorAll(".studylog-unit-exam-day");
    new Set([...currentHeaders, ...examHeaders]).forEach((header) => header.classList.toggle("studylog-unit-exam-day", examHeaders.has(header)));
  }

  function quickMemoMarkdown(source) {
    const inline = (value) => {
      const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^\s)]+)\)/g;
      let html = "", offset = 0;
      for (const match of value.matchAll(tokens)) {
        html += escapeHtml(value.slice(offset, match.index));
        if (match[1] !== undefined) html += `<code>${escapeHtml(match[1])}</code>`;
        else if (match[2] !== undefined) html += `<strong>${inline(match[2])}</strong>`;
        else if (match[3] !== undefined) html += `<em>${inline(match[3])}</em>`;
        else {
          let url;
          try { url = new URL(match[5]); } catch { /* 不正なリンクは文字として表示する。 */ }
          html += url && ["https:", "http:", "mailto:"].includes(url.protocol)
            ? `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(match[4])}</a>`
            : escapeHtml(match[0]);
        }
        offset = match.index + match[0].length;
      }
      return html + escapeHtml(value.slice(offset));
    };
    const lines = source.replace(/\r\n?/g, "\n").split("\n");
    const blocks = [];
    let list = "";
    const endList = () => { if (list) blocks.push(`</${list}>`); list = ""; };
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const item = line.match(/^\s*(?:([-*])|\d+\.)\s+(.+)$/);
      if (item) {
        const kind = item[1] ? "ul" : "ol";
        if (list !== kind) { endList(); blocks.push(`<${kind}>`); list = kind; }
        const task = item[2].match(/^\[([ xX])\]\s+(.*)$/);
        blocks.push(task ? `<li class="studylog-memo-task"><input type="checkbox" disabled${task[1] !== " " ? " checked" : ""}>${inline(task[2])}</li>` : `<li>${inline(item[2])}</li>`);
        continue;
      }
      endList();
      if (/^\s*```/.test(line)) {
        const code = [];
        while (++index < lines.length && !/^\s*```\s*$/.test(lines[index])) code.push(lines[index]);
        blocks.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      } else {
        const heading = line.match(/^(#{1,3})\s+(.+)$/);
        const quote = line.match(/^>\s?(.*)$/);
        if (heading) blocks.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`);
        else if (quote) blocks.push(`<blockquote>${inline(quote[1])}</blockquote>`);
        else blocks.push(line ? `<p>${inline(line)}</p>` : "<br>");
      }
    }
    endList();
    return blocks.join("");
  }

  function updatePortalScheduleMemoVisibility(preferences = {}) {
    document.documentElement.toggleAttribute("data-studylog-show-portal-schedule-memo", preferences.showPortalScheduleMemo === true);
  }

  function applyQuickMemoLabel(button) {
    const label = `${button.dataset.memoLabel || ""}の共有メモ`;
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  async function renderQuickMemoButtons(snapshot) {
    if (isQuizScreen()) return;
    const table = document.querySelector(".top-timetable-table-td")?.closest("table");
    const wanted = new Set();
    if (table) {
      const grid = tableGrid(table);
      const columns = readTimetableDates(table, grid, timetableStartDate(snapshot));
      const daySelectors = [...document.querySelectorAll("a.a-load-timetable-select, button.a-load-timetable-select")];
      const addButton = (host, key, label, after = false) => {
        let button = [...host.querySelectorAll(".studylog-memo-button")].find((item) => item.dataset.memoKey === key);
        if (after) button = host.nextElementSibling?.matches(".studylog-memo-button") ? host.nextElementSibling : null;
        if (!button) {
          button = document.createElement("button");
          button.type = "button";
          button.className = "studylog-memo-button";
          // 曜日ボタンはSVGだけにして、見出しの日付の読み取りを変えない。
          button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4H5v16h14v-9M10 14l1-4 7-7 3 3-7 7-4 1Z"/></svg>';
          if (after) host.after(button);
          else host.append(button);
        }
        button.dataset.memoKey = key;
        button.dataset.memoLabel = label;
        applyQuickMemoLabel(button);
        wanted.add(button);
      };
      let dayBar = document.querySelector(".studylog-memo-day-bar");
      for (const [index, [columnIndex, column]] of [...columns].entries()) {
        const header = column.header || grid.map((row) => row[columnIndex]).find((cell) => cell
          && !cell.matches(".top-timetable-table-td") && (cell.tagName === "TH" || cell.closest("thead")) && cell.colSpan === 1);
        const selector = daySelectors[index];
        const label = text(header || selector);
        const namedDay = label.match(/(?:^|[（(\s])([日月火水木金土])(?:曜(?:日)?)?(?:[）)\s]|$)/)?.[1];
        const weekday = StudylogDateRules.validIsoDate(column.date) ? new Date(`${column.date}T00:00:00`).getDay() : WEEKDAY_NAMES.indexOf(namedDay);
        if (weekday < 0) continue;
        const memoKey = `${QUICK_MEMO_PREFIX}weekday:${weekday}`;
        const memoLabel = `${WEEKDAY_NAMES[weekday]}曜日`;
        if (header) addButton(header, memoKey, memoLabel);
        else if (selector) addButton(selector, memoKey, memoLabel, true);
        else {
          if (!dayBar) {
            dayBar = document.createElement("div");
            dayBar.className = "studylog-memo-day-bar";
            dayBar.setAttribute("aria-label", "曜日の共有メモ");
            table.before(dayBar);
          }
          let host = [...dayBar.children].find((item) => item.dataset.weekday === String(weekday));
          if (!host) {
            host = document.createElement("span");
            host.dataset.weekday = String(weekday);
            host.textContent = `${WEEKDAY_NAMES[weekday]}曜`;
            dayBar.append(host);
          }
          addButton(host, memoKey, memoLabel);
        }
      }
      const previousByColumn = new Map();
      readNormalizedTimetable(timetableStartDate(snapshot)).forEach((slot) => {
        const previous = previousByColumn.get(slot.columnIndex);
        previousByColumn.set(slot.columnIndex, slot);
        // 省略表示・科目名の繰り返し表示とも、連続する授業の開始時限だけに置く。
        if (slot.continuation || (previous?.classId === slot.classId && previous.date === slot.date && slot.period === previous.period + 1)) return;
        const cell = grid[slot.rowIndex]?.[slot.columnIndex];
        if (!cell) return;
        let host = cell.querySelector(".studylog-memo-course-row");
        if (!host) {
          const link = cell.querySelector('a[href*="/lms/class/"]');
          if (!link) return;
          // Tree Ivyは.div-class-name内のspanを出席表示としてクリック不可にする。
          host = document.createElement("div");
          host.className = "studylog-memo-course-row";
          link.before(host);
          host.append(link);
        }
        addButton(host, `${QUICK_MEMO_PREFIX}course:${slot.classId}`, slot.courseName || courseName(snapshot, slot.classId));
      });
    }
    // 授業ページでは配布物の保存ボタンの右に、同じ科目メモを開くボタンを置く。
    const lessonAnchor = pageKind() === "class" ? document.querySelector(".studylog-download-button.studylog-download-directory") : null;
    const lessonClassId = lessonAnchor ? String(readClassContext().classId || "") : "";
    if (lessonAnchor && /^\d+$/.test(lessonClassId)) {
      let button = document.querySelector(".studylog-memo-lesson");
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "studylog-memo-button studylog-memo-lesson";
        button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4H5v16h14v-9M10 14l1-4 7-7 3 3-7 7-4 1Z"/></svg>';
      }
      if (lessonAnchor.nextElementSibling !== button) lessonAnchor.after(button);
      const key = `${QUICK_MEMO_PREFIX}course:${lessonClassId}`;
      const label = courseName(snapshot, lessonClassId);
      button.dataset.memoKey = key;
      button.dataset.memoLabel = label;
      applyQuickMemoLabel(button);
      wanted.add(button);
    }
    document.querySelectorAll(".studylog-memo-button").forEach((button) => { if (!wanted.has(button)) button.remove(); });
    document.querySelectorAll(".studylog-memo-day-bar > span").forEach((host) => { if (!host.querySelector("button")) host.remove(); });
    document.querySelectorAll(".studylog-memo-day-bar").forEach((bar) => { if (!bar.childElementCount) bar.remove(); });
    if (quickMemoEditor && !quickMemoEditor.anchor.isConnected) {
      quickMemoEditor.anchor = [...wanted].find((button) => button.dataset.memoKey === quickMemoEditor.key) || quickMemoEditor.anchor;
      positionQuickMemo();
    }
  }

  function positionQuickMemo() {
    if (!quickMemoEditor) return;
    const { dialog, anchor } = quickMemoEditor;
    const rect = anchor.getBoundingClientRect();
    const width = dialog.offsetWidth, height = dialog.offsetHeight;
    dialog.style.left = `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`;
    dialog.style.top = `${Math.max(8, Math.min(rect.bottom + 6, innerHeight - height - 8))}px`;
  }

  function showQuickMemoMode(editor, editing) {
    const textarea = editor.dialog.querySelector("textarea");
    const preview = editor.dialog.querySelector(".studylog-memo-preview");
    // 編集とプレビューで高さをそろえ、切り替えてもメモの枠や「編集」「プレビュー」のボタンを動かさない。
    const height = (editing ? preview : textarea).getBoundingClientRect().height;
    if (height) (editing ? textarea : preview).style.height = `${height}px`;
    editor.dialog.dataset.editing = String(editing);
    textarea.hidden = !editing;
    preview.hidden = editing;
    editor.dialog.querySelectorAll("[data-memo-mode]").forEach((button) => button.setAttribute("aria-pressed", String((button.dataset.memoMode === "edit") === editing)));
    positionQuickMemo();
    if (editing) editor.dialog.querySelector("textarea").focus();
  }

  function setQuickMemoStatus(editor, text, state) {
    editor.status.dataset.state = state;
    editor.status.querySelector(".studylog-memo-status-icon").textContent = state === "saved" ? "✓" : "!";
    editor.status.querySelector(".studylog-memo-status-text").textContent = text;
  }

  async function saveQuickMemo(editor) {
    clearTimeout(editor.timer);
    if (editor.saving) return editor.saving;
    editor.saving = (async () => {
      while (editor.value !== editor.saved) {
        const value = editor.value;
        setQuickMemoStatus(editor, "保存中…", "attention");
        try {
          await chrome.storage.local.set({ [editor.key]: value });
        } catch {
          setQuickMemoStatus(editor, "保存できませんでした。入力は残っています。「再保存」で試せます。", "attention");
          editor.dialog.querySelector("[data-memo-retry]").hidden = false;
          return false;
        }
        editor.saved = value;
        quickMemoTexts.set(editor.key, value);
      }
      setQuickMemoStatus(editor, "保存済み", "saved");
      editor.dialog.querySelector("[data-memo-retry]").hidden = true;
      return true;
    })();
    try { return await editor.saving; }
    finally { editor.saving = null; }
  }

  async function closeQuickMemo({ restoreFocus = false } = {}) {
    const editor = quickMemoEditor;
    if (!editor) return true;
    if (!await saveQuickMemo(editor)) return false;
    if (quickMemoEditor !== editor) return true;
    editor.resizeObserver.disconnect();
    editor.dialog.remove();
    quickMemoEditor = null;
    if (restoreFocus && editor.anchor.isConnected) editor.anchor.focus();
    return true;
  }

  async function openQuickMemo(anchor) {
    const key = anchor.dataset.memoKey;
    if (!/^studylogQuickMemoV1:(?:weekday:[0-6]|course:\d+)$/.test(key)) return;
    const request = ++quickMemoOpenRequest;
    if (!await closeQuickMemo()) return;
    if (isQuizScreen() || !anchor.isConnected) return;
    let stored;
    try { stored = await chrome.storage.local.get(key); }
    catch { stored = {}; }
    if (request !== quickMemoOpenRequest || isQuizScreen() || !anchor.isConnected) return;
    // 保存領域を読めなかった場合も、すでに取得済みの本文を残す。
    const value = typeof stored[key] === "string" ? stored[key] : quickMemoTexts.get(key) || "";
    const dialog = document.createElement("dialog");
    dialog.id = QUICK_MEMO_ROOT_ID;
    dialog.setAttribute("aria-labelledby", "studylog-memo-title");
    dialog.innerHTML = `<header><div><small>クイックメモ</small><h2 id="studylog-memo-title">${escapeHtml(anchor.dataset.memoLabel)}</h2></div><button type="button" data-memo-close aria-label="メモを閉じる">×</button></header>
      <div class="studylog-memo-modes"><button type="button" data-memo-mode="edit">編集</button><button type="button" data-memo-mode="preview">プレビュー</button></div>
      <textarea aria-label="共有メモの本文" placeholder="# 持ち物\n- 教科書\n- **電卓**" spellcheck="false"></textarea>
      <div class="studylog-memo-preview"></div>
      <details><summary>Markdownの書き方</summary><p><code># 見出し</code> · <code>**太字**</code> · <code>*斜体*</code> · <code>- 箇条書き</code> · <code>- [ ] チェック</code> · <code>\`コード\`</code> · <code>&gt; 引用</code> · <code>[名前](https://…)</code></p></details>
      <footer><div class="studylog-memo-footer-info"><span class="studylog-memo-scope">${key.includes(":weekday:") ? "すべての同じ曜日で共有" : "この科目のすべての授業で共有"}</span><span class="studylog-memo-save-status" role="status" aria-live="polite" data-state="saved"><span class="studylog-memo-status-icon" aria-hidden="true">✓</span><span class="studylog-memo-status-text">保存済み</span></span></div><button type="button" data-memo-retry hidden>再保存</button><button type="button" data-memo-close>閉じる</button></footer>`;
    document.documentElement.append(dialog);
    const editor = { dialog, anchor, key, value, saved: value, status: dialog.querySelector('[role="status"]'), saving: null, timer: null };
    quickMemoEditor = editor;
    editor.resizeObserver = new ResizeObserver(positionQuickMemo);
    editor.resizeObserver.observe(dialog);
    const input = dialog.querySelector("textarea");
    const preview = dialog.querySelector(".studylog-memo-preview");
    const renderPreview = () => { preview.innerHTML = editor.value.trim() ? quickMemoMarkdown(editor.value) : '<p class="studylog-memo-empty">まだメモはありません。</p>'; };
    input.value = value;
    setQuickMemoStatus(editor, value ? "保存済み" : "入力すると自動保存します", "saved");
    renderPreview();
    dialog.show();
    showQuickMemoMode(editor, !value.trim());
    input.addEventListener("input", () => {
      editor.value = input.value;
      setQuickMemoStatus(editor, "未保存…", "attention");
      renderPreview();
      clearTimeout(editor.timer);
      editor.timer = setTimeout(() => saveQuickMemo(editor), 400);
    });
    input.addEventListener("blur", () => saveQuickMemo(editor));
    dialog.addEventListener("click", (event) => {
      if (event.target.closest("[data-memo-close]")) closeQuickMemo({ restoreFocus: true });
      if (event.target.closest("[data-memo-retry]")) saveQuickMemo(editor);
      const mode = event.target.closest("[data-memo-mode]")?.dataset.memoMode;
      if (mode) showQuickMemoMode(editor, mode === "edit");
    });
    dialog.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.preventDefault(); closeQuickMemo({ restoreFocus: true }); }
    });
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest?.(".studylog-memo-button");
    if (button) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openQuickMemo(button);
    } else if (quickMemoEditor && !event.composedPath().includes(quickMemoEditor.dialog)) closeQuickMemo();
  }, true);
  // 授業回を特定できたときだけ移動先を差し替える。時間割のリンク自体は書き換えない（時間割の読み取りに使うため）。
  const openTimetableLesson = (event) => {
    const newTab = event.type === "auxclick" ? event.button === 1 : event.button === 0 && (event.ctrlKey || event.metaKey);
    if (event.defaultPrevented || event.shiftKey || event.altKey || (!newTab && (event.type !== "click" || event.button !== 0))) return;
    const link = event.target.closest?.('.top-timetable-table-td a[href*="/lms/class/"], a[data-studylog-lesson-date]');
    const route = parseClassLink(link?.getAttribute("href"));
    if (!link || isQuizScreen() || !route.classId || route.directoryId) return;
    const date = link.dataset.studylogLessonDate;
    if (!date && !["top", "schedule"].includes(pageScene())) return;
    event.preventDefault();
    const fallback = link.href;
    (date ? resolveLessonHref(route.classId, date, link.dataset.studylogLessonPeriod) : timetableLessonTarget(link)).catch(() => null).then((target) => {
      const url = target ? new URL(target, location.origin).href : fallback;
      if (newTab || link.target === "_blank") window.open(url, "_blank", "noopener");
      else location.assign(url);
    });
  };
  document.addEventListener("click", openTimetableLesson, true);
  document.addEventListener("auxclick", openTimetableLesson, true);
  // ダッシュボードから開いた科目トップは、指定日の授業回フォルダへ移る。
  (async () => {
    const params = new URLSearchParams(location.search);
    const route = parseClassLink(location.pathname);
    if (params.get("studylogOpenLesson") !== "1" || !route.classId || route.directoryId || isQuizScreen()) return;
    params.delete("studylogOpenLesson");
    const rest = params.toString();
    // 再読み込みや戻る操作で、もう一度移動しない。
    history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
    const target = await resolveLessonHref(route.classId, params.get("studylogDate"), params.get("studylogPeriod")).catch(() => null);
    if (target) location.replace(new URL(target, location.origin).href);
  })();
  window.addEventListener("resize", positionQuickMemo);
  window.addEventListener("scroll", positionQuickMemo, true);
  window.addEventListener("beforeunload", (event) => {
    if (quickMemoEditor && quickMemoEditor.value !== quickMemoEditor.saved) {
      saveQuickMemo(quickMemoEditor);
      event.preventDefault();
      event.returnValue = "";
    }
  });
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[COURSE_SECTIONS_KEY]) {
      courseSections = changes[COURSE_SECTIONS_KEY].newValue || {};
      arrangeCourseSections();
    }
    if (changes[PREFS_KEY]) {
      updatePortalScheduleMemoVisibility(changes[PREFS_KEY].newValue || {});
      scheduleAttendanceWatch(5 * 1000);
    }
    for (const [key, change] of Object.entries(changes)) {
      if (!key.startsWith(QUICK_MEMO_PREFIX)) continue;
      const value = typeof change.newValue === "string" ? change.newValue : "";
      quickMemoTexts.set(key, value);
      const editor = quickMemoEditor;
      if (editor?.key === key && !editor.saving && editor.value === editor.saved) {
        editor.value = editor.saved = value;
        editor.dialog.querySelector("textarea").value = value;
        editor.dialog.querySelector(".studylog-memo-preview").innerHTML = value.trim() ? quickMemoMarkdown(value) : '<p class="studylog-memo-empty">まだメモはありません。</p>';
      }
    }
  });

  function portalPendingReports(snapshot, preferences, filters = {}) {
    return array(snapshot.reports).filter((report) => {
      if (!isPortalPending(report) || isNotRequired(report, preferences) || isDigestAutoComplete(report, snapshot) || isDigestDeferred(report, snapshot)) return false;
      if (filters.classId && String(report.classId) !== String(filters.classId)) return false;
      if (filters.directoryId && String(report.directoryId) !== String(filters.directoryId)) return false;
      return true;
    });
  }

  function pendingReports(snapshot, preferences, filters = {}) {
    return portalPendingReports(snapshot, preferences, filters).filter((report) => !isManualComplete(report, preferences));
  }

  function compactLabel(scene, snapshot, preferences) {
    if (!snapshot.collectedAt) return "スタログ収集";
    const context = readClassContext();
    const course = courseMap(snapshot).get(String(context.classId));
    if (scene === "directory" && course) return `${course.name} · ほかの回`;
    if (scene === "class" && course) {
      const margin = absenceMargin(course);
      return `${course.name} · ${margin === null ? "出席確認" : `欠席余裕 ${margin}回`}`;
    }
    if (scene === "mypage") return `未整理 ${pendingReports(snapshot, preferences).length}件`;
    const next = nextDifferentCourse(snapshot, new Date(), { todayOnly: scene === "top" });
    if (unitExamForSlot(snapshot, next)) return `重要：単位認定試験 · ${next.courseName || courseName(snapshot, next.classId)}`;
    if (next) return `次: ${next.courseName || courseName(snapshot, next.classId)} ${PERIOD_TIMES[Number(next.period)].start}`;
    return "STUDYLOG-LAB Dashboard";
  }

  function formatContextDate(value) {
    if (!StudylogDateRules.validIsoDate(value)) return "";
    const date = new Date(`${value}T00:00:00`);
    if (Number.isNaN(date.valueOf())) return "";
    return new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", weekday: "short" }).format(date);
  }

  function reportContextDate(report, snapshot, directories) {
    const directory = directories.get(`${report.classId}:${report.directoryId}`);
    const academicYear = Number(report?.academicYear || directory?.academicYear || snapshot.academicYear || StudylogAutoSyncRules.currentAcademicYear());
    const scheduledAt = dateFromLessonText(report.scheduledAt, academicYear);
    if (scheduledAt) return { label: "実施日", value: scheduledAt };
    const lessonDate = directory?.lessonDate || dateFromLessonText(directory?.title, academicYear);
    return lessonDate ? { value: lessonDate } : null;
  }

  // パネルで ✓・対応不要を押した行は、ページを移るまで同じ並びのまま残す（押した位置の行が入れ替わらないように）。
  // 件数はすぐに反映する。
  let heldContextTasks = null;

  function taskRows(reports, snapshot, preferences, { limit = 3, showChecked = true } = {}) {
    const held = heldContextTasks?.scene === pageScene() ? heldContextTasks.keys : null;
    if (!reports.length && !held) return `<p class="studylog-context-empty">該当する未整理項目はありません。</p>`;
    const directories = new Map(array(snapshot.directories).map((directory) => [`${directory.classId}:${directory.directoryId}`, directory]));
    const manualOrder = new Map(array(preferences.manualCompleted).map((key, index) => [key, index]));
    const unchecked = reports
      .filter((report) => !isManualComplete(report, preferences))
      .sort((left, right) => Number(Boolean(notRequiredMatch(left, snapshot, preferences))) - Number(Boolean(notRequiredMatch(right, snapshot, preferences))));
    const checked = (showChecked ? reports : [])
      .filter((report) => isManualComplete(report, preferences))
      .sort((a, b) => (manualOrder.get(reportKey(b)) ?? -1) - (manualOrder.get(reportKey(a)) ?? -1));
    const allReports = new Map(array(snapshot.reports).map((report) => [reportKey(report), report]));
    const visible = held ? held.map((key) => allReports.get(key)).filter(Boolean) : [...unchecked.slice(0, limit), ...checked.slice(0, 2)];
    return `<div class="studylog-context-list">${visible.map((report) => {
      const href = String(report.href || "").startsWith("/") ? report.href : "";
      const completed = isManualComplete(report, preferences);
      const label = completed ? "チェックを外して未整理へ戻す" : "チェックして完了扱いにする";
      const notRequired = isNotRequired(report, preferences);
      // 完了にしても「対応不要の可能性」の場所は残し、行の高さを変えない。
      const possibleNotRequired = !notRequired && notRequiredMatch(report, snapshot, preferences);
      const contextDate = reportContextDate(report, snapshot, directories);
      const dateLabel = contextDate ? ` · ${contextDate.label ? `${contextDate.label} ` : ""}${formatContextDate(contextDate.value)}` : "";
      return `<div class="studylog-context-task" data-manual-complete="${completed}" data-not-required="${notRequired}" data-possible-not-required="${Boolean(possibleNotRequired && !completed)}"><button class="studylog-context-check" type="button" data-context-manual="${escapeHtml(reportKey(report))}" data-checked="${completed}" aria-pressed="${completed}" aria-label="${label}" title="${label}">✓</button><div><strong>${escapeHtml(report.title || "名称なし")}</strong>${possibleNotRequired ? `<em class="studylog-possible-not-required"${completed ? " data-placeholder" : ""} title="${escapeHtml(possibleNotRequired.reason)}">対応不要の可能性</em>` : ""}<span>${escapeHtml(courseName(snapshot, report.classId))}${escapeHtml(dateLabel)} · ${escapeHtml(report.status || "状態なし")}${completed ? " · 手動で完了" : ""}</span></div><div class="studylog-context-task-actions"><button type="button" data-context-not-required="${escapeHtml(reportKey(report))}" aria-pressed="${notRequired}">対応不要</button>${href ? `<a href="${escapeHtml(href)}">開く</a>` : ""}</div></div>`;
    }).join("")}<div class="studylog-context-list-summary">未完了 ${unchecked.length}件${showChecked && checked.length ? ` · チェック済み ${checked.length}件` : ""}</div></div>`;
  }

  function nextCourseBlock(snapshot, { todayOnly = false } = {}) {
    const next = nextDifferentCourse(snapshot, new Date(), { todayOnly });
    if (!next) return `<div class="studylog-context-feature"><span>次の科目</span><strong>${todayOnly ? "次の授業はありません" : "判定できません"}</strong>${todayOnly ? "" : "<small>次の授業日を含む時間割を収集してください</small>"}</div>`;
    const time = PERIOD_TIMES[Number(next.period)];
    const exam = unitExamForSlot(snapshot, next);
    return `<div class="studylog-context-feature studylog-context-next${exam ? " studylog-context-unit-exam" : ""}"><span>次の科目</span>${exam ? unitExamLabel() : ""}<strong>${escapeHtml(next.courseName || courseName(snapshot, next.classId))}</strong><small>${escapeHtml([`${next.period}限 ${time.start}`, next.room ? `${next.room}教室` : "", lessonTeacherLabel([next])].filter(Boolean).join(" · "))}</small></div>`;
  }

  function progressBlock(snapshot, preferences, classIds = null) {
    const reports = array(snapshot.reports).filter((report) => (!classIds || classIds.has(String(report.classId))) && isCompletionCourseIncluded(report, preferences) && !isNotRequired(report, preferences) && !isDigestDeferred(report, snapshot));
    const done = reports.filter((report) => isPortalDone(report) || isManualComplete(report, preferences) || isDigestAutoComplete(report, snapshot)).length;
    const rate = reports.length ? Math.round(done / reports.length * 100) : 0;
    const pending = reports.filter((report) => isEffectivelyPending(report, snapshot, preferences)).length;
    const allCourseIds = new Set(array(snapshot.courses).map((course) => String(course.classId)).filter(Boolean));
    const availableCourseIds = classIds || allCourseIds;
    const selectedCourseIds = [...availableCourseIds].filter((classId) => isCompletionCourseIncluded({ classId }, preferences));
    return `<div class="studylog-context-feature"><span>${classIds ? "今日の科目の整理率" : "課題の整理率"}</span><strong>${rate}%</strong><small>${done}/${reports.length}件 · 未完了${pending}件${selectedCourseIds.length < availableCourseIds.size ? ` · 対象${selectedCourseIds.length}/${availableCourseIds.size}科目` : ""}</small></div>`;
  }

  function courseBlock(course, snapshot) {
    if (!course) return `<p class="studylog-context-empty">この科目の収集データがありません。</p>`;
    const margin = absenceMargin(course);
    const rate = Math.round(attendanceRate(course) * 100);
    const archived = isArchived(course, snapshot);
    return `<div class="studylog-context-metrics"><div><span>出席扱い率</span><strong>${rate}%</strong></div><div><span>欠席余裕</span><strong>${margin ?? "—"}回</strong></div><div><span>状態</span><strong>${archived ? "終了" : "実施中"}</strong></div></div>`;
  }

  function sceneContent(scene, snapshot, preferences) {
    const context = readClassContext();
    const course = courseMap(snapshot).get(String(context.classId));
    const allPending = portalPendingReports(snapshot, preferences);
    const coursePending = portalPendingReports(snapshot, preferences, { classId: context.classId });
    const otherCoursePending = coursePending.filter((report) => String(report.directoryId || "") !== String(context.directoryId || ""));
    const today = todayCourseBlocks(snapshot);
    const todayClassIds = new Set(today.map((slot) => String(slot.classId)));
    const todayPending = allPending.filter((report) => todayClassIds.has(String(report.classId)));
    if (!snapshot.collectedAt) return `<p class="studylog-context-empty">まだ収集していません。「取得して保存」を押してください。</p>`;
    if (scene === "top") return `${nextCourseBlock(snapshot, { todayOnly: true })}${today.length ? `<h3>今日の授業</h3><div class="studylog-context-list">${today.slice(0, 4).map((slot) => timetableCourseLine(slot, snapshot)).join("")}</div>` : ""}${todayPending.length ? `<h3>次に確認する候補</h3>${taskRows(todayPending, snapshot, preferences, { showChecked: false })}` : ""}`;
    if (scene === "schedule") return `${nextCourseBlock(snapshot)}${today.length ? `<h3>今日の授業</h3><div class="studylog-context-list">${today.map((slot) => timetableCourseLine(slot, snapshot, { showTime: true })).join("")}</div>` : ""}`;
    if (scene === "mypage") return `${progressBlock(snapshot, preferences)}<h3>スタログ上の未完了</h3>${taskRows(allPending, snapshot, preferences, { limit: 5 })}`;
    if (scene === "class") return `${courseBlock(course, snapshot)}<h3>この科目の未整理</h3>${taskRows(coursePending, snapshot, preferences)}<button class="studylog-context-wide" type="button" data-action="dashboard" data-view="courses">科目カルテを開く</button>`;
    if (scene === "directory") return `<h3>同じ授業のほかの回</h3>${taskRows(otherCoursePending, snapshot, preferences)}<button class="studylog-context-wide" type="button" data-action="dashboard" data-view="courses">科目カルテを開く</button>`;
    return `${nextCourseBlock(snapshot)}${progressBlock(snapshot, preferences)}`;
  }

  function sceneTitle(scene) {
    return ({ top: "今日のブリーフ", schedule: "時間割", mypage: "課題状況", class: "科目の状況", directory: "この授業回", other: "学習状況" })[scene] || "学習状況";
  }

  const quizTrace = [];
  const QUIZ_TEXT_IDLE_SAVE_DELAY_MS = 30000;
  let quizTraceRecording = true;
  let quizAutoSaveTimer;
  let quizAutoSaveInFlight = false;
  let quizAutoSaveQueued = false;
  let quizAutoSaveRequestId = "";
  let quizAutoSaveTimeout;
  let quizAutoSaveEnabled = true;
  const quizAutoSaveWaiters = [];

  function resolveQuizAutoSaveWaiters(result) {
    while (quizAutoSaveWaiters.length) quizAutoSaveWaiters.shift()(result);
  }

  function setQuizAutoSaveEnabled(enabled) {
    quizAutoSaveEnabled = Boolean(enabled);
    if (!quizAutoSaveEnabled) {
      clearTimeout(quizAutoSaveTimer);
      quizAutoSaveTimer = undefined;
      quizAutoSaveQueued = false;
      resolveQuizAutoSaveWaiters({ ok: false, skippedByDisabled: true });
    }
  }

  function isQuizAnswerControl(target) {
    return target instanceof HTMLElement
      && /^answers\[/.test(String(target.getAttribute("name") || ""))
      && target.getAttribute("type") !== "file";
  }

  function startQuizAutoSave() {
    quizAutoSaveTimer = undefined;
    if (!quizAutoSaveEnabled || !isQuizScreen() || !quizAutoSaveQueued || quizAutoSaveInFlight) return;
    quizAutoSaveQueued = false;
    quizAutoSaveInFlight = true;
    quizAutoSaveRequestId = `autosave-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    window.dispatchEvent(new CustomEvent("studylog-bridge:quiz-save-request", { detail: { requestId: quizAutoSaveRequestId } }));
    clearTimeout(quizAutoSaveTimeout);
    quizAutoSaveTimeout = window.setTimeout(() => {
      quizAutoSaveInFlight = false;
      quizAutoSaveRequestId = "";
      if (quizAutoSaveQueued) scheduleQuizAutoSave(quizAutoSaveWaiters.length ? 20 : 250);
      else resolveQuizAutoSaveWaiters({ ok: false, error: "保存要求がタイムアウトしました。" });
    }, 12000);
  }

  function scheduleQuizAutoSave(delay = 800) {
    if (!quizAutoSaveEnabled || !isQuizScreen()) return;
    quizAutoSaveQueued = true;
    clearTimeout(quizAutoSaveTimer);
    quizAutoSaveTimer = window.setTimeout(startQuizAutoSave, delay);
  }

  function waitForPageHook(timeoutMs = 5000) {
    if (document.documentElement?.dataset.studylogBridgeHookReady === "1") return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = (ready) => {
        window.clearTimeout(timer);
        window.removeEventListener("studylog-bridge:page-hook-ready", onReady);
        resolve(ready);
      };
      const onReady = () => done(true);
      const timer = window.setTimeout(() => done(document.documentElement?.dataset.studylogBridgeHookReady === "1"), timeoutMs);
      window.addEventListener("studylog-bridge:page-hook-ready", onReady, { once: true });
    });
  }

  async function saveQuizNow() {
    if (!isQuizScreen()) return { ok: false, error: "クイズ画面ではありません。" };
    if (!quizAutoSaveEnabled) return { ok: false, skippedByDisabled: true };
    const form = [...document.forms].find((candidate) =>
      candidate.querySelector('[name="quiz_id"]')
      && candidate.querySelector('[name="content_id"]')
      && candidate.querySelector('[name="page_number"]')
      && candidate.querySelector('[name^="question_ids["]'));
    if (!form) return { ok: false, skippedByNoForm: true };
    if (form.querySelector('input[type="file"]')) {
      return { ok: false, skippedByFile: true };
    }
    const ready = await waitForPageHook();
    if (!ready) return { ok: false, error: "保存機能の準備が完了しませんでした。" };
    if (!quizAutoSaveEnabled) return { ok: false, skippedByDisabled: true };
    return new Promise((resolve) => {
      quizAutoSaveWaiters.push(resolve);
      quizAutoSaveQueued = true;
      clearTimeout(quizAutoSaveTimer);
      quizAutoSaveTimer = undefined;
      if (!quizAutoSaveInFlight) startQuizAutoSave();
    });
  }

  globalThis.StudylogQuizAutoSave = { saveNow: saveQuizNow, setEnabled: setQuizAutoSaveEnabled, isEnabled: () => quizAutoSaveEnabled };

  function persistQuizTrace() {
    try {
      sessionStorage.setItem(QUIZ_TRACE_SESSION_KEY, JSON.stringify(quizTrace));
    } catch {
      // セッション領域が使えない環境では、そのページを開いている間だけ保持する。
    }
  }

  function safeTraceUrl(value) {
    try {
      const url = new URL(String(value || ""), location.href);
      const queryKeys = [...new Set(url.searchParams.keys())];
      return `${url.origin === location.origin ? "" : url.origin}${url.pathname}${queryKeys.length ? `?${queryKeys.map(encodeURIComponent).join("&")}` : ""}`;
    } catch {
      return "(URLを取得できません)";
    }
  }

  function normalizeTrace(detail) {
    const parsedAt = new Date(detail?.at || Date.now());
    const entry = {
      at: Number.isNaN(parsedAt.valueOf()) ? new Date().toISOString() : parsedAt.toISOString(),
      elapsedMs: Number(detail?.elapsedMs) || Math.round(performance.now()),
      phase: String(detail?.phase || "signal").slice(0, 20),
      transport: String(detail?.transport || "ui").slice(0, 20)
    };
    if (detail?.requestId) entry.requestId = String(detail.requestId).slice(0, 40);
    if (detail?.method) entry.method = String(detail.method).slice(0, 12).toUpperCase();
    if (detail?.url) entry.url = safeTraceUrl(detail.url);
    if (detail?.signal) entry.signal = String(detail.signal).slice(0, 60);
    if (detail?.control) entry.control = String(detail.control).slice(0, 120);
    if (detail?.status !== undefined) entry.status = String(detail.status).slice(0, 20);
    if (detail?.failed) entry.failed = true;
    entry.fields = array(detail?.fields).map((field) => String(field).slice(0, 80)).filter(Boolean).slice(0, 40);
    entry.hints = Object.fromEntries(Object.entries(detail?.hints || {})
      .filter(([key]) => ["action", "back", "timeover", "select_page_number_flg", "page_number", "prev_page_number"].includes(key))
      .map(([key, value]) => [key, String(value).slice(0, 100)]));
    if (detail?.source) entry.source = String(detail.source).slice(0, 600);
    return entry;
  }

  function isSaveCandidate(entry) {
    const haystack = [entry.signal, entry.control, entry.url, ...entry.fields].join(" ");
    return entry.phase !== "response" && /save|pause|suspend|interrupt|answer|response|quiz|submit|finish|complete|中断|保存|一時|解答|回答|提出|終了/i.test(haystack);
  }

  function traceSummary(entry) {
    if (entry.transport === "ui") return entry.control ? `${entry.signal}: ${entry.control}` : entry.signal;
    if (entry.transport === "form") return `${entry.signal}: ${entry.method} ${entry.url}`;
    if (entry.phase === "response") return `${entry.transport} 応答 ${entry.status}: ${entry.url}`;
    return `${entry.transport} ${entry.method}: ${entry.url}`;
  }

  function renderQuizTrace() {
    const root = document.getElementById(QUIZ_INSPECTOR_ROOT_ID);
    if (!root) return;
    const list = root.querySelector("#studylog-quiz-trace-list");
    const visible = quizTrace.slice(-80).reverse();
    list.innerHTML = visible.map((entry) => `
      <li data-candidate="${isSaveCandidate(entry)}">
        <time>${escapeHtml(new Date(entry.at).toLocaleTimeString("ja-JP", { hour12: false, ...JAPAN_TIME }))}</time>
        <div><strong>${escapeHtml(traceSummary(entry))}</strong>${entry.fields.length ? `<small>フィールド: ${escapeHtml(entry.fields.join(", "))}</small>` : ""}${Object.keys(entry.hints).length ? `<small>制御値: ${escapeHtml(Object.entries(entry.hints).map(([key, value]) => `${key}=${value}`).join(", "))}</small>` : ""}${entry.source ? `<small>呼出元: ${escapeHtml(entry.source)}</small>` : ""}</div>
        ${isSaveCandidate(entry) ? "<span>候補</span>" : ""}
      </li>`).join("") || '<li class="studylog-quiz-trace-empty">まだイベントはありません。</li>';
    root.querySelector("#studylog-quiz-trace-count").textContent = `${quizTrace.length}件`;
    root.querySelector('[data-quiz-action="record"]').textContent = quizTraceRecording ? "記録を停止" : "記録を再開";
    root.querySelector("#studylog-quiz-trace-state").textContent = quizTraceRecording ? "記録中" : "停止中";
  }

  function recordQuizTrace(detail) {
    if (!quizTraceRecording || !isQuizScreen()) return;
    quizTrace.push(normalizeTrace(detail));
    if (quizTrace.length > QUIZ_TRACE_LIMIT) quizTrace.splice(0, quizTrace.length - QUIZ_TRACE_LIMIT);
    persistQuizTrace();
    renderQuizTrace();
  }

  function controlMetadata(target) {
    const control = target?.closest?.("button, input[type='button'], input[type='submit'], a, [role='button']");
    if (!control || control.closest(`#${QUIZ_INSPECTOR_ROOT_ID}`)) return null;
    const type = control.getAttribute("type") || control.tagName.toLowerCase();
    const id = control.id ? `#${control.id}` : "";
    const name = control.getAttribute("name") ? `[name=${control.getAttribute("name")}]` : "";
    const action = control.getAttribute("data-action") ? `[action=${control.getAttribute("data-action")}]` : "";
    const visibleText = text(control);
    const label = /中断|保存|一時|次へ|前へ|戻る|確認|提出|終了|再開/.test(visibleText) ? `「${visibleText.slice(0, 40)}」` : "";
    return `${control.tagName.toLowerCase()}${id}${name}${action}[type=${type}]${label}`;
  }

  function installQuizInspector() {
    if (!isQuizScreen() || document.getElementById(QUIZ_INSPECTOR_ROOT_ID)) return;
    const root = document.createElement("div");
    root.id = QUIZ_INSPECTOR_ROOT_ID;
    root.innerHTML = `
      <section id="studylog-quiz-inspector-panel" data-open="true" aria-live="polite">
        <header><div><span>STUDYLOG-LAB</span><h2>クイズ保存調査</h2></div><button type="button" data-quiz-action="toggle" aria-label="折りたたむ">×</button></header>
        <p class="studylog-quiz-inspector-note">解答内容は採取せず、操作と通信のメタデータだけをタブ内に記録します。</p>
        <div class="studylog-quiz-inspector-status"><strong id="studylog-quiz-trace-state">記録中</strong><span id="studylog-quiz-trace-count">0件</span></div>
        <ol id="studylog-quiz-trace-list"></ol>
        <footer>
          <button class="studylog-quiz-save-experiment" type="button" data-quiz-action="save">このページを保存</button>
          <button type="button" data-quiz-action="record">記録を停止</button>
          <button type="button" data-quiz-action="clear">消去</button>
          <button type="button" data-quiz-action="copy">匿名ログをコピー</button>
        </footer>
        <p id="studylog-quiz-inspector-message">「候補」は保存に関係しそうな操作・通信です。</p>
      </section>
      <button id="studylog-quiz-inspector-toggle" type="button" data-quiz-action="toggle"><span>◎</span><span>保存調査</span></button>`;
    document.documentElement.append(root);
    root.addEventListener("click", async (event) => {
      const action = event.target.closest("[data-quiz-action]")?.dataset.quizAction;
      if (!action) return;
      const panel = root.querySelector("#studylog-quiz-inspector-panel");
      const message = root.querySelector("#studylog-quiz-inspector-message");
      if (action === "toggle") {
        panel.dataset.open = panel.dataset.open === "true" ? "false" : "true";
        return;
      }
      if (action === "record") {
        quizTraceRecording = !quizTraceRecording;
        renderQuizTrace();
        return;
      }
      if (action === "save") {
        const button = event.target.closest("button");
        const requestId = `save-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        button.disabled = true;
        button.dataset.requestId = requestId;
        message.textContent = "現在ページの保存要求を送信しています…";
        window.dispatchEvent(new CustomEvent("studylog-bridge:quiz-save-request", { detail: { requestId } }));
        window.setTimeout(() => {
          if (button.dataset.requestId !== requestId) return;
          button.disabled = false;
          delete button.dataset.requestId;
          message.textContent = "保存要求がタイムアウトしました。ログを確認してください。";
        }, 10000);
        return;
      }
      if (action === "clear") {
        quizTrace.splice(0);
        persistQuizTrace();
        renderQuizTrace();
        message.textContent = "ログを消去しました。";
        return;
      }
      if (action === "copy") {
        const payload = JSON.stringify({
          schemaVersion: 1,
          page: safeTraceUrl(location.href),
          copiedAt: new Date().toISOString(),
          entries: quizTrace
        }, null, 2);
        try {
          await navigator.clipboard.writeText(payload);
          message.textContent = "匿名ログをクリップボードへコピーしました。";
        } catch {
          message.textContent = "コピーできませんでした。ブラウザの権限を確認してください。";
        }
      }
    });
    renderQuizTrace();
  }

  function dashboardView(scene) {
    if (scene === "mypage") return "tasks";
    if (scene === "class" || scene === "directory") return "courses";
    return "home";
  }

  async function updateTaskDisposition(key, disposition) {
    const preferences = await readPreferences();
    const completed = new Set(array(preferences.manualCompleted));
    const notRequired = new Set(array(preferences.notRequired));
    if (disposition === "manual") {
      if (completed.has(key)) completed.delete(key);
      else {
        completed.add(key);
        notRequired.delete(key);
      }
    }
    if (disposition === "not-required") {
      // ダッシュボードの一括の確認で、自分で解除した項目を聞き直さない。
      const excluded = new Set(array(preferences.notRequiredExcluded));
      if (notRequired.has(key)) {
        notRequired.delete(key);
        excluded.add(key);
      } else {
        notRequired.add(key);
        completed.delete(key);
        excluded.delete(key);
      }
      preferences.notRequiredExcluded = [...excluded];
    }
    preferences.manualCompleted = [...completed];
    preferences.notRequired = [...notRequired];
    await savePreferences(preferences);
    const snapshot = await readSnapshot();
    await renderCompanion(document.getElementById(ROOT_ID), snapshot, preferences);
  }

  function inlineReportHost(root, report) {
    const wanted = normalize(report.title);
    if (!wanted) return null;
    const direct = [...root.querySelectorAll("a, button, strong, [data-title], [title]")]
      .find((element) => normalize(text(element)) === wanted || normalize(element.getAttribute?.("title")) === wanted);
    if (direct) return direct.closest("td, li, .content-row, .class-content") || direct.parentElement;
    return [...root.querySelectorAll("td, li")]
      .filter((element) => normalize(text(element)).includes(wanted))
      .sort((left, right) => text(left).length - text(right).length)[0] || null;
  }

  function inlineTaskMarkup(report, snapshot, preferences) {
    const key = reportKey(report);
    const manual = isManualComplete(report, preferences);
    const notRequired = isNotRequired(report, preferences);
    const portalDone = isPortalDone(report);
    const digestDone = isDigestAutoComplete(report, snapshot);
    const deferred = isDigestDeferred(report, snapshot);
    const locked = portalDone || digestDone || deferred || notRequired;
    // 手動完了にしても「対応不要の可能性」の場所は残し（見えなくするだけ）、右の「対応不要」ボタンを横に動かさない。
    const possibleMatch = !notRequired && !portalDone ? notRequiredMatch(report, snapshot, preferences) : null;
    const possible = !manual ? possibleMatch : null;
    const checkLabel = portalDone ? "スタログ上で完了" : manual ? "手動完了を解除" : notRequired ? "対応不要のため完了操作はできません" : "手動完了にする";
    const stateLabel = portalDone ? "完了" : manual ? "手動完了" : notRequired ? "対応不要" : "未完了";
    return `<button class="studylog-inline-check${manual ? " is-manual" : portalDone ? " is-portal-done" : ""}" type="button" data-inline-manual="${escapeHtml(key)}" aria-pressed="${manual || portalDone}" title="${checkLabel}"${locked && !manual ? " disabled" : ""}>✓</button><span class="studylog-inline-state" data-state="${portalDone ? "done" : manual ? "manual" : notRequired ? "not-required" : "pending"}">${stateLabel}</span>${possibleMatch ? `<span class="studylog-inline-possible"${possible ? ` title="${escapeHtml(possible.reason)}"` : ' data-placeholder aria-hidden="true"'}>対応不要の可能性</span>` : ""}${!portalDone && !digestDone && !deferred ? `<button class="studylog-inline-not-required${notRequired ? " is-active" : ""}" type="button" data-inline-not-required="${escapeHtml(key)}">${notRequired ? "対応不要を解除" : "対応不要"}</button>` : ""}`;
  }

  function renderInlineTaskControls(snapshot, preferences) {
    const root = document.querySelector("#div-class-contents");
    const context = readClassContext();
    if (!root || !context.classId || !context.directoryId) return;
    array(snapshot.reports)
      .filter((report) => String(report.classId) === String(context.classId) && String(report.directoryId) === String(context.directoryId))
      .forEach((report) => {
        const key = reportKey(report);
        const markup = inlineTaskMarkup(report, snapshot, preferences);
        let controls = [...root.querySelectorAll(".studylog-inline-task-control")].find((item) => item.dataset.inlineTaskKey === key);
        if (!controls) {
          const host = inlineReportHost(root, report);
          if (!host) return;
          controls = document.createElement("span");
          controls.className = "studylog-inline-task-control";
          controls.dataset.inlineTaskKey = key;
          host.append(controls);
        }
        if (controls.innerHTML !== markup) controls.innerHTML = markup;
      });
  }

  async function renderCompanion(root, suppliedSnapshot, suppliedPreferences) {
    if (!root || isQuizScreen()) return;
    const [snapshot, preferences] = suppliedSnapshot && suppliedPreferences
      ? [suppliedSnapshot, suppliedPreferences]
      : await Promise.all([readSnapshot(), readPreferences()]);
    updatePortalScheduleMemoVisibility(preferences);
    const scene = pageScene();
    renderCalendarCourseShortcut(root, snapshot);
    const navigation = courseNavigationContext(snapshot);
    renderCourseRoomBanner(navigation, adjacentCourseFromCurrentPage(snapshot, 1, navigation));
    root.querySelector("#studylog-course-navigation").hidden = !navigation;
    const currentRoom = root.querySelector("#studylog-current-course-room");
    updateCourseNavigationMarkup(currentRoom, navigation ? currentLessonRoomMarkup(navigation) : "");
    currentRoom.hidden = !currentRoom.innerHTML;
    const dateControl = root.querySelector("#studylog-course-navigation-choice");
    const dateSelector = root.querySelector("#studylog-course-navigation-date");
    dateControl.hidden = !navigation || navigation.dates.length < 2;
    updateCourseNavigationMarkup(dateSelector, '<option value="">日付を選択</option>' + (navigation?.dates || []).map((date) => `<option value="${escapeHtml(date)}">${escapeHtml(formatContextDate(date))}</option>`).join(""));
    dateSelector.dataset.context = navigation?.contextKey || "";
    dateSelector.value = navigation?.date || "";
    let hasCourseLink = false;
    for (const [direction, offset] of [["previous", -1], ["next", 1]]) {
      const course = adjacentCourseFromCurrentPage(snapshot, offset, navigation);
      hasCourseLink ||= Boolean(course);
      const shortcut = root.querySelector(`#studylog-${direction}-course`);
      shortcut.hidden = !course;
      if (course) {
        shortcut.href = course.href;
        shortcut.dataset.studylogLessonDate = course.date;
        shortcut.dataset.studylogLessonPeriod = String(course.period || "");
        shortcut.setAttribute("aria-label", [course.label, course.roomLabel, course.teacherLabel].filter(Boolean).join(" · "));
        shortcut.title = course.label;
        const arrow = offset < 0 ? "M19 12H5m7-7-7 7 7 7" : "M5 12h14m-7-7 7 7-7 7";
        updateCourseNavigationMarkup(shortcut, `<svg class="studylog-course-shortcut-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${arrow}"/></svg><div class="studylog-course-shortcut-content"><small class="studylog-course-shortcut-date">${escapeHtml(course.scheduleLabel)}</small><strong class="studylog-course-shortcut-name">${escapeHtml(course.name)}</strong><div class="studylog-course-shortcut-meta">${course.roomLabel ? `<strong class="studylog-course-shortcut-room">${escapeHtml(course.roomLabel)}</strong>` : ""}${course.teacherLabel ? `<small class="studylog-course-teacher">${escapeHtml(course.teacherLabel)}</small>` : ""}${course.movement ? `<small>${escapeHtml(course.movement)}</small>` : ""}</div></div>`);
      } else {
        shortcut.removeAttribute("href");
        delete shortcut.dataset.studylogLessonDate;
        delete shortcut.dataset.studylogLessonPeriod;
        shortcut.removeAttribute("aria-label");
        shortcut.removeAttribute("title");
        updateCourseNavigationMarkup(shortcut, "");
      }
    }
    const navigationStatus = root.querySelector("#studylog-course-navigation-status");
    navigationStatus.hidden = !navigation || hasCourseLink;
    navigationStatus.textContent = !navigation ? "" : !navigation.dates.length
      ? "この科目の時間割が未取得です。トップで該当する日の時間割を表示してください。"
      : !navigation.date ? "この科目は複数日にあります。前後に移動する日付を選んでください。"
      : "保存済み時間割に前後の授業がないか、この授業回を特定できません。該当する日の時間割を確認してください。";
    root.querySelector("#studylog-bridge-toggle").title = `STUDYLOG-LABメニュー · ${compactLabel(scene, snapshot, preferences)}`;
    // 同じ内容なら作り直さない（押している最中のボタンが差し替わってクリックが消えたり、一瞬高さが変わったりしないように）。
    updateCourseNavigationMarkup(root.querySelector("#studylog-context-body"), sceneContent(scene, snapshot, preferences));
    root.querySelector("#studylog-context-title").textContent = sceneTitle(scene);
    root.querySelector('[data-action="dashboard"][data-footer]').dataset.view = dashboardView(scene);
    const updated = snapshot.collectedAt ? new Date(snapshot.collectedAt).toLocaleString("ja-JP", JAPAN_TIME) : "未取得";
    if (!collectingPastCourses) root.querySelector("#studylog-bridge-status").textContent = `最終取得: ${updated}`;
    markUnitExamTimetable(snapshot);
    globalThis.StudylogBulkDownload?.render(snapshot, {
      context: pageKind() === "class" ? readClassContext() : {},
      columns: (() => {
        const table = document.querySelector(".top-timetable-table-td")?.closest("table");
        return table ? [...readTimetableDates(table, tableGrid(table), timetableStartDate(snapshot)).values()] : [];
      })(),
      slots: document.querySelector(".top-timetable-table-td") ? readNormalizedTimetable(timetableStartDate(snapshot)) : [],
      academicYear: currentPageAcademicYear(),
      fetchDirectories: fetchCourseDirectories,
      fetchDates: fetchLessonDates,
      fetchCourseLessons: async (classId, academicYear, signal) => {
        const pair = await fetchCourseLessonsPair(classId, academicYear, signal);
        const latest = await readSnapshot().catch(() => null);
        if (latest) {
          latest.directories = mergeBy(array(latest.directories), pair.directories.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
          if (pair.schedule) storeLessonSchedule(latest, academicYear, classId, pair.schedule);
          await saveSnapshot(latest).catch(() => {});
          return {
            directories: array(latest.directories).filter((item) => String(item.classId) === String(classId) && (!item.academicYear || Number(item.academicYear) === Number(academicYear))),
            scheduleError: pair.scheduleError
          };
        }
        return { directories: pair.directories, scheduleError: pair.scheduleError };
      },
      fetchMaterials: (classId, directoryId, signal) => fetchAjaxHtml("glexa_ajax_class_content_list", { class_id: classId, directory_id: directoryId, view_type: "1" }, signal),
      courseName: (classId) => courseName(snapshot, classId)
    });
    // 授業ページのメモボタンは配布物ボタンの右に置くため、配布物ボタンの後に描画する。
    await renderQuickMemoButtons(snapshot);
    renderInlineTaskControls(snapshot, preferences);
    root.dataset.ready = "true";
  }

  let automaticCollectionPromise;
  let collectingPastCourses = false;
  let automaticCollectionRetryAt = 0;
  let forcedReportRefreshQueued = false;
  let statusRefreshTimer;

  function automaticCollectionAllowed() {
    return !isQuizScreen() && location.hostname === "portal.iwasaki.ac.jp" && document.visibilityState !== "hidden";
  }

  function pendingCountForYear(snapshot, academicYear, fallbackYear) {
    return itemsForYear(snapshot?.reports, academicYear, fallbackYear)
      .filter((report) => /未完了|未提出|未回答|未受験|未実施/.test(report?.status || ""))
      .length;
  }

  function orderedClassIds(snapshot, academicYear, fallbackYear) {
    const currentClassId = readClassContext().classId;
    const currentCourse = array(snapshot?.courses).find((course) => String(course.classId) === String(currentClassId));
    return [...new Set([
      !currentCourse || yearOf(currentCourse, fallbackYear) === Number(academicYear) ? currentClassId : undefined,
      ...itemsForYear(snapshot?.courses, academicYear, fallbackYear).map((course) => course.classId),
      ...itemsForYear(snapshot?.reports, academicYear, fallbackYear).map((report) => report.classId)
    ].filter(Boolean))];
  }

  async function automaticCollectionDue(forceReports = false) {
    const stored = await chrome.storage.local.get([STORAGE_KEY, AUTO_COLLECT_STATE_KEY]);
    const snapshot = stored[STORAGE_KEY] || await readSnapshot();
    const state = { ...(stored[AUTO_COLLECT_STATE_KEY] || {}), years: stored[AUTO_COLLECT_STATE_KEY]?.years || {} };
    const startedAt = Date.parse(state.startedAt || "") || 0;
    const completedAt = Date.parse(state.completedAt || "") || 0;
    if (startedAt > completedAt && Date.now() - startedAt < AUTO_COLLECT_RETRY_MS) return null;
    const previousYear = Number(snapshot.academicYear || currentPageAcademicYear());
    const academicYear = currentPageAcademicYear();
    const storedYearState = state.years[academicYear] || {};
    const legacyCollectedAt = Number(academicYear) === previousYear ? snapshot.collectedAt : undefined;
    const yearState = {
      ...storedYearState,
      reportStatusCollectedAt: storedYearState.reportStatusCollectedAt || snapshot.freshnessByYear?.[academicYear]?.reportStatusCollectedAt || legacyCollectedAt,
      subjectStatusCollectedAt: storedYearState.subjectStatusCollectedAt || snapshot.freshnessByYear?.[academicYear]?.subjectStatusCollectedAt || legacyCollectedAt,
      directoriesByClass: storedYearState.directoriesByClass || Object.fromEntries(orderedClassIds(snapshot, academicYear, previousYear).map((classId) => [classId, snapshot.lessonListCollectedAt || legacyCollectedAt]).filter(([, value]) => value))
    };
    const classIds = orderedClassIds(snapshot, academicYear, previousYear);
    const plan = StudylogAutoSyncRules.plan({
      academicYear,
      pendingCount: pendingCountForYear(snapshot, academicYear, previousYear),
      classIds,
      yearState,
      forceReports
    });
    return plan.hasWork ? { snapshot, state, yearState, previousYear, academicYear, plan } : null;
  }

  async function acquireAutomaticCollectionLease(leaseMs = AUTO_COLLECT_RETRY_MS) {
    try {
      const response = await chrome.runtime.sendMessage({ type: "studylog-bridge:auto-collection-acquire", leaseMs });
      if (response && typeof response.granted === "boolean") return response;
    } catch {
      // テスト環境や旧バックグラウンドでは、このタブ内の排他制御だけを使う。
    }
    return { granted: true, leaseId: `local-${Date.now()}` };
  }

  function releaseAutomaticCollectionLease(leaseId) {
    if (!leaseId || String(leaseId).startsWith("local-")) return;
    const result = chrome.runtime.sendMessage({ type: "studylog-bridge:auto-collection-release", leaseId });
    result?.catch?.(() => {});
  }

  async function collectAutomatically(context) {
    const { snapshot, state, yearState, previousYear, academicYear, plan } = context;
    const changes = {};
    const errors = [];
    let succeeded = false;
    state.startedAt = new Date().toISOString();
    stampLegacyAcademicYear(snapshot, previousYear);

    if (plan.reportsDue) {
      try {
        const collectedAt = new Date().toISOString();
        const reports = parseReportStatus(await fetchText("/portal/lmsinc/myReportStatus.php"));
        // 一覧を読めなかった応答（ログイン切れ等）で保存済みの課題を消さない。
        if (!reports.length && itemsForYear(snapshot.reports, academicYear, previousYear).length) throw new Error("課題一覧を読み取れませんでした");
        snapshot.reports = replaceYearItems(snapshot.reports, reports, academicYear, previousYear, (item) => `${item.academicYear}:${reportKey(item)}`, reportKey);
        yearState.reportStatusCollectedAt = collectedAt;
        changes.reportStatusCollectedAt = collectedAt;
        sessionStorage.removeItem(STATUS_REFRESH_SESSION_KEY);
        succeeded = true;
      } catch (error) { errors.push(error); }
    }

    if (plan.subjectsDue) {
      try {
        const collectedAt = new Date().toISOString();
        const courses = parseSubjectStatus(await fetchText("/portal/lmsinc/mySubjectStatus.php"));
        if (!courses.length) throw new Error("科目一覧を読み取れませんでした");
        snapshot.courses = mergeBy(array(snapshot.courses), courses.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}`);
        yearState.subjectStatusCollectedAt = collectedAt;
        changes.subjectStatusCollectedAt = collectedAt;
        succeeded = true;
      } catch (error) { errors.push(error); }
    }

    if (plan.directoryClassId) {
      try {
        const collectedAt = new Date().toISOString();
        const pair = await fetchCourseLessonsPair(plan.directoryClassId, academicYear);
        snapshot.directories = mergeBy(snapshot.directories, pair.directories.map((item) => ({ ...item, academicYear })), (item) => `${item.academicYear}:${item.classId}:${item.directoryId}`);
        if (pair.schedule) storeLessonSchedule(snapshot, academicYear, plan.directoryClassId, pair.schedule);
        yearState.directoriesByClass = { ...(yearState.directoriesByClass || {}), [plan.directoryClassId]: collectedAt };
        changes.lastDirectoryCollectedAt = collectedAt;
        changes.lastDirectoryClassId = plan.directoryClassId;
        succeeded = true;
      } catch (error) { errors.push(error); }
    }

    if (succeeded) {
      const completedAt = new Date().toISOString();
      snapshot.schemaVersion = 1;
      snapshot.academicYear = academicYear;
      snapshot.sourceOrigin = location.origin;
      snapshot.collectedAt = completedAt;
      mergeCurrentPage(snapshot);
      StudylogDateRules.reconcileSnapshot(snapshot);
      markSnapshotFreshness(snapshot, academicYear, changes);
      state.years[academicYear] = yearState;
      state.completedAt = completedAt;
      if (errors.length) state.lastError = errors[0].message;
      else delete state.lastError;
      await chrome.storage.local.set({ [STORAGE_KEY]: snapshot, [AUTO_COLLECT_STATE_KEY]: state });
      startAttendanceWatchFromTop();
    }
    if (errors.length) throw errors[0];
    return snapshot;
  }

  let reportFeedbackRunner;
  let reportFeedbackProgress = () => {};

  function reportFeedback() {
    reportFeedbackRunner ||= StudylogReportFeedback.createRunner({
      fetchText: (path) => fetchText(path, AbortSignal.timeout(20000)),
      fetchAjaxHtml: (action, params) => fetchAjaxHtml(action, params, AbortSignal.timeout(20000)),
      onProgress: (progress) => reportFeedbackProgress(progress)
    });
    return reportFeedbackRunner;
  }

  async function reportFeedbackDue(snapshot) {
    try {
      return await reportFeedback().hasWork(snapshot || await readSnapshot());
    } catch {
      return false;
    }
  }

  // 返信の確認は自動取得とは別に失敗を扱う。返信が読めなくても、課題一覧の自動取得の再試行は起こさない。
  async function runReportFeedback(root, snapshot) {
    const status = root?.querySelector("#studylog-bridge-status");
    try {
      const current = snapshot || await readSnapshot();
      if (!(await reportFeedback().hasWork(current))) return;
      reportFeedbackProgress = ({ read, planned }) => { if (status) status.textContent = `先生の返信を確認中… ${read}/${planned}件`; };
      const summary = await reportFeedback().runVisit(current);
      if (status) {
        status.textContent = summary.stoppedBy === "logged-out" ? "返信を確認できません。スタログにログインし直してください"
          : summary.changed ? `先生の返信が${summary.changed}件あります。ダッシュボードで確認できます`
            : "先生の返信を確認しました";
      }
    } catch (error) {
      if (status) status.textContent = `返信を確認できませんでした: ${error.message}`;
    }
  }

  async function captureReportResultPage() {
    if (!/^\/lms\/plugin\/report\/result\/\d+/.test(location.pathname)) return;
    try {
      await reportFeedback().captureResultPage(document, location.pathname, await readSnapshot());
    } catch {
      // 表示中のページを保存できなくても、次の自動確認で読み直す。
    }
  }

  async function runAutomaticCollection(options = {}) {
    const forceReports = options?.forceReports === true;
    if (forceReports && automaticCollectionPromise) forcedReportRefreshQueued = true;
    if (!automaticCollectionAllowed() || collectingPastCourses || automaticCollectionPromise || Date.now() < automaticCollectionRetryAt) return automaticCollectionPromise;
    const context = await automaticCollectionDue(forceReports);
    const feedbackDue = await reportFeedbackDue(context?.snapshot);
    if (!context && !feedbackDue) return null;
    const lease = await acquireAutomaticCollectionLease();
    if (!lease.granted) return null;
    const root = document.getElementById(ROOT_ID);
    automaticCollectionPromise = (async () => {
      try {
        let snapshot = null;
        if (context) {
          if (root) root.querySelector("#studylog-bridge-status").textContent = "自動取得中…";
          snapshot = await collectAutomatically(context);
          await renderCompanion(root);
        }
        // 課題一覧を更新したあとで返信を確認する。新しく採点されたものを同じ訪問のうちに読むため。
        await runReportFeedback(root, snapshot);
        return snapshot;
      } catch (error) {
        automaticCollectionRetryAt = Date.now() + AUTO_COLLECT_RETRY_MS;
        window.setTimeout(runAutomaticCollection, AUTO_COLLECT_RETRY_MS);
        if (root) root.querySelector("#studylog-bridge-status").textContent = `自動取得を再試行します: ${error.message}`;
        return null;
      } finally {
        automaticCollectionPromise = null;
        releaseAutomaticCollectionLease(lease.leaseId);
        if (forcedReportRefreshQueued) {
          forcedReportRefreshQueued = false;
          window.setTimeout(() => runAutomaticCollection({ forceReports: true }), STATUS_REFRESH_DELAY_MS);
        }
      }
    })();
    return automaticCollectionPromise;
  }

  function queueStatusRefresh(delay = STATUS_REFRESH_DELAY_MS) {
    try { sessionStorage.setItem(STATUS_REFRESH_SESSION_KEY, String(Date.now())); } catch { /* ページ内タイマーだけで継続する。 */ }
    clearTimeout(statusRefreshTimer);
    statusRefreshTimer = window.setTimeout(() => runAutomaticCollection({ forceReports: true }), delay);
  }

  function refreshStatusImmediatelyAndLater() {
    try { sessionStorage.setItem(STATUS_REFRESH_SESSION_KEY, String(Date.now())); } catch { /* ページ遷移後の再開ができない場合でも、このページでは更新する。 */ }
    clearTimeout(statusRefreshTimer);
    runAutomaticCollection({ forceReports: true });
    statusRefreshTimer = window.setTimeout(() => runAutomaticCollection({ forceReports: true }), STATUS_REFRESH_DELAY_MS);
  }

  function resumePendingStatusRefresh() {
    try {
      const requestedAt = Number(sessionStorage.getItem(STATUS_REFRESH_SESSION_KEY) || 0);
      if (requestedAt && Date.now() - requestedAt < 10 * 60 * 1000) refreshStatusImmediatelyAndLater();
      else sessionStorage.removeItem(STATUS_REFRESH_SESSION_KEY);
    } catch {
      // セッション領域が使えない場合は通常の30分取得で補う。
    }
  }

  async function captureCurrentPageAutomatically() {
    if (isQuizScreen()) return;
    const snapshot = prepareSnapshotForCurrentYear(await readSnapshot());
    mergeCurrentPage(snapshot);
    if (!snapshot.collectedAt) return;
    await saveSnapshot(snapshot);
    await renderCompanion(document.getElementById(ROOT_ID));
  }

  function installUi() {
    if (isQuizScreen() || document.getElementById(ROOT_ID)) return;
    const root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML = `
      <div id="studylog-bridge-panel" aria-live="polite">
        <!-- パネルは画面の下端に付いて上へ伸びる。中身が変わっても押すボタンが動かないよう、ボタンは一番下に置く。 -->
        <div class="studylog-context-head"><div><h2 id="studylog-context-title">学習状況</h2></div><button type="button" data-action="close" aria-label="閉じる">×</button></div>
        <div id="studylog-context-body"></div>
        <div id="studylog-course-navigation" hidden>
          <div id="studylog-current-course-room" class="studylog-course-room-current"></div>
          <p id="studylog-course-navigation-status" hidden></p>
          <label id="studylog-course-navigation-choice" hidden>時間割の日付 <select id="studylog-course-navigation-date"></select></label>
          <a id="studylog-previous-course" class="studylog-course-shortcut" hidden></a>
          <a id="studylog-next-course" class="studylog-course-shortcut" hidden></a>
        </div>
        <p id="studylog-bridge-status" role="status" aria-live="polite"></p>
        <div class="studylog-bridge-actions">
          <button class="studylog-bridge-primary" type="button" data-action="collect">取得して保存</button>
          ${pageKind() === "mypage" ? '<button type="button" data-action="collect-past">昔の科目も取得</button>' : ""}
          <button type="button" data-action="dashboard" data-footer>ダッシュボード</button>
        </div>
      </div>
      <div id="studylog-bridge-launchers">
        <a id="studylog-calendar-course" hidden></a>
        <button id="studylog-bridge-toggle" type="button" aria-label="STUDYLOG-LABメニューを開閉" aria-controls="studylog-bridge-panel" aria-expanded="false"><img class="studylog-context-icon" src="${chrome.runtime.getURL("icons/studylog-lab.svg")}" alt="" aria-hidden="true"></button>
      </div>`;
    document.documentElement.append(root);
    root.querySelector("#studylog-course-navigation-date").addEventListener("change", () => renderCompanion(root));
    root.addEventListener("click", async (event) => {
      const calendarCourse = event.target.closest("#studylog-calendar-course");
      if (calendarCourse) {
        event.preventDefault();
        renderCalendarCourseShortcut(root, await readSnapshot());
        if (!calendarCourse.hasAttribute("href")) return;
        const url = new URL(calendarCourse.href);
        const route = parseClassLink(url.pathname);
        const target = route.directoryId ? null
          : await resolveLessonHref(route.classId, url.searchParams.get("studylogDate"), calendarCourse.dataset.period);
        location.assign(target ? new URL(target, location.origin).href : calendarCourse.href);
        return;
      }
      const action = event.target.closest("[data-action]")?.dataset.action;
      const panel = root.querySelector("#studylog-bridge-panel");
      if (event.target.closest("#studylog-bridge-toggle")) {
        panel.dataset.open = panel.dataset.open === "true" ? "false" : "true";
        root.querySelector("#studylog-bridge-toggle").setAttribute("aria-expanded", panel.dataset.open);
        if (panel.dataset.open === "true") await renderCompanion(root);
        return;
      }
      if (action === "close") {
        panel.dataset.open = "false";
        root.querySelector("#studylog-bridge-toggle").setAttribute("aria-expanded", "false");
        root.querySelector("#studylog-bridge-toggle").focus();
        return;
      }
      if (action === "collect-past") {
        if (collectingPastCourses) return;
        collectingPastCourses = true;
        const buttons = root.querySelectorAll('[data-action="collect"], [data-action="collect-past"]');
        buttons.forEach((button) => { button.disabled = true; });
        const status = root.querySelector("#studylog-bridge-status");
        status.textContent = "過年度の科目を取得中… この画面を開いたままお待ちください。";
        try {
          if (automaticCollectionPromise) await automaticCollectionPromise;
          const result = await collectPastCourses((message) => { status.textContent = message; });
          await renderCompanion(root);
          status.textContent = `${result.count}科目を保存しました。${result.failed ? ` ${result.failed}科目は授業回・日付の取得が一部できませんでした。再度取得すると再試行できます。` : " ダッシュボードの科目カルテで年度ごとに確認できます。"}`;
        } catch (error) { status.textContent = `取得できませんでした: ${error.message}`; }
        finally {
          collectingPastCourses = false;
          buttons.forEach((button) => { button.disabled = false; });
        }
        return;
      }
      if (action === "collect") {
        if (collectingPastCourses) return;
        const button = event.target.closest("button");
        button.disabled = true;
        root.querySelector("#studylog-bridge-status").textContent = "取得中…";
        try {
          // 自動取得は1科目分しか授業回を読まないため、終わるのを待ってから全科目を取得し直す。
          if (automaticCollectionPromise) await automaticCollectionPromise.catch(() => null);
          const snapshot = await collect();
          if (!snapshot) throw new Error("取得を完了できませんでした");
          await renderCompanion(root);
          const report = snapshot.lastCollectReport;
          const missing = [...new Set([...(report?.failedClassIds || []), ...(report?.lessonDateFailedClassIds || [])])];
          if (missing.length) {
            const names = missing.map((classId) => array(snapshot.courses).find((course) => String(course.classId) === String(classId))?.name || classId);
            const status = root.querySelector("#studylog-bridge-status");
            status.textContent += `（${missing.length}科目は一部取得できませんでした）`;
            status.title = `一部取得できなかった科目: ${names.join("、")}`;
          }
        }
        catch (error) { root.querySelector("#studylog-bridge-status").textContent = `取得できませんでした: ${error.message}`; }
        finally { button.disabled = false; }
        return;
      }
      if (action === "dashboard") {
        chrome.runtime.sendMessage({ type: "studylog-bridge:open-dashboard", view: event.target.closest("[data-view]")?.dataset.view || dashboardView(pageScene()) });
        return;
      }
      const holdRows = (button) => {
        const list = button.closest(".studylog-context-list");
        if (list) heldContextTasks = { scene: pageScene(), keys: [...list.querySelectorAll("[data-context-manual]")].map((item) => item.dataset.contextManual) };
      };
      const manual = event.target.closest("[data-context-manual]");
      if (manual) {
        holdRows(manual);
        await updateTaskDisposition(manual.dataset.contextManual, "manual");
        return;
      }
      const notRequired = event.target.closest("[data-context-not-required]");
      if (notRequired) {
        holdRows(notRequired);
        await updateTaskDisposition(notRequired.dataset.contextNotRequired, "not-required");
      }
    });
    renderCompanion(root);
  }

  let pageHookInjected = false;
  function injectPageHook() {
    if (pageHookInjected) return;
    const host = document.documentElement || document.head;
    if (!host) {
      document.addEventListener("readystatechange", injectPageHook, { once: true });
      return;
    }
    pageHookInjected = true;
    const script = document.createElement("script");
    script.src = chrome.runtime.getURL("page-hook.js");
    script.dataset.studylogBridgeHook = "true";
    host.append(script);
    script.remove();
  }

  window.addEventListener("studylog-bridge:quiz-traffic", (event) => recordQuizTrace(event.detail));
  window.addEventListener("studylog-bridge:learning-write", (event) => {
    if (event.detail?.phase === "submitted") {
      refreshStatusImmediatelyAndLater();
      return;
    }
    if (event.detail?.phase === "response" && Number(event.detail?.status) >= 200 && Number(event.detail?.status) < 400) queueStatusRefresh();
  });
  window.addEventListener("studylog-bridge:quiz-save-result", (event) => {
    if (String(event.detail?.requestId || "") === quizAutoSaveRequestId) {
      clearTimeout(quizAutoSaveTimeout);
      quizAutoSaveInFlight = false;
      quizAutoSaveRequestId = "";
      recordQuizTrace({
        phase: "signal",
        transport: "autosave",
        signal: event.detail?.ok ? "saved" : "failed",
        status: event.detail?.status,
        control: event.detail?.pageNumber ? `page=${event.detail.pageNumber}` : undefined
      });
      if (quizAutoSaveQueued) scheduleQuizAutoSave(quizAutoSaveWaiters.length ? 20 : 250);
      else resolveQuizAutoSaveWaiters({
        ok: Boolean(event.detail?.ok),
        status: event.detail?.status,
        pageNumber: event.detail?.pageNumber,
        error: event.detail?.error
      });
      return;
    }
    const root = document.getElementById(QUIZ_INSPECTOR_ROOT_ID);
    const button = root?.querySelector('[data-quiz-action="save"]');
    const message = root?.querySelector("#studylog-quiz-inspector-message");
    if (!button || button.dataset.requestId !== String(event.detail?.requestId || "")) return;
    button.disabled = false;
    delete button.dataset.requestId;
    if (event.detail?.ok) {
      message.textContent = `ページ${event.detail.pageNumber}を保存しました（XHR ${event.detail.status}・フォーム確定済み）。`;
    } else {
      message.textContent = `保存要求に失敗しました: ${event.detail?.error || `HTTP ${event.detail?.status || 0}`}`;
    }
  });
  try {
    const storedQuizTrace = JSON.parse(sessionStorage.getItem(QUIZ_TRACE_SESSION_KEY) || "[]");
    quizTrace.push(...array(storedQuizTrace).slice(-QUIZ_TRACE_LIMIT).map(normalizeTrace));
  } catch {
    // 破損した旧ログは読み込まない。
  }
  injectPageHook();

  window.addEventListener("studylog-bridge:schedule-request", (event) => {
    const startDate = readScheduleStartDate(event.detail?.url);
    if (!startDate) return;
    pendingTimetableRequest = { startDate, requestId: event.detail?.requestId, before: timetableSignature(), completed: false, rendered: false };
  });

  window.addEventListener("studylog-bridge:schedule-response", (event) => {
    if (!pendingTimetableRequest || event.detail?.requestId !== pendingTimetableRequest.requestId) return;
    if (event.detail.status < 200 || event.detail.status >= 300) {
      pendingTimetableRequest = null;
      return;
    }
    pendingTimetableRequest.completed = true;
    window.setTimeout(() => captureCurrentPageAutomatically().catch(() => null), 300);
  });

  window.addEventListener("studylog-bridge:location-change", () => syncPageMode(true));

  let observerTimer;
  let lastContextLocation = "";
  let lastQuizMode;

  function notifyPageMode(quiz) {
    const result = chrome.runtime.sendMessage({ type: "studylog-bridge:page-mode", quiz });
    result?.catch?.(() => {});
  }

  function syncPageMode(forceRender = false) {
    const quiz = isQuizScreen();
    const returnedFromQuiz = lastQuizMode === true && quiz === false;
    if (quiz !== lastQuizMode) {
      notifyPageMode(quiz);
      lastQuizMode = quiz;
    }
    if (quiz) {
      if (globalThis.StudylogQuizSettings) globalThis.StudylogQuizSettings.sync(true);
      else {
        globalThis.StudylogQuizExport?.install();
        globalThis.StudylogQuizImport?.install();
        globalThis.StudylogQuizReview?.sync?.();
      }
      globalThis.StudylogBulkDownload?.clear();
      if (quickMemoEditor) {
        saveQuickMemo(quickMemoEditor);
        quickMemoEditor.dialog.hidden = true;
      }
      clearCourseSidebar();
      document.querySelectorAll(".studylog-memo-button, .studylog-memo-day-bar, #studylog-course-room-banner").forEach((element) => element.remove());
      document.getElementById(ROOT_ID)?.remove();
      if (isQuizDebugMode()) installQuizInspector();
      else document.getElementById(QUIZ_INSPECTOR_ROOT_ID)?.remove();
      lastContextLocation = location.href;
      return;
    }

    if (globalThis.StudylogQuizSettings) globalThis.StudylogQuizSettings.sync(false);
    else {
      globalThis.StudylogQuizExport?.clear();
      globalThis.StudylogQuizImport?.clear();
      globalThis.StudylogQuizReview?.clear?.({ keepCache: false });
    }
    clearTimeout(quizAutoSaveTimer);
    resolveQuizAutoSaveWaiters({ ok: false, error: "クイズ画面を離れました。" });
    arrangeCourseSections();
    if (quickMemoEditor) quickMemoEditor.dialog.hidden = false;
    quizAutoSaveQueued = false;
    document.getElementById(QUIZ_INSPECTOR_ROOT_ID)?.remove();
    const root = document.getElementById(ROOT_ID);
    if (!root) installUi();
    else if (forceRender || lastContextLocation !== location.href) renderCompanion(root);
    if (returnedFromQuiz) refreshStatusImmediatelyAndLater();
    lastContextLocation = location.href;
  }

  const ATTENDANCE_WATCH_STATE_KEY = "studylogAttendanceWatchStateV1";
  const ATTENDANCE_PROBE_LOG_LIMIT = 60;

  function attendanceWatchSettings(preferences) {
    return StudylogAttendanceWatchRules.settings(preferences);
  }

  async function readAttendanceWatchState() {
    const stored = await chrome.storage.local.get(ATTENDANCE_WATCH_STATE_KEY);
    const state = stored[ATTENDANCE_WATCH_STATE_KEY] || {};
    return { ...state, blocks: state.blocks || {}, probes: array(state.probes) };
  }

  async function saveAttendanceWatchState(state) {
    await chrome.storage.local.set({
      [ATTENDANCE_WATCH_STATE_KEY]: {
        blocks: state.blocks,
        probes: array(state.probes).slice(-ATTENDANCE_PROBE_LOG_LIMIT)
      }
    });
  }

  // 検知の調整に使う記録。コード値・氏名・画面本文は残さず、判定結果と署名が変わったかどうかだけを保存する。
  function recordAttendanceProbe(state, entry) {
    state.probes = [...array(state.probes), { at: new Date().toISOString(), ...entry }].slice(-ATTENDANCE_PROBE_LOG_LIMIT);
  }

  const ATTENDANCE_ENTRY_TIMEOUT_MS = 16000;

  function requestAttendanceEntryState(classId) {
    return new Promise((resolve) => {
      const requestId = `entry-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const listener = (event) => {
        if (event.detail?.requestId !== requestId) return;
        window.clearTimeout(timer);
        window.removeEventListener("studylog-bridge:attendance-entry-result", listener);
        resolve(event.detail);
      };
      const timer = window.setTimeout(() => {
        window.removeEventListener("studylog-bridge:attendance-entry-result", listener);
        resolve({ ok: false, error: "応答がありませんでした。" });
      }, ATTENDANCE_ENTRY_TIMEOUT_MS);
      window.addEventListener("studylog-bridge:attendance-entry-result", listener);
      window.dispatchEvent(new CustomEvent("studylog-bridge:attendance-entry-request", { detail: { requestId, classId } }));
    });
  }

  async function probeAttendance(classId, mode) {
    if (mode !== "screen") {
      const reply = await requestAttendanceEntryState(classId);
      if (!reply?.ok) throw new Error(reply?.error || "受付状態を確認できませんでした。");
      return { signature: null, entry: null, isAccepted: reply.isAccepted, screenState: StudylogAttendanceWatchRules.classifyEntry(reply) };
    }
    const html = await fetchText(`/lms/class/${encodeURIComponent(classId)}/`);
    const entry = StudylogAttendanceWatchRules.entryFrom(new DOMParser().parseFromString(html, "text/html"));
    const signature = StudylogAttendanceWatchRules.signature(entry);
    const target = StudylogAttendanceWatchRules.entryUrl(entry, location.origin);
    if (!target) return { signature, entry, screenState: "no-url" };
    return { signature, entry, screenState: StudylogAttendanceWatchRules.classifyScreen(await fetchText(target)) };
  }

  function viewingCourse(classId) {
    return document.visibilityState === "visible"
      && pageKind() === "class"
      && String(readClassContext().classId || "") === String(classId);
  }

  let attendanceWatchTimer;
  let attendanceWatchRunning = false;

  function scheduleAttendanceWatch(delayMs) {
    clearTimeout(attendanceWatchTimer);
    // 下限は暴走防止のためだけに置く。実際の間隔は plan() の判定が決める。
    attendanceWatchTimer = window.setTimeout(runAttendanceWatch, Math.max(Number(delayMs) || 60 * 1000, 5 * 1000));
  }

  async function announceAttendanceOpen(block, snapshot, settings, state) {
    const decision = StudylogAttendanceWatchRules.notification({
      blockState: state.blocks[block.key],
      viewingClass: viewingCourse(block.classId),
      notifyWhileViewing: settings.notifyWhileViewing,
      channels: settings.channels,
      snoozedUntil: settings.snoozedUntil
    });
    if (!decision.notify) return;
    state.blocks[block.key] = { ...state.blocks[block.key], notifiedAt: new Date().toISOString() };
    try {
      await chrome.runtime.sendMessage({
        type: "studylog-bridge:attendance-open",
        channels: [...decision.channels],
        quiet: decision.quiet,
        courseName: courseName(snapshot, block.classId),
        periodLabel: `${block.periods.join("・")}限`,
        url: `${location.origin}/lms/class/${encodeURIComponent(block.classId)}/`,
        slackWebhookUrl: settings.slackWebhookUrl,
        discordWebhookUrl: settings.discordWebhookUrl
      });
    } catch {
      // バックグラウンドへ届かない場合でも、検知そのものは記録済みとして扱う。
    }
  }

  // 本番と同じ経路を、受付中という判定だけ差し替えて一度だけ走らせる。
  // 見張りの記録には検知も通知済みも書かないので、この後に本物の受付が来ても取り逃がさない。
  async function rehearseAttendanceOpen(classId) {
    const target = String(classId || "");
    if (!target) throw new Error("科目を特定できませんでした。");
    const [snapshot, preferences, state] = await Promise.all([readSnapshot(), readPreferences(), readAttendanceWatchState()]);
    const settings = attendanceWatchSettings(preferences);
    // 受付状態の問い合わせは本物を使う。ここで失敗するなら本番でも失敗する。
    const probe = await probeAttendance(target, settings.mode);
    const today = StudylogAttendanceWatchRules.isoDay(new Date());
    const scheduled = StudylogAttendanceWatchRules.blocks(array(snapshot.timetableSlots), PERIOD_TIMES, today)
      .find((item) => String(item.classId) === target);
    const block = scheduled || { key: `rehearsal:${today}:${target}`, classId: target, periods: [] };
    const viewing = viewingCourse(target);
    const decision = StudylogAttendanceWatchRules.notification({
      blockState: {},
      viewingClass: viewing,
      notifyWhileViewing: settings.notifyWhileViewing,
      channels: settings.channels,
      snoozedUntil: settings.snoozedUntil
    });
    if (decision.notify) {
      await chrome.runtime.sendMessage({
        type: "studylog-bridge:attendance-open",
        channels: [...decision.channels],
        quiet: decision.quiet,
        // 本物の受付と見分けがつくようにしておく。
        courseName: `【予行演習】${courseName(snapshot, target)}`,
        periodLabel: block.periods.length ? `${block.periods.join("・")}限` : "予行演習",
        url: `${location.origin}/lms/class/${encodeURIComponent(target)}/`,
        slackWebhookUrl: settings.slackWebhookUrl,
        discordWebhookUrl: settings.discordWebhookUrl
      });
    }
    recordAttendanceProbe(state, {
      classId: target,
      blockKey: block.key,
      mode: settings.mode,
      screenState: probe.screenState,
      outcome: "rehearsal"
    });
    await saveAttendanceWatchState(state);
    return {
      screenState: probe.screenState,
      isAccepted: probe.isAccepted ?? null,
      notify: decision.notify,
      reason: decision.reason,
      channels: [...decision.channels],
      viewingClass: viewing,
      quiet: decision.quiet,
      courseName: courseName(snapshot, target),
      scheduledToday: Boolean(scheduled)
    };
  }

  async function runAttendanceWatch() {
    if (attendanceWatchRunning || isQuizScreen() || location.hostname !== "portal.iwasaki.ac.jp") return;
    attendanceWatchRunning = true;
    try {
      const [snapshot, preferences, state] = await Promise.all([readSnapshot(), readPreferences(), readAttendanceWatchState()]);
      const settings = attendanceWatchSettings(preferences);
      // 推奨のentry方式は背景のalarmだけが監視する。screen方式のみ旧処理を残す。
      if (settings.mode !== "screen") return;
      const beforePrune = Object.keys(state.blocks).length;
      state.blocks = StudylogAttendanceWatchRules.prune(state.blocks, StudylogAttendanceWatchRules.isoDay(new Date()));
      const plan = StudylogAttendanceWatchRules.plan({
        slots: array(snapshot.timetableSlots),
        periodTimes: PERIOD_TIMES,
        state: state.blocks,
        enabled: settings.enabled,
        snoozedUntil: settings.snoozedUntil
      });
      if (!plan.watching) {
        if (beforePrune !== Object.keys(state.blocks).length) await saveAttendanceWatchState(state);
        scheduleAttendanceWatch(["no-lesson", "disabled", "snoozed"].includes(plan.reason) ? 10 * 60 * 1000 : 60 * 1000);
        return;
      }

      // 複数タブを開いていても、確認するのは常に1タブだけにする。
      const lease = await acquireAutomaticCollectionLease();
      if (!lease.granted) {
        scheduleAttendanceWatch(30 * 1000);
        return;
      }

      const block = plan.block;
      let result;
      try {
        result = await probeAttendance(block.classId, settings.mode);
        state.blocks[block.key] = StudylogAttendanceWatchRules.afterCheck(state.blocks[block.key], { ok: true });
      } catch (error) {
        state.blocks[block.key] = StudylogAttendanceWatchRules.afterCheck(state.blocks[block.key], { ok: false });
        recordAttendanceProbe(state, { classId: block.classId, blockKey: block.key, outcome: "error", detail: String(error?.message || error).slice(0, 120) });
        await saveAttendanceWatchState(state);
        scheduleAttendanceWatch(plan.nextDelayMs);
        return;
      } finally {
        releaseAutomaticCollectionLease(lease.leaseId);
      }

      const open = result.screenState === "open";
      recordAttendanceProbe(state, {
        classId: block.classId,
        blockKey: block.key,
        mode: settings.mode,
        screenState: result.screenState,
        outcome: open ? "open" : "quiet"
      });
      if (result.screenState === "done") state.blocks[block.key] = { ...state.blocks[block.key], completedAt: new Date().toISOString() };
      if (open) {
        state.blocks[block.key] = { ...state.blocks[block.key], detectedAt: new Date().toISOString() };
        await announceAttendanceOpen(block, snapshot, settings, state);
      }
      await saveAttendanceWatchState(state);
      scheduleAttendanceWatch(plan.nextDelayMs);
    } catch {
      scheduleAttendanceWatch(5 * 60 * 1000);
    } finally {
      attendanceWatchRunning = false;
    }
  }

  const ATTENDANCE_HANDLER_TIMEOUT_MS = 2000;

  function handlerNames(onclick) {
    return [...new Set([...String(onclick || "").matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)].map((match) => match[1]))].slice(0, 5);
  }

  // ページ側にある関数の中身を読む。呼び出しはせず、通信先を知るためだけに使う。
  function readPageHandlerSources(names) {
    if (!names.length) return Promise.resolve({});
    return new Promise((resolve) => {
      const requestId = `inspect-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const listener = (event) => {
        if (event.detail?.requestId !== requestId) return;
        window.clearTimeout(timer);
        window.removeEventListener("studylog-bridge:inspect-globals-result", listener);
        resolve(event.detail?.sources || {});
      };
      const timer = window.setTimeout(() => {
        window.removeEventListener("studylog-bridge:inspect-globals-result", listener);
        resolve({});
      }, ATTENDANCE_HANDLER_TIMEOUT_MS);
      window.addEventListener("studylog-bridge:inspect-globals-result", listener);
      window.dispatchEvent(new CustomEvent("studylog-bridge:inspect-globals-request", { detail: { requestId, names } }));
    });
  }

  function attendanceDocumentFacts(doc, url) {
    return {
      url,
      title: (doc?.title || "").slice(0, 120),
      loginScreen: Boolean(doc?.querySelector('input[type="password"]')) || /login|signin/i.test(String(url || "")),
      entry: StudylogAttendanceWatchRules.entryFrom(doc)
    };
  }

  // 表示中の画面と、取得したHTMLの両方を見る。片方だけに出る場合は描画のしかたが違う。
  async function inspectAttendance(classId) {
    const rules = StudylogAttendanceWatchRules;
    const target = String(classId || readClassContext().classId || "");
    if (!target) throw new Error("科目を特定できませんでした。");
    const onThisPage = pageKind() === "class" && String(readClassContext().classId || "") === target;
    const live = onThisPage ? attendanceDocumentFacts(document, location.href) : null;

    const response = await fetch(`/lms/class/${encodeURIComponent(target)}/`, { credentials: "include" });
    if (!response.ok) throw new Error(`科目トップを取得できませんでした (HTTP ${response.status})`);
    const fetched = attendanceDocumentFacts(new DOMParser().parseFromString(await response.text(), "text/html"), response.url);

    const entry = live?.entry || fetched.entry;
    const result = {
      classId: target,
      live,
      fetched,
      signature: rules.signature(entry),
      entryUrl: rules.entryUrl(entry, location.origin),
      handlers: {},
      entryCheck: null,
      screen: null
    };
    if (entry?.onclick && onThisPage) result.handlers = await readPageHandlerSources(handlerNames(entry.onclick));
    const reply = await requestAttendanceEntryState(target);
    result.entryCheck = reply?.ok
      ? { ok: true, isAccepted: reply.isAccepted, state: StudylogAttendanceWatchRules.classifyEntry(reply) }
      : { ok: false, error: reply?.error || "確認できませんでした。" };
    if (!result.entryUrl) return result;

    const screenResponse = await fetch(result.entryUrl, { credentials: "include" });
    if (!screenResponse.ok) throw new Error(`出席確認の画面を取得できませんでした (HTTP ${screenResponse.status})`);
    const screenHtml = await screenResponse.text();
    const screenDoc = new DOMParser().parseFromString(screenHtml, "text/html");
    screenDoc.body?.querySelectorAll("script, style, nav, header").forEach((element) => element.remove());
    result.screen = {
      url: screenResponse.url,
      title: (screenDoc.title || "").slice(0, 120),
      state: rules.classifyScreen(screenHtml),
      loginScreen: Boolean(screenDoc.querySelector('input[type="password"]')),
      excerpt: (screenDoc.body?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 400)
    };
    return result;
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const run = message?.type === "studylog-bridge:attendance-probe" ? inspectAttendance
      : message?.type === "studylog-bridge:attendance-rehearse" ? rehearseAttendanceOpen
      : null;
    if (!run) return;
    run(message.classId).then(
      (result) => sendResponse({ ok: true, result }),
      (error) => sendResponse({ ok: false, error: String(error?.message || error).slice(0, 200) })
    );
    return true;
  });

  function observeCurrentPage() {
    const observer = new MutationObserver((mutations) => {
      hideCourseNavigationWarning();
      if (pendingTimetableRequest) {
        const table = document.querySelector(".top-timetable-table-td")?.closest("table");
        // 同じ授業内容の週でも、表の再描画を観測できれば新しい週として取得する。
        pendingTimetableRequest.rendered ||= mutations.some((mutation) => [...mutation.addedNodes].some((node) => node.nodeType === 1
          && (node.matches("table, tbody, tr, td, th") || node.querySelector(".top-timetable-table-td"))
          && (node.closest("table") === table || (table && node.contains(table)))));
      }
      const outsideCompanion = mutations.some((mutation) => {
        const ownUi = `#${ROOT_ID}, #${QUIZ_INSPECTOR_ROOT_ID}, #${QUICK_MEMO_ROOT_ID}, #studylog-course-room-banner, #${COURSE_SIDEBAR_REOPEN_ID}, .studylog-course-sidebar-toggle, .studylog-course-sidebar-bar, .studylog-memo-button, .studylog-memo-day-bar, #studylog-bulk-download, .studylog-download-button, .studylog-download-day-bar, #studylog-quiz-export, #studylog-quiz-import, #studylog-quiz-import-banner, #studylog-quiz-settings-dialog, #studylog-quiz-settings-button, #studylog-quiz-review`;
        if (mutation.target.closest?.(ownUi)) return false;
        const changedNodes = [...mutation.addedNodes, ...mutation.removedNodes];
        return !changedNodes.length || changedNodes.some((node) => !node.matches?.(ownUi));
      });
      if (!outsideCompanion) return;
      if (isQuizScreen()) {
        syncPageMode(false);
        return;
      }
      clearTimeout(observerTimer);
      observerTimer = setTimeout(async () => {
        syncPageMode(true);
        if (isQuizScreen()) return;
        const snapshot = prepareSnapshotForCurrentYear(await readSnapshot());
        mergeCurrentPage(snapshot);
        if (snapshot.collectedAt) {
          await saveSnapshot(snapshot);
          await renderCompanion(document.getElementById(ROOT_ID));
        }
      }, 300);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["directory_id", "href", "class"] });
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "studylog-bridge:toggle") return;
    if (isQuizScreen()) {
      if (isQuizDebugMode()) document.querySelector("#studylog-quiz-inspector-toggle")?.click();
      return;
    }
    document.querySelector("#studylog-bridge-toggle")?.click();
  });

  document.addEventListener("click", async (event) => {
    if (isQuizScreen()) return;
    const manual = event.target.closest?.("[data-inline-manual]");
    if (manual) {
      event.preventDefault();
      event.stopPropagation();
      await updateTaskDisposition(manual.dataset.inlineManual, "manual");
      return;
    }
    const notRequired = event.target.closest?.("[data-inline-not-required]");
    if (notRequired) {
      event.preventDefault();
      event.stopPropagation();
      await updateTaskDisposition(notRequired.dataset.inlineNotRequired, "not-required");
    }
  });

  document.addEventListener("change", (event) => {
    if (isQuizScreen() || !event.target.matches?.("#select-year, [name='year']")) return;
    queueStatusRefresh(1000);
  });

  document.addEventListener("click", (event) => {
    if (!isQuizScreen()) return;
    const control = controlMetadata(event.target);
    if (control) recordQuizTrace({ phase: "signal", transport: "ui", signal: "click", control });
  }, true);

  document.addEventListener("change", (event) => {
    if (!isQuizScreen() || event.target.closest?.(`#${QUIZ_INSPECTOR_ROOT_ID}`)) return;
    const target = event.target;
    const field = [target.tagName?.toLowerCase(), target.id ? `#${target.id}` : "", target.name ? `[name=${target.name}]` : "", target.type ? `[type=${target.type}]` : ""].join("");
    recordQuizTrace({ phase: "signal", transport: "ui", signal: "change", control: field });
    if (isQuizAnswerControl(target)) scheduleQuizAutoSave(250);
  }, true);

  document.addEventListener("input", (event) => {
    if (!isQuizScreen() || event.target.closest?.(`#${QUIZ_INSPECTOR_ROOT_ID}`) || !isQuizAnswerControl(event.target)) return;
    const type = String(event.target.getAttribute("type") || "").toLowerCase();
    if (!["radio", "checkbox", "select-one", "select-multiple"].includes(type)) {
      // 記述中は送らず、カーソルを置いたままの場合だけ長時間の無操作後に保険保存する。
      scheduleQuizAutoSave(QUIZ_TEXT_IDLE_SAVE_DELAY_MS);
    }
  }, true);

  document.addEventListener("click", (event) => {
    const root = document.getElementById(ROOT_ID);
    const panel = root?.querySelector("#studylog-bridge-panel");
    if (panel?.dataset.open === "true" && !event.composedPath().includes(root)) {
      panel.dataset.open = "false";
      root.querySelector("#studylog-bridge-toggle").setAttribute("aria-expanded", "false");
    }
  });

  const initialize = () => {
    hideCourseNavigationWarning();
    chrome.storage.local.get(COURSE_SECTIONS_KEY).then((stored) => {
      courseSections = stored[COURSE_SECTIONS_KEY] || {};
      arrangeCourseSections();
    }).catch(() => {});
    if (globalThis.StudylogQuizSettings) {
      if (!isQuizScreen()) syncPageMode(true);
      globalThis.StudylogQuizSettings.load().then(() => syncPageMode(true)).catch(() => syncPageMode(true));
    } else {
      syncPageMode(true);
    }
    observeCurrentPage();
    resumePendingStatusRefresh();
    window.setTimeout(() => {
      captureCurrentPageAutomatically().catch(() => null).then(captureReportResultPage).finally(runAutomaticCollection);
    }, 500);
    window.setInterval(() => runAutomaticCollection(), AUTO_COLLECT_INTERVAL_MS);
    const refreshCalendarCourse = async () => {
      if (["top", "schedule"].includes(pageScene())) renderCalendarCourseShortcut(document.getElementById(ROOT_ID), await readSnapshot());
    };
    window.setInterval(refreshCalendarCourse, 60 * 1000);
    scheduleAttendanceWatch(5 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible") return;
      refreshCalendarCourse();
      runAutomaticCollection();
      runAttendanceWatch();
    });
    window.addEventListener("popstate", () => syncPageMode(true));
    window.addEventListener("hashchange", () => syncPageMode(true));
    window.addEventListener("resize", () => arrangeCourseSidebar());
    window.setInterval(() => syncPageMode(false), 750);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initialize, { once: true });
  else initialize();
})();
