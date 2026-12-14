(() => {
  "use strict";

  const CLASS_PATH = /\/lms\/class\/(?:grade\/)?(?<classId>\d+)(?:\/(?<directoryId>\d+))?/;
  const NON_LESSON_DIRECTORY = /教員用|補習|HR|伝達|お知らせ|連絡|作業用/i;
  const LESSON_SCHEDULE_TTL_MS = 5 * 60 * 1000;

  const pad = (value) => String(value).padStart(2, "0");
  const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const array = (value) => Array.isArray(value) ? value : [];
  const textOf = (element) => (element?.textContent || "").replace(/\s+/g, " ").trim();
  const normalizeTitle = (value) => String(value || "").normalize("NFKC").replace(/\s+/g, " ").trim();
  const uniqueBy = (items, key) => [...new Map(items.map((item) => [key(item), item])).values()];

  function parseClassLink(href) {
    const match = String(href || "").match(CLASS_PATH);
    return match?.groups ? { classId: match.groups.classId, directoryId: match.groups.directoryId } : {};
  }

  function calendarDate(year, month, day) {
    if (!Number.isInteger(year) || year < 2000 || year > 2099) return undefined;
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day
      ? isoDay(date) : undefined;
  }

  function validIsoDate(value) {
    if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split("-").map(Number);
    return calendarDate(year, month, day) === value;
  }

  function academicYearForDate(value) {
    if (!validIsoDate(value)) return undefined;
    const [year, month] = value.split("-").map(Number);
    return month >= 4 ? year : year - 1;
  }

  function fromText(value, { academicYear, referenceDate, compact = false } = {}) {
    const source = String(value || "").normalize("NFKC");
    // 数字を最後まで読み、出席数の「3/0/45」などの一部を日付として拾わない。
    const full = source.match(/(?:^|[^\d])(20\d{2})\s*[年/.-]\s*(\d{1,2})\s*[月/.-]\s*(\d{1,2})(?:日)?(?![\d/.-])/);
    if (full) return calendarDate(Number(full[1]), Number(full[2]), Number(full[3]));
    const candidates = compact ? titleCandidates(source) : [source.match(/(?:^|[^\d/.-])(\d{1,2})\s*[月/.]\s*(\d{1,2})(?:日)?(?![\d/.-])/)].filter(Boolean);
    for (const [month, day] of candidates.map((match) => [Number(match[1]), Number(match[2])])) {
      const date = resolveYear(month, day, { academicYear, referenceDate });
      if (date) return date;
    }
    return undefined;
  }

  // 授業回フォルダ名などの見出しから、日付の候補を出てくる順に集める。
  // 「3.2 関数」「第1.5回」「1/2限」「12/15版」「Unit 1201」のような番号は日付にしない。
  // 「.」区切りは「(10.15)」のように括弧で囲んだときだけ、4桁の「0929」は先頭・「_」「(」の後・「第N回 」の後だけ読む。
  function titleCandidates(source) {
    const patterns = [
      /(?:^|[^\d/.-])(\d{1,2})\s*月\s*(\d{1,2})(?:\s*日)?(?!\d)/g,
      /(?:^|[^\d/.-])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/.-]|\s*(?:時限|限|回|版|節|章|コマ))/g,
      /[(（]\s*(\d{1,2})\s*\.\s*(\d{1,2})\s*[)）]/g,
      /(?:^|[_(（]|回[\s_]+)(\d{2})(\d{2})(?=$|[_\s)）])/g
    ];
    return patterns.flatMap((pattern) => [...source.matchAll(pattern)]).sort((a, b) => a.index - b.index);
  }

  function resolveYear(month, day, { academicYear, referenceDate } = {}) {
    if (validIsoDate(referenceDate)) {
      const reference = new Date(`${referenceDate}T00:00:00`);
      // 年のない時間割見出しは表示週に最も近い年を使う（年末年始を含む）。
      return [reference.getFullYear() - 1, reference.getFullYear(), reference.getFullYear() + 1]
        .map((year) => calendarDate(year, month, day)).filter(Boolean)
        .sort((a, b) => Math.abs(new Date(`${a}T00:00:00`) - reference) - Math.abs(new Date(`${b}T00:00:00`) - reference))[0];
    }
    const year = Number(academicYear);
    return calendarDate(year + (month < 4 ? 1 : 0), month, day);
  }

  // 学校の時刻（日本時間）。端末のタイムゾーンが日本以外でも、今日・時限・年度は日本時間で決める。日本時間に夏時間は無い。
  const SCHOOL_OFFSET_MS = 9 * 60 * 60 * 1000;

  // 時刻（Date またはミリ秒）を、学校の暦の日付・その日の分・年度にする。
  function schoolParts(now = Date.now()) {
    const shifted = new Date(Number(now) + SCHOOL_OFFSET_MS);
    const year = shifted.getUTCFullYear();
    const month = shifted.getUTCMonth() + 1;
    const day = shifted.getUTCDate();
    return {
      year, month, day,
      date: `${year}-${pad(month)}-${pad(day)}`,
      minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes(),
      academicYear: month >= 4 ? year : year - 1
    };
  }

  // 学校の暦の日付と時刻（"09:00"）を、その瞬間の Date にする。
  function schoolInstant(value, time = "00:00") {
    if (!validIsoDate(value) || !/^\d{2}:\d{2}$/.test(String(time))) return null;
    const date = new Date(`${value}T${time}:00+09:00`);
    return Number.isNaN(date.valueOf()) ? null : date;
  }

  function addDays(value, days) {
    if (!validIsoDate(value) || !Number.isInteger(days)) return undefined;
    const date = new Date(`${value}T00:00:00`);
    date.setDate(date.getDate() + days);
    const result = isoDay(date);
    return validIsoDate(result) ? result : undefined;
  }

  // 起点から順番で進めた推定（lessonSchedule）以外の、明示された日付かどうか。
  function isConfirmedDateSource(dateSource) {
    return dateSource !== "lessonSchedule";
  }

  // フォルダ名の先頭の回数番号（「第6回」「07 」「11_」「#6」）。日付（「11月16日」「11/17」）は番号にしない。
  function lessonNumber(directory) {
    const match = normalizeTitle(directory?.title).match(/^(?:第\s*(\d{1,3})\s*回|#?\s*(\d{1,3})(?=[\s_.:：、()（）-]|$))/);
    return match ? Number(match[1] || match[2]) : null;
  }

  // 授業回一覧（getLessonList.php）の応答を1回で読み、実施日・時限・実施単元の行と、直接のフォルダID対応に分ける。
  function parseLessonSchedule(html, classId, academicYear) {
    const text = String(html || "");
    const direct = [];
    const rows = [];
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(text, "text/html");
      [...doc.querySelectorAll("[directory_id], [data-directory-id], a[href*='/lms/class/'], tr")].forEach((element) => {
        const route = parseClassLink(element.getAttribute?.("href"));
        if (route.classId && classId && String(route.classId) !== String(classId)) return;
        const directoryId = element.getAttribute?.("directory_id") || element.getAttribute?.("data-directory-id") || route.directoryId;
        const lessonDate = fromText(textOf(element), { academicYear, compact: true })
          || fromText(textOf(element.closest("tr")?.cells?.[0]), { academicYear, compact: true });
        if (directoryId && lessonDate) direct.push({ directoryId: String(directoryId), lessonDate });
      });
      for (const row of doc.querySelectorAll("tr")) {
        const label = textOf(row.cells?.[0]);
        const date = label && fromText(label, { academicYear, compact: true });
        if (!date || !row.cells?.[1]) continue;
        const range = label.normalize("NFKC").match(/([1-7])\s*[~〜-]\s*([1-7])\s*限|([1-7])\s*限/);
        const start = Number(range?.[1] || range?.[3]) || undefined;
        const end = Number(range?.[2] || range?.[3]) || undefined;
        const unitsNode = row.cells[1].cloneNode(true);
        unitsNode.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
        const units = unitsNode.textContent.split("\n").map(normalizeTitle).filter(Boolean);
        const directoryIds = [...new Set([...row.cells[1].querySelectorAll("[directory_id], [data-directory-id], a[href*='/lms/class/']")]
          .map((el) => {
            const route = parseClassLink(el.getAttribute("href"));
            if (route.classId && classId && String(route.classId) !== String(classId)) return null;
            return el.getAttribute("directory_id") || el.getAttribute("data-directory-id") || route.directoryId;
          }).filter(Boolean).map(String))];
        const entry = { date, units };
        if (start) entry.start = start;
        if (end) entry.end = end;
        if (directoryIds.length) entry.directoryIds = directoryIds;
        rows.push(entry);
      }
    }
    try {
      const parsed = JSON.parse(text);
      const visit = (value) => {
        if (Array.isArray(value)) return value.forEach(visit);
        if (!value || typeof value !== "object") return;
        const directoryId = value.directory_id || value.directoryId;
        const dateValue = value.lesson_date || value.lessonDate || value.date || value.start_date || value.startDate;
        const lessonDate = dateValue ? fromText(String(dateValue), { academicYear, compact: true }) : undefined;
        if (directoryId && lessonDate) direct.push({ directoryId: String(directoryId), lessonDate });
        Object.values(value).forEach(visit);
      };
      visit(parsed);
    } catch {
      // HTML 断片の場合は DOM 抽出だけを使う。
    }
    return { rows, directDates: uniqueBy(direct, (entry) => entry.directoryId) };
  }

  // 時間割カレンダー（getScheduleCalendar.php）の応答から、全科目または指定科目の「日付・時限・科目ID・フォルダID」を読む。
  function parseScheduleAnchors(html, startDate, classId) {
    if (typeof DOMParser === "undefined" || !validIsoDate(startDate)) return [];
    const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
    const table = doc.querySelector(".top-timetable-table-td")?.closest("table");
    if (!table) return [];
    return [...table.rows].flatMap((row, rowIndex) => [...row.cells].map((cell, columnIndex) => {
      const route = parseClassLink(cell.querySelector('a[href*="/lms/class/"]')?.getAttribute("href"));
      if (!route.classId || !route.directoryId || (classId && String(route.classId) !== String(classId))) return null;
      const date = addDays(startDate, columnIndex);
      return date ? { date, period: rowIndex + 1, classId: String(route.classId), directoryId: String(route.directoryId), source: "scheduleCalendar" } : null;
    }).filter(Boolean));
  }

  function scheduleKey(academicYear, classId) {
    return `${Number(academicYear) || ""}:${String(classId)}`;
  }

  function getLessonSchedule(snapshot, academicYear, classId) {
    const schedules = snapshot?.lessonSchedules;
    if (!schedules || typeof schedules !== "object") return null;
    return schedules[scheduleKey(academicYear, classId)] || schedules[scheduleKey("", classId)] || null;
  }

  function isFreshLessonSchedule(snapshot, academicYear, classId, now = Date.now(), ttlMs = LESSON_SCHEDULE_TTL_MS) {
    const updated = Date.parse(getLessonSchedule(snapshot, academicYear, classId)?.updatedAt || "");
    return Number.isFinite(updated) && Math.abs(Number(now) - updated) <= ttlMs;
  }

  // 授業回一覧から確定する「フォルダID → 授業日」の組（直接リンク・JSON・実施単元の一意な名前一致）。
  function explicitLessonListDates(schedule, classId, directories = []) {
    if (!schedule) return [];
    const entries = [];
    for (const item of array(schedule.directDates)) {
      if (item?.directoryId && validIsoDate(item?.lessonDate)) {
        entries.push({ classId: String(classId), directoryId: String(item.directoryId), lessonDate: item.lessonDate, dateSource: "getLessonList" });
      }
    }
    const scoped = directories.filter((item) => !classId || String(item.classId) === String(classId));
    for (const row of array(schedule.rows)) {
      if (!validIsoDate(row?.date)) continue;
      for (const directoryId of array(row.directoryIds)) {
        entries.push({ classId: String(classId), directoryId: String(directoryId), lessonDate: row.date, dateSource: "getLessonList" });
      }
      for (const title of array(row.units).map(normalizeTitle).filter(Boolean)) {
        const matches = uniqueBy(scoped.filter((item) => normalizeTitle(item.title) === title), (item) => String(item.directoryId));
        if (matches.length === 1) {
          entries.push({ classId: String(classId), directoryId: String(matches[0].directoryId), lessonDate: row.date, dateSource: "getLessonList" });
        }
      }
    }
    return uniqueBy(entries, (entry) => `${entry.classId}:${entry.directoryId}`);
  }

  function classHasMultipleYears(snapshot, classId) {
    const years = new Set();
    for (const list of [snapshot?.courses, snapshot?.directories, snapshot?.reports]) {
      for (const item of array(list)) {
        if (String(item?.classId) === String(classId) && Number(item?.academicYear)) years.add(Number(item.academicYear));
      }
    }
    return years.size > 1;
  }

  // 保存済みの情報から、日付とフォルダIDが確実に分かる組（時間割のリンク・過去週カレンダー・課題の実施日）を集める。
  function savedLessonAnchors(snapshot, classId, academicYear) {
    const targetYear = Number(academicYear || snapshot?.academicYear || 0);
    const strictYear = targetYear > 0 && classHasMultipleYears(snapshot, classId);
    const matchesSlotYear = (date) => !strictYear || academicYearForDate(date) === targetYear;
    const slotItems = [...array(snapshot?.timetableSlots), ...array(snapshot?.scheduleAnchors)];
    const slots = slotItems.filter((slot) => String(slot?.classId) === String(classId)
      && /^\d+$/.test(String(slot?.directoryId || "")) && validIsoDate(slot?.date) && matchesSlotYear(slot.date))
      .map((slot) => ({ date: slot.date, period: Number(slot.period) || undefined, directoryId: String(slot.directoryId), source: slot.source === "scheduleCalendar" ? "scheduleCalendar" : "timetable" }));
    const reports = array(snapshot?.reports).filter((report) => String(report?.classId) === String(classId)
      && /^\d+$/.test(String(report?.directoryId || "")) && report?.scheduledAt
      && (!targetYear || !Number(report.academicYear) || Number(report.academicYear) === targetYear))
      .map((report) => ({
        date: fromText(report.scheduledAt, { academicYear: Number(report.academicYear || targetYear), compact: true }),
        directoryId: String(report.directoryId),
        source: "reportDate"
      }))
      .filter((anchor) => anchor.date);
    return uniqueBy([...slots, ...reports], (item) => `${item.date}:${item.period || ""}:${item.directoryId}:${item.source}`);
  }

  // 同じ日付のフォルダが複数あるとき、同じ階層で連続する番号（例: 21_12/17_… と 22_12/17_…）なら
  // 1回の授業を構成する連続フォルダとみなし、番号順に並べて返す。
  function consecutiveNumberedGroup(tops, rows, date) {
    if (tops.length < 2) return null;
    if (array(rows).filter((item) => item?.date === date).length > 1) return null;
    const parent = String(tops[0]?.parentDirectoryId || "");
    if (!tops.every((item) => String(item?.parentDirectoryId || "") === parent)) return null;
    const numbered = tops.map((item) => ({ item, number: lessonNumber(item) }));
    if (numbered.some((entry) => entry.number === null)) return null;
    numbered.sort((a, b) => a.number - b.number);
    for (let i = 1; i < numbered.length; i += 1) {
      if (numbered[i].number !== numbered[i - 1].number + 1) return null;
    }
    return numbered.map((entry) => entry.item);
  }

  // 授業回一覧と授業フォルダ一覧（表示順）から、指定日の授業回フォルダを決める。
  // 1. 時間割のリンク・課題の実施日・直接リンクでその日のフォルダIDが分かっている
  // 2. その日の実施単元名と同じ名前のフォルダ
  // 3. フォルダ名に同じ日付があるフォルダ
  // 4. フォルダ名に日付を使わない科目で実施単元が未登録の回は、最後に分かっている回（起点）から回数を進める
  function lessonDirectoryFromLists(rows, directories, date, period, academicYear, anchors = [], directDates = []) {
    const allAnchors = [
      ...array(directDates).filter((item) => item?.directoryId && validIsoDate(item?.lessonDate))
        .map((item) => ({ date: item.lessonDate, directoryId: String(item.directoryId), source: "getLessonList" })),
      ...array(anchors)
    ];
    const rowsFor = (day, slotPeriod) => {
      let matches = array(rows).map((item, index) => ({ item, index })).filter(({ item }) => item?.date === day);
      if (matches.length > 1 && slotPeriod) matches = matches.filter(({ item }) => item.start <= slotPeriod && slotPeriod <= item.end);
      return matches.length === 1 ? matches[0] : null;
    };
    const { item: row, index } = rowsFor(date, period) || {};
    const byId = new Map(array(directories).map((directory) => [String(directory.directoryId), directory]));
    const exactFor = (items) => uniqueBy(items.map((anchor) => byId.get(String(anchor.directoryId))).filter(Boolean), (directory) => String(directory.directoryId));
    const sameDay = allAnchors.filter((anchor) => anchor.date === date);
    let exact = exactFor(sameDay);
    if (exact.length > 1 && period) exact = exactFor(sameDay.filter((anchor) => !anchor.period || anchor.period === period || (row && row.start <= anchor.period && anchor.period <= row.end)));
    if (exact.length === 1) return { directory: exact[0], directories: exact, method: "anchor", confirmed: true };
    const directoryFor = (title) => {
      const matches = uniqueBy(array(directories).filter((directory) => normalizeTitle(directory.title) === title), (directory) => String(directory.directoryId));
      return matches.length === 1 ? matches[0] : null;
    };
    const unitMatches = array(row?.units).map(directoryFor).filter(Boolean);
    if (unitMatches.length) return { directory: unitMatches[0], directories: uniqueBy(unitMatches, (item) => String(item.directoryId)), method: "unit", confirmed: true };
    const rowDirect = exactFor(array(row?.directoryIds).map((directoryId) => ({ directoryId })));
    if (rowDirect.length) return { directory: rowDirect[0], directories: rowDirect, method: "unit", confirmed: true };
    const titleDate = (directory) => fromText(directory.title, { academicYear, compact: true });
    const dated = array(directories).filter((directory) => titleDate(directory) === date);
    const datedIds = new Set(dated.map((directory) => String(directory.directoryId)));
    const tops = uniqueBy(dated.filter((directory) => !datedIds.has(String(directory.parentDirectoryId))), (directory) => String(directory.directoryId));
    if (tops.length === 1) return { directory: tops[0], directories: tops, method: "titleDate", confirmed: true };
    const consecutive = consecutiveNumberedGroup(tops, rows, date);
    if (consecutive) return { directory: consecutive[0], directories: consecutive, method: "titleDate", confirmed: true };
    if (tops.length || !row || array(row.units).length || array(directories).filter(titleDate).length >= 2) return null;

    const known = new Map();
    array(rows).forEach((item, rowIndex) => {
      if (rowIndex >= index || !array(item?.units).length) return;
      const found = item.units.map(directoryFor);
      if (found.every(Boolean)) known.set(rowIndex, { first: found[0], count: found.length });
    });
    for (const anchor of allAnchors) {
      const directory = byId.get(String(anchor.directoryId));
      const anchorRow = directory && rowsFor(anchor.date, anchor.period);
      if (anchorRow && anchorRow.index < index && !known.has(anchorRow.index)) known.set(anchorRow.index, { first: directory, count: null });
    }
    const ordered = [...known].sort((a, b) => a[0] - b[0]);
    if (!ordered.length) return null;
    // 回数番号つきの起点がある科目では、番号の無い課題フォルダ（期末レポート等）を回数カウントの起点にしない。
    const numberedAnchors = ordered.filter(([, item]) => lessonNumber(item.first) !== null);
    const [anchorIndex, anchor] = (numberedAnchors.length ? numberedAnchors : ordered).at(-1);
    const sameParent = (directory) => String(directory.parentDirectoryId || "") === String(anchor.first.parentDirectoryId || "");
    const numbered = ordered.filter(([, item]) => lessonNumber(item.first) !== null && sameParent(item.first)).slice(-2);
    const fromNumbers = numbered.length === 2
      && (lessonNumber(numbered[1][1].first) - lessonNumber(numbered[0][1].first)) / (numbered[1][0] - numbered[0][0]);
    const step = anchor.count || ordered.map(([, item]) => item.count).filter(Boolean).at(-1)
      || (Number.isInteger(fromNumbers) && fromNumbers > 0 ? fromNumbers : 1);
    const lessons = index - anchorIndex;
    const siblings = array(directories).filter(sameParent);
    const lessonSiblings = siblings.filter((directory) => directory === anchor.first || !NON_LESSON_DIRECTORY.test(normalizeTitle(directory.title)));
    const anchorNumber = lessonNumber(anchor.first);
    if (anchorNumber !== null) {
      const wanted = anchorNumber + lessons * step;
      const matches = siblings.filter((directory) => lessonNumber(directory) === wanted);
      let first = matches.length === 1 ? matches[0] : null;
      // 同じ回数番号のフォルダが複数ある場合（新設フォルダ＋旧シラバス等）は、起点からの並び順と一致する方を選ぶ。
      if (!first && matches.length > 1) {
        const expected = lessonSiblings[lessonSiblings.indexOf(anchor.first) + lessons * step];
        if (expected && matches.includes(expected)) first = expected;
      }
      if (!first) return null;
      const group = [first];
      for (let offset = 1; offset < step; offset += 1) {
        const extra = siblings.filter((directory) => lessonNumber(directory) === wanted + offset);
        if (extra.length === 1) group.push(extra[0]);
      }
      return { directory: first, directories: group, method: "number", confirmed: false };
    }
    const position = lessonSiblings.indexOf(anchor.first) + lessons * step;
    if (!lessonSiblings[position]) return null;
    return { directory: lessonSiblings[position], directories: lessonSiblings.slice(position, position + step).filter(Boolean), method: "order", confirmed: false };
  }

  // 字下げされた子フォルダは、自身の日付が無ければ近い親フォルダの授業日を受け継ぐ。
  function effectiveDirectoryDate(directory, directoriesByKey, defaultAcademicYear) {
    if (!directory || typeof directory !== "object") return undefined;
    const visited = new Set();
    let current = directory;
    while (current) {
      const id = String(current.directoryId || "");
      if (id) {
        if (visited.has(id)) break;
        visited.add(id);
      }
      if (validIsoDate(current.lessonDate)) return current.lessonDate;
      const year = Number(current.academicYear || directory.academicYear || defaultAcademicYear || 0);
      const titleDate = fromText(current.title, { academicYear: year, compact: true });
      if (titleDate) return titleDate;
      const parentId = current.parentDirectoryId;
      if (!parentId || !directoriesByKey) break;
      const key = `${current.classId}:${parentId}`;
      current = typeof directoriesByKey.get === "function" ? directoriesByKey.get(key) : directoriesByKey[key];
    }
    return undefined;
  }

  function sanitizeSnapshot(snapshot) {
    if (!snapshot) return false;
    let changed = false;
    for (const slot of array(snapshot.timetableSlots)) {
      if (!slot || typeof slot !== "object") continue;
      if (slot.date && !validIsoDate(slot.date)) {
        delete slot.date;
        delete slot.dateLabel;
        changed = true;
      }
    }
    if (Array.isArray(snapshot.scheduleAnchors)) {
      const valid = snapshot.scheduleAnchors.filter((anchor) => anchor && typeof anchor === "object"
        && validIsoDate(anchor.date) && /^\d+$/.test(String(anchor.classId || "")) && /^\d+$/.test(String(anchor.directoryId || "")));
      if (valid.length !== snapshot.scheduleAnchors.length) {
        snapshot.scheduleAnchors = valid;
        changed = true;
      }
    }
    for (const directory of array(snapshot.directories)) {
      if (!directory || typeof directory !== "object") continue;
      const titleDate = fromText(directory.title, { academicYear: Number(directory.academicYear || snapshot.academicYear), compact: true });
      if (directory.dateSource === "directoryTitle" && titleDate && directory.lessonDate !== titleDate) {
        directory.lessonDate = titleDate;
        changed = true;
      } else if (directory.dateSource === "directoryTitle" && !titleDate && typeof directory.title === "string" && directory.title) {
        // 旧版が「3.2 関数」などの番号を日付として読んだ分を取り消す。
        delete directory.lessonDate;
        delete directory.dateSource;
        changed = true;
      } else if (directory.lessonDate && !validIsoDate(directory.lessonDate)) {
        delete directory.lessonDate;
        delete directory.dateSource;
        changed = true;
      }
    }
    if (snapshot.timetableWeekStart && !validIsoDate(snapshot.timetableWeekStart.startDate)) {
      delete snapshot.timetableWeekStart;
      changed = true;
    }
    return changed;
  }

  // 保存済みの全データ（授業回一覧・時間割リンク・過去週カレンダー・課題の実施日・フォルダ名）を突き合わせ、
  // 各授業回フォルダに lessonDate と dateSource を反映する。同じ入力に対して冪等に動く。
  function reconcileSnapshot(snapshot) {
    let changed = sanitizeSnapshot(snapshot);
    if (!snapshot || !Array.isArray(snapshot.directories) || !snapshot.directories.length) return changed;
    const defaultYear = Number(snapshot.academicYear || 0);
    const groups = new Map();
    for (const directory of snapshot.directories) {
      if (!directory || typeof directory !== "object" || !directory.classId || !directory.directoryId) continue;
      const year = Number(directory.academicYear || defaultYear || 0);
      const key = `${year}:${directory.classId}`;
      if (!groups.has(key)) groups.set(key, { year, classId: String(directory.classId), directories: [] });
      groups.get(key).directories.push(directory);
    }

    const applyDate = (directory, nextDate, nextSource) => {
      if (nextDate) {
        if (directory.lessonDate !== nextDate) { directory.lessonDate = nextDate; changed = true; }
        if (nextSource !== undefined && directory.dateSource !== nextSource) { directory.dateSource = nextSource; changed = true; }
      } else if (directory.lessonDate !== undefined || directory.dateSource !== undefined) {
        delete directory.lessonDate;
        delete directory.dateSource;
        changed = true;
      }
    };

    for (const { year, classId, directories } of groups.values()) {
      const effectiveYear = year || defaultYear;
      const schedule = getLessonSchedule(snapshot, year, classId);
      const fromLessonList = new Map(explicitLessonListDates(schedule, classId, directories).map((item) => [String(item.directoryId), item.lessonDate]));

      const strictYear = effectiveYear > 0 && classHasMultipleYears(snapshot, classId);
      const timetableDates = new Map();
      for (const slot of [...array(snapshot.timetableSlots), ...array(snapshot.scheduleAnchors)]) {
        if (String(slot?.classId) !== classId || !/^\d+$/.test(String(slot?.directoryId || "")) || !validIsoDate(slot?.date)) continue;
        if (strictYear && academicYearForDate(slot.date) !== effectiveYear) continue;
        const id = String(slot.directoryId);
        if (!timetableDates.has(id)) timetableDates.set(id, new Set());
        timetableDates.get(id).add(slot.date);
      }

      const reportDates = new Map();
      const yearReports = array(snapshot.reports).filter((report) => String(report?.classId) === classId
        && (!effectiveYear || !Number(report?.academicYear) || Number(report.academicYear) === effectiveYear));
      for (const report of yearReports) {
        if (!/^\d+$/.test(String(report?.directoryId || "")) || !report?.scheduledAt) continue;
        const date = fromText(report.scheduledAt, { academicYear: Number(report.academicYear || effectiveYear), compact: true });
        if (!date) continue;
        const id = String(report.directoryId);
        if (!reportDates.has(id)) reportDates.set(id, new Set());
        reportDates.get(id).add(date);
      }

      const unresolved = [];
      for (const directory of directories) {
        const id = String(directory.directoryId);
        const titleDate = fromText(directory.title, { academicYear: effectiveYear, compact: true });
        if (fromLessonList.has(id)) {
          applyDate(directory, fromLessonList.get(id), "getLessonList");
          continue;
        }
        if (directory.dateSource === "getLessonList" && validIsoDate(directory.lessonDate)) {
          continue;
        }
        if (titleDate) {
          applyDate(directory, titleDate, "directoryTitle");
          continue;
        }
        if (!directory.dateSource && validIsoDate(directory.lessonDate)) {
          continue;
        }
        const slotSet = timetableDates.get(id);
        if (slotSet?.size === 1) {
          applyDate(directory, [...slotSet][0], "timetable");
          continue;
        }
        if (directory.dateSource === "timetable" && validIsoDate(directory.lessonDate) && !(slotSet?.size > 1)) {
          continue;
        }
        const reportSet = reportDates.get(id);
        if (reportSet?.size === 1) {
          applyDate(directory, [...reportSet][0], "reportDate");
          continue;
        }
        if (directory.dateSource === "reportDate" && validIsoDate(directory.lessonDate) && !yearReports.length) {
          continue;
        }
        unresolved.push(directory);
      }

      const inferred = new Map();
      if (unresolved.length && array(schedule?.rows).length) {
        const anchors = savedLessonAnchors(snapshot, classId, effectiveYear);
        for (const row of schedule.rows) {
          if (!validIsoDate(row?.date) || array(row.units).length) continue;
          const result = lessonDirectoryFromLists(schedule.rows, directories, row.date, row.start, effectiveYear, anchors, schedule.directDates);
          if (!result || result.confirmed) continue;
          for (const target of result.directories) {
            const id = String(target.directoryId);
            if (!inferred.has(id)) inferred.set(id, row.date);
            else if (inferred.get(id) !== row.date) inferred.set(id, null);
          }
        }
      }

      for (const directory of unresolved) {
        const date = inferred.get(String(directory.directoryId));
        if (date) applyDate(directory, date, "lessonSchedule");
        else if (["timetable", "reportDate", "lessonSchedule"].includes(directory.dateSource)) applyDate(directory, null, undefined);
      }
    }
    return changed;
  }

  // 保存済みデータから、指定日の授業回フォルダをメモリ上で即座に決める。
  function resolveLessonDirectory(snapshot, classId, date, period, { confirmedOnly = false, academicYear } = {}) {
    if (!snapshot || !/^\d+$/.test(String(classId || "")) || !validIsoDate(date)) return null;
    const slotPeriod = Number(period) || undefined;
    const year = Number(academicYear || (classHasMultipleYears(snapshot, classId) ? academicYearForDate(date) : 0) || snapshot.academicYear || schoolParts().academicYear);
    const strictYear = year > 0 && classHasMultipleYears(snapshot, classId);
    const directories = array(snapshot.directories).filter((directory) => String(directory?.classId) === String(classId)
      && /^\d+$/.test(String(directory?.directoryId || ""))
      && (!strictYear || !Number(directory.academicYear) || Number(directory.academicYear) === year));
    const anchors = savedLessonAnchors(snapshot, classId, year);
    const schedule = getLessonSchedule(snapshot, year, classId);

    if (schedule && directories.length) {
      const found = lessonDirectoryFromLists(schedule.rows, directories, date, slotPeriod, year, anchors, schedule.directDates);
      if (found && (!confirmedOnly || found.confirmed)) {
        return { directoryId: String(found.directory.directoryId), directory: found.directory, method: found.method, confirmed: found.confirmed };
      }
    }

    // 時間割のコマ自体にフォルダIDがある場合は、フォルダ一覧の未取得時でも確定できる。
    const slotMatches = uniqueBy(anchors.filter((anchor) => anchor.date === date && anchor.source !== "reportDate"
      && (!slotPeriod || !anchor.period || anchor.period === slotPeriod)), (anchor) => String(anchor.directoryId));
    if (slotMatches.length === 1) {
      return { directoryId: String(slotMatches[0].directoryId), method: "anchor", confirmed: true };
    }

    const matches = directories.filter((directory) => {
      if (confirmedOnly && !isConfirmedDateSource(directory.dateSource)) return false;
      const resolved = validIsoDate(directory.lessonDate) ? directory.lessonDate
        : fromText(directory.title, { academicYear: Number(directory.academicYear || year), compact: true });
      return resolved === date;
    });
    const ids = new Set(matches.map((directory) => String(directory.directoryId)));
    // 同じ日付を持つ字下げされた子フォルダより、親の授業回を開く。
    const tops = uniqueBy(matches.filter((directory) => !ids.has(String(directory.parentDirectoryId))), (directory) => String(directory.directoryId));
    const chosen = tops.length === 1 ? tops[0] : consecutiveNumberedGroup(tops, schedule?.rows, date)?.[0];
    if (!chosen) return null;
    const confirmed = isConfirmedDateSource(chosen.dateSource);
    if (confirmedOnly && !confirmed) return null;
    return { directoryId: String(chosen.directoryId), directory: chosen, method: "directoryDate", confirmed };
  }

  globalThis.StudylogDateRules = Object.freeze({
    LESSON_SCHEDULE_TTL_MS,
    calendarDate,
    validIsoDate,
    academicYearForDate,
    fromText,
    addDays,
    schoolParts,
    schoolInstant,
    isConfirmedDateSource,
    lessonNumber,
    parseLessonSchedule,
    parseScheduleAnchors,
    scheduleKey,
    getLessonSchedule,
    isFreshLessonSchedule,
    explicitLessonListDates,
    savedLessonAnchors,
    lessonDirectoryFromLists,
    effectiveDirectoryDate,
    sanitizeSnapshot,
    reconcileSnapshot,
    resolveLessonDirectory
  });
})();
