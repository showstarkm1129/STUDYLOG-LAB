(() => {
  "use strict";

  const pad = (value) => String(value).padStart(2, "0");
  const isoDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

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

  function sanitizeSnapshot(snapshot) {
    if (!snapshot) return false;
    let changed = false;
    for (const slot of Array.isArray(snapshot.timetableSlots) ? snapshot.timetableSlots : []) {
      if (!slot || typeof slot !== "object") continue;
      if (slot.date && !validIsoDate(slot.date)) {
        delete slot.date;
        delete slot.dateLabel;
        changed = true;
      }
    }
    for (const directory of Array.isArray(snapshot.directories) ? snapshot.directories : []) {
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

  globalThis.StudylogDateRules = Object.freeze({ calendarDate, validIsoDate, fromText, addDays, sanitizeSnapshot, schoolParts, schoolInstant });
})();
