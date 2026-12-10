(() => {
  "use strict";

  // ダッシュボードの課題ページから、1科目の複数のクイズの解答をまとめてCSVかExcel形式（.xlsx）にする。
  // 読むのは次の3つだけで、受験・送信・ページ移動は行わない。
  //   1. 科目の成績一覧（glexa_ajax_class_grade_list）… クイズ名と結果ページID
  //   2. 結果ページ（/lms/plugin/quiz/result/{ID}/）… 受講履歴の読み込みに使うID
  //   3. 受講履歴（plugin_quiz_ajax_result_list）… 1ページに1回分の受験。p は1から数え、1が最新の受験

  const REQUEST_GAP_MS = 250;
  const ALL_COLUMNS = ["授業回", "授業日", "クイズ名", "ページ", "問題番号", "問題", "正解", "解答", "正誤", "得点", "解説", "先生からのコメント"];
  const FILE_COLUMNS = ALL_COLUMNS.slice(3);
  const squash = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const normalize = (value) => squash(String(value || "").normalize("NFKC")).toLowerCase();
  const array = (value) => Array.isArray(value) ? value : [];

  // DOMParser の文書では innerText が改行を返さないため、ブロック要素と <br> を改行に変える。
  // ブロックの境目は \u0001、<br> は \u0002 で印を付け、隣り合うブロックの境目は1つの改行にまとめる。
  // 空の段落（<div>&nbsp;</div>）は空行として残す。
  function blockText(node) {
    if (!node) return "";
    if (node.nodeType === 3) return node.textContent.replace(/[ \t\n\r]+/g, " ");
    if (node.nodeType !== 1 || /^(SCRIPT|STYLE|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(node.tagName)) return "";
    if (node.tagName === "BR") return "\u0002";
    if (node.tagName === "IMG") return node.getAttribute("alt") || "";
    const text = [...node.childNodes].map(blockText).join("");
    return /^(P|DIV|LI|PRE|TR|H\d|TABLE|UL|OL)$/.test(node.tagName) ? `\u0001${text}\u0001` : text;
  }

  const cellText = (node) => blockText(node)
    .replace(/ *\u0001[ \u0001]*/g, "\n").replace(/\u0002/g, "\n").replace(/\u00a0/g, " ")
    .split("\n").map((line) => line.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();

  // 表の各行を、結合セル（colspan・rowspan）を展開した列の並びにする。
  function expandRows(rows, width) {
    const spans = [];
    return [...rows].map((row, rowIndex) => {
      const cells = [];
      spans.forEach((span, index) => {
        if (span?.remaining > 0) {
          cells[index] = span.cell;
          span.remaining -= 1;
        }
      });
      let index = 0;
      for (const cell of row.cells) {
        while (cells[index]) index += 1;
        const remaining = Math.max(1, cell.rowSpan || rows.length - rowIndex) - 1;
        for (let offset = 0; offset < Math.max(1, cell.colSpan || 1); offset += 1) {
          cells[index] = cell;
          spans[index] = { cell, remaining };
          index += 1;
        }
      }
      return width ? cells.slice(0, width) : cells;
    });
  }

  // 実際の成績一覧は見出しに並べ替え用の <script> を含むため、スクリプトを除いて読む。
  function headerNames(table) {
    const header = table?.tHead?.rows[0];
    if (!header) return [];
    return [...header.cells].flatMap((cell) => Array(Math.max(1, cell.colSpan || 1)).fill(cellText(cell).replace(/\s/g, "")));
  }

  // 科目の成績一覧から、クイズの行を読む。結果ページへのリンクが無い行は、取得済みの課題で
  // クイズと分かっているものだけを「選べない行」として残す。
  function parseGradeList(doc, knownTests = []) {
    const table = [...(doc?.querySelectorAll?.("table") || [])].find((item) => headerNames(item).includes("教材名"));
    if (!table) return null;
    const names = headerNames(table);
    const column = (name) => names.indexOf(name);
    const testTitles = new Set(array(knownTests).map((item) => normalize(item.title)).filter(Boolean));
    const rows = [];
    for (const body of table.tBodies) {
      for (const cells of expandRows(body.rows, names.length)) {
        const titleCell = cells[column("教材名")];
        if (!titleCell) continue;
        const link = titleCell.querySelector('a[href*="/plugin/"]');
        const href = link?.getAttribute("href") || "";
        const resultId = href.match(/\/plugin\/quiz\/result\/(\d+)/)?.[1] || "";
        const title = squash(cellText(titleCell));
        if (!title || (link && !resultId)) continue;
        if (!resultId && !testTitles.has(normalize(title))) continue;
        const attemptsText = cellText(cells[column("解答回数")]);
        const attempts = /^\d+$/.test(attemptsText) ? Number(attemptsText) : null;
        rows.push({
          lesson: squash(cellText(cells[column("ディレクトリ")])),
          title,
          resultId,
          attempts,
          reason: resultId ? "" : attempts === 0 ? "未受験" : "結果が公開されていません"
        });
      }
    }
    return rows;
  }

  // 結果ページの最初の読み込み getResult("pluginId", "classId", "id", "directoryId", "attendId", "result", 0) からIDを読む。
  function parseResultParams(html) {
    const match = String(html || "").match(/getResult\(\s*"(\d+)"\s*,\s*"(\d+)"\s*,\s*"(\d+)"\s*,\s*"(\d+)"\s*,\s*"(\d+)"\s*,\s*"(\d*)"/);
    if (!match) return null;
    const [, pluginId, classId, id, directoryId, attendId, result] = match;
    return { plugin_id: pluginId, classId, id, directory_id: directoryId, attend_id: attendId, result };
  }

  function markText(cell) {
    const src = cell?.querySelector("img")?.getAttribute("src") || "";
    if (/point_good/.test(src)) return "○";
    if (/point_worst|point_bad/.test(src)) return "×";
    if (/point_/.test(src)) return "△";
    return cellText(cell);
  }

  function linkedExplanation(doc, cells) {
    const link = cells.map((cell) => cell?.querySelector?.("a.open-follow[data-id]")).find(Boolean);
    const id = link?.getAttribute("data-id") || "";
    const source = id.startsWith("#") ? doc.getElementById(id.slice(1)) : null;
    return source ? cellText(source) : "";
  }

  // 受講履歴の1ページ（1回分の受験）を読む。列はクイズごとに有無が違うため、無い列は空にする。
  function parseResultList(doc) {
    const table = [...(doc?.querySelectorAll?.("table") || [])].find((item) => {
      const names = headerNames(item);
      return names.includes("問題番号") && names.includes("問題") && names.includes("解答");
    });
    const total = Number(squash(doc?.body?.textContent).match(/(\d+)\s*件中/)?.[1]) || 1;
    if (!table) return null;
    const names = headerNames(table);
    const column = (name) => names.indexOf(name);
    const rows = [];
    for (const body of table.tBodies) {
      for (const cells of expandRows(body.rows, names.length)) {
        const pick = (name) => column(name) >= 0 ? cells[column(name)] : null;
        if (!pick("問題番号") || !pick("問題")) continue;
        rows.push({
          "ページ": cellText(pick("ページ")),
          "問題番号": cellText(pick("問題番号")),
          "問題": cellText(pick("問題")),
          "正解": cellText(pick("正解")).replace(/^-{3}$/, ""),
          "解答": cellText(pick("解答")),
          "正誤": markText(pick("正誤")),
          "得点": cellText(pick("得点")).replace(/\s*点$/, ""),
          "解説": pick("解説") ? cellText(pick("解説")) : linkedExplanation(doc, cells),
          "先生からのコメント": cellText(pick("先生からのコメント") || pick("コメント"))
        });
      }
    }
    return { total, rows };
  }

  const tableRows = (records, columns) => [columns, ...records.map((record) => columns.map((name) => String(record[name] ?? "")))];

  function csvText(records, columns) {
    return tableRows(records, columns)
      .map((values) => values.map((value) => `"${value.replace(/"/g, '""')}"`).join(","))
      .join("\r\n") + "\r\n";
  }

  function looksLoggedOut(html) {
    return /id=["']?div-login-form|class=["'][^"']*\bpanel-login\b|name=["']?(?:login_id|password)\b/i.test(String(html || ""));
  }

  // ── 通信 ─────────────────────────────────────────
  function createClient({ origin, signal, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
    let count = 0;
    const parse = (html) => new DOMParser().parseFromString(html, "text/html");
    async function request(url, init = {}) {
      if (count > 0) await sleep(REQUEST_GAP_MS);
      count += 1;
      signal?.throwIfAborted?.();
      const response = await fetch(url, { credentials: "include", cache: "no-store", signal, ...init });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const html = await response.text();
      if (looksLoggedOut(html)) throw Object.assign(new Error("スタログにログインしていません。スタログにログインしてから、もう一度開いてください。"), { name: "QuizLoggedOut" });
      return html;
    }
    return {
      async gradeList(classId, knownTests) {
        let html = await request(`${origin}/lms/`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
          body: new URLSearchParams({ action: "glexa_ajax_class_grade_list", class_id: String(classId) })
        });
        try {
          const data = JSON.parse(html);
          html = typeof data === "string" ? data : data?.html || data?.result?.html || html;
        } catch {
          // HTML 断片はそのまま使う。
        }
        return parseGradeList(parse(html), knownTests);
      },
      // 1つのクイズの最新の受験を読む。受講履歴は新しい受験から並ぶ（1ページ目の得点が成績一覧の
      // 最新の得点と一致する）ため、1ページ目だけを読む。結果を表示できない場合は null。
      async latestAttempt(resultId) {
        const params = parseResultParams(await request(`${origin}/lms/plugin/quiz/result/${encodeURIComponent(resultId)}/`));
        if (!params) return null;
        const url = new URL("/lms/", origin);
        url.search = new URLSearchParams({ action: "plugin_quiz_ajax_result_list", ...params, p: "1" });
        return parseResultList(parse(await request(url)));
      }
    };
  }

  // ── 保存 ─────────────────────────────────────────
  const Rules = globalThis.StudylogDownloadRules;
  const Sheet = globalThis.StudylogSheetRules;
  const Destination = globalThis.StudylogSaveDestination;
  const downloadError = (message) => Object.assign(new Error(message), { name: "QuizDownloadError" });

  async function baseFolder() {
    const local = globalThis.chrome?.storage?.local;
    const stored = local ? await local.get(Rules.SETTINGS_KEY).catch(() => ({})) : {};
    return Rules.folderOf(stored?.[Rules.SETTINGS_KEY]);
  }

  // content は CSV の文字列か .xlsx のバイト列。folder は「保存先を指定」で選んだフォルダーで、null なら Chromeのダウンロードに保存する。
  async function writeFile(folder, directory, filename, content, signal) {
    if (folder) {
      return Destination.write(folder, { directory, filename, content }, signal).catch((error) => {
        throw signal.aborted ? error : downloadError(error.message);
      });
    }
    if (!globalThis.chrome?.runtime?.sendMessage) throw downloadError("この画面からは保存できません。");
    const url = typeof content === "string" ? Rules.dataUrl(content, "text/csv") : Sheet.xlsxDataUrl(content);
    const result = await chrome.runtime.sendMessage({ type: "studylog-bridge:download", url, directory, filename });
    if (!result?.ok) throw downloadError(result?.error || "ファイルを保存できませんでした。");
    return result.filename || filename;
  }

  // CSVはExcelで日本語を読めるようBOMを付ける。
  const csvContent = (records, columns) => `\ufeff${csvText(records, columns)}`;
  // 「(K)課題」のように同名のクイズが回ごとにあるため、授業回を先頭に付ける。
  const quizName = (quiz) => [quiz.lesson, quiz.title].filter(Boolean).join("_");

  function attemptRecords(quiz, attempt) {
    return attempt.rows.map((row) => ({ "授業回": quiz.lesson, "授業日": quiz.date || "", "クイズ名": quiz.title, ...row }));
  }

  // 成績一覧の「ディレクトリ」は授業回の名前なので、取得済みの授業回と名前で結び付けて授業日を出す。
  // 名前で決まらないときは、取得済みの課題の名前からその課題の授業回をたどる（1つに決まるときだけ）。
  function attachLessonDates(rows, lessons = [], items = []) {
    const byName = new Map();
    array(lessons).forEach((lesson) => {
      const name = normalize(lesson.title);
      if (!name) return;
      byName.set(name, byName.has(name) && byName.get(name) !== lesson ? null : lesson);
    });
    const byDirectory = new Map(array(lessons).map((lesson) => [String(lesson.directoryId), lesson]));
    // 課題名 → 授業回ID の索引を先に作り、クイズ1件ごとに課題を走査しない。
    const directoriesByTitle = new Map();
    array(items).forEach((item) => {
      if (!item.directoryId) return;
      const title = normalize(item.title);
      if (!directoriesByTitle.has(title)) directoriesByTitle.set(title, new Set());
      directoriesByTitle.get(title).add(String(item.directoryId));
    });
    return rows.map((row) => {
      let lesson = byName.get(normalize(row.lesson));
      if (!lesson) {
        const directories = [...(directoriesByTitle.get(normalize(row.title)) || [])];
        if (directories.length === 1) lesson = byDirectory.get(directories[0]);
      }
      return { ...row, date: lesson?.date || "", dateLabel: lesson?.dateLabel || "" };
    });
  }

  // ── 画面 ─────────────────────────────────────────
  let active = null;

  function open({ courses = [], course = "", knownTests = [], lessons = [], items = [], origin, anchor } = {}) {
    if (active?.open) return;
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-quiz-bulk-export";
    dialog.setAttribute("aria-labelledby", "studylog-quiz-bulk-title");
    dialog.innerHTML = `
      <header><div><h2 id="studylog-quiz-bulk-title">クイズの解答をまとめて保存</h2></div><button type="button" data-close aria-label="閉じる">×</button></header>
      <div class="quiz-bulk-body" data-controls>
        <label class="quiz-bulk-course">科目 <select data-course aria-label="科目"></select></label>
        <div class="quiz-bulk-list-head"><label><input type="checkbox" data-all> 選べるクイズをすべて選択</label><span data-summary></span></div>
        <div class="quiz-bulk-list" data-list></div>
        <fieldset><legend>ファイル形式</legend>
          <label><input type="radio" name="quiz-bulk-format" value="csv" checked> CSV</label>
          <label><input type="radio" name="quiz-bulk-format" value="xlsx"> Excel（.xlsx）</label>
        </fieldset>
        <fieldset><legend>分け方</legend>
          <label><input type="radio" name="quiz-bulk-mode" value="merge" checked> <span data-mode-label="merge"></span></label>
          <label><input type="radio" name="quiz-bulk-mode" value="split"> <span data-mode-label="split"></span></label>
        </fieldset>
        <fieldset data-destination-field><legend>保存先</legend></fieldset>
        <p class="quiz-bulk-note" data-hint></p>
      </div>
      <footer><span data-count></span><button type="button" class="primary-button" data-export>保存</button></footer>
      <p class="quiz-bulk-status" role="status" data-status></p>`;
    const query = (selector) => dialog.querySelector(selector);
    const courseSelect = query("[data-course]");
    courseSelect.append(new Option("科目を選んでください", ""), ...courses.map((entry) => new Option(entry.label, entry.value)));
    courseSelect.value = courses.some((entry) => entry.value === course) ? course : "";

    let quizzes = [];
    let loading = null;
    let busy = false;
    let folder = Rules.DEFAULT_FOLDER;
    let saveAbort = null;
    const courseLabel = () => courses.find((entry) => entry.value === courseSelect.value)?.label || "科目";
    const selected = () => [...dialog.querySelectorAll("[data-quiz]:checked")].map((input) => quizzes[Number(input.value)]);
    const mode = () => query('[name="quiz-bulk-mode"]:checked').value;
    const format = () => query('[name="quiz-bulk-format"]:checked').value;
    const setStatus = (text) => { query("[data-status]").textContent = text; };
    const target = Destination.create({ onChange: () => update(), onPick: () => setStatus(""), onError: setStatus });
    query("[data-destination-field]").append(target.element);

    function update() {
      const choosable = quizzes.filter((quiz) => quiz.resultId).length;
      const count = selected().length;
      query("[data-all]").checked = choosable > 0 && count === choosable;
      query("[data-all]").indeterminate = count > 0 && count < choosable;
      query("[data-all]").disabled = !choosable || busy;
      query("[data-count]").textContent = quizzes.length ? `${count} / ${choosable}件を選択` : "";
      query("[data-export]").disabled = busy || !count || target.missing();
      const place = target.toFolder() ? target.folderName() || "（フォルダー未選択）" : ["ダウンロード", folder].filter(Boolean).join(" / ");
      const xlsx = format() === "xlsx";
      query('[data-mode-label="merge"]').textContent = xlsx ? "1つのシートにまとめる" : "1つのCSVにまとめる";
      query('[data-mode-label="split"]').textContent = xlsx ? "クイズごとにシートを分ける" : "クイズごとに別のCSVにする";
      query("[data-export]").textContent = xlsx ? "Excelで保存" : "CSVを保存";
      query("[data-hint]").textContent = mode() === "merge"
        ? `「${place}」に「${courseLabel()}_クイズ解答.${xlsx ? "xlsx" : "csv"}」として保存します。先頭に授業回・授業日・クイズ名の列が付きます。`
        : xlsx ? `「${place}」に「${courseLabel()}_クイズ別解答.xlsx」を1つ保存し、クイズごとのシート（授業回_クイズ名）に分けます。`
        : `「${place} / ${courseLabel()}」に「授業回_クイズ名_解答.csv」を1件ずつ保存します。同名のファイルは上書きしません。`;
    }

    function renderList() {
      const list = query("[data-list]");
      list.replaceChildren();
      quizzes.forEach((quiz, index) => {
        const label = document.createElement("label");
        label.className = `quiz-bulk-item${quiz.resultId ? "" : " is-disabled"}`;
        const input = document.createElement("input");
        input.type = "checkbox";
        input.value = String(index);
        input.dataset.quiz = "";
        input.disabled = !quiz.resultId;
        input.checked = Boolean(quiz.resultId);
        const date = document.createElement("span");
        date.className = `quiz-bulk-date${quiz.dateLabel ? "" : " is-unknown"}`;
        date.textContent = quiz.dateLabel || "日付不明";
        date.title = quiz.dateLabel ? "授業の実施日" : "取得済みの授業回に授業日がありません";
        const lesson = document.createElement("span");
        lesson.className = "quiz-bulk-lesson";
        lesson.textContent = quiz.lesson;
        const title = document.createElement("span");
        title.className = "quiz-bulk-title";
        title.textContent = quiz.title;
        const meta = document.createElement("span");
        meta.className = "quiz-bulk-meta";
        meta.textContent = quiz.error || quiz.reason || (quiz.attempts > 1 ? `${quiz.attempts}回中の最新` : "");
        if (quiz.error) meta.classList.add("is-error");
        label.append(input, date, lesson, title, meta);
        list.append(label);
      });
      const choosable = quizzes.filter((quiz) => quiz.resultId).length;
      query("[data-summary]").textContent = quizzes.length ? `クイズ ${quizzes.length}件（選べるもの ${choosable}件）` : "";
      update();
    }

    async function loadCourse() {
      loading?.abort();
      quizzes = [];
      setStatus("");
      const classId = courseSelect.value;
      if (!classId) {
        renderList();
        query("[data-list]").innerHTML = `<p class="quiz-bulk-empty">科目を選ぶと、その科目のクイズが表示されます。</p>`;
        return;
      }
      const controller = new AbortController();
      loading = controller;
      query("[data-list]").innerHTML = `<p class="quiz-bulk-empty">成績一覧を読み込んでいます…</p>`;
      update();
      try {
        const tests = array(knownTests).filter((item) => String(item.classId) === classId);
        const rows = await createClient({ origin, signal: controller.signal }).gradeList(classId, tests);
        if (controller.signal.aborted) return;
        if (!rows) throw new Error("成績一覧の形式を確認できませんでした。");
        quizzes = attachLessonDates(rows, array(lessons).filter((lesson) => String(lesson.classId) === classId), array(items).filter((item) => String(item.classId) === classId));
        renderList();
        if (!rows.length) query("[data-list]").innerHTML = `<p class="quiz-bulk-empty">この科目には、結果を読めるクイズがありません。</p>`;
      } catch (error) {
        if (controller.signal.aborted) return;
        query("[data-list]").innerHTML = "";
        const message = document.createElement("p");
        message.className = "quiz-bulk-empty is-error";
        message.textContent = error.name === "QuizLoggedOut" ? error.message : `クイズの一覧を読み込めませんでした。${error.message}`;
        query("[data-list]").append(message);
        update();
      }
    }

    async function exportFiles() {
      const targets = selected();
      if (busy || !targets.length || target.missing()) return;
      const wantsFolder = target.toFolder();
      // 保存先のフォルダーは、許可を待つ間に指定されることがある。許可が出てから読み直す。
      let destination = null;
      busy = true;
      saveAbort = new AbortController();
      query("[data-controls]").setAttribute("inert", "");
      update();
      const client = createClient({ origin, signal: saveAbort.signal });
      const done = [];
      const failed = [];
      try {
        // 許可の確認は利用者の操作が有効なうちに出す必要があるため、解答の取得より先に行う。
        if (wantsFolder) {
          if (!await target.allow(saveAbort.signal, () => setStatus("保存の許可用のウィンドウを開きました。そこで許可してください。"))) throw downloadError(Destination.DENIED);
          destination = target.folder();
        }
        for (const [index, quiz] of targets.entries()) {
          setStatus(`${index + 1} / ${targets.length}件目「${quiz.title}」を読み込んでいます…`);
          quiz.error = "";
          try {
            const attempt = await client.latestAttempt(quiz.resultId);
            if (!attempt?.rows.length) throw new Error("解答を表示できません");
            done.push({ quiz, records: attemptRecords(quiz, attempt) });
          } catch (error) {
            if (error.name === "AbortError" || error.name === "QuizLoggedOut") throw error;
            quiz.error = error.message === "解答を表示できません" ? "解答を表示できません" : "読み込めませんでした";
            failed.push(quiz);
          }
        }
        if (!done.length) throw Object.assign(new Error("選んだクイズの解答を読み込めませんでした。"), { name: "QuizNothing" });
        // 指定したフォルダーには、その直下に保存する。
        const directory = destination ? [] : [await baseFolder()];
        const rowCount = done.reduce((total, item) => total + item.records.length, 0);
        const place = (folders) => [destination ? destination.name : "ダウンロード", ...folders.filter(Boolean)].join(" / ");
        const save = (folders, filename, content) => writeFile(destination, folders, filename, content, saveAbort.signal);
        const xlsx = format() === "xlsx";
        if (mode() === "merge") {
          setStatus("保存しています…");
          const records = done.flatMap((item) => item.records);
          const name = xlsx
            ? await save(directory, `${courseLabel()}_クイズ解答.xlsx`, await Sheet.xlsx([{ name: courseLabel(), rows: tableRows(records, ALL_COLUMNS) }]))
            : await save(directory, `${courseLabel()}_クイズ解答.csv`, csvContent(records, ALL_COLUMNS));
          setStatus(`${done.length}件のクイズ（${rowCount}行）を「${place(directory)} / ${name.split("/").pop()}」に保存しました。`);
        } else if (xlsx) {
          setStatus("保存しています…");
          const sheets = done.map((item) => ({ name: quizName(item.quiz), rows: tableRows(item.records, FILE_COLUMNS) }));
          const name = await save(directory, `${courseLabel()}_クイズ別解答.xlsx`, await Sheet.xlsx(sheets));
          setStatus(`${done.length}件のクイズを、シートに分けて「${place(directory)} / ${name.split("/").pop()}」に保存しました。`);
        } else {
          const split = [...directory, courseLabel()];
          for (const [index, item] of done.entries()) {
            setStatus(`CSVを保存しています…（${index + 1} / ${done.length}）`);
            await save(split, `${quizName(item.quiz)}_解答.csv`, csvContent(item.records, FILE_COLUMNS));
          }
          setStatus(`${done.length}件のCSVを「${place(split)}」に保存しました。`);
        }
        if (failed.length) query("[data-status]").textContent += ` 読み込めなかった${failed.length}件（${failed.map((quiz) => `「${quiz.title}」`).join("")}）は含めていません。`;
      } catch (error) {
        setStatus(error.name === "AbortError" ? "保存を中止しました。"
          : ["QuizLoggedOut", "QuizNothing", "QuizDownloadError"].includes(error.name) ? error.message
          : "保存できませんでした。もう一度お試しください。");
      } finally {
        target.release();
        busy = false;
        saveAbort = null;
        query("[data-controls]").removeAttribute("inert");
        const status = query("[data-status]").textContent;
        renderList();
        setStatus(status);
      }
    }

    dialog.addEventListener("change", (event) => {
      if (event.target === courseSelect) return loadCourse();
      if (event.target.matches("[data-all]")) dialog.querySelectorAll("[data-quiz]:not(:disabled)").forEach((input) => { input.checked = event.target.checked; });
      update();
    });
    query("[data-close]").addEventListener("click", () => dialog.close());
    query("[data-export]").addEventListener("click", () => exportFiles());
    dialog.addEventListener("close", () => {
      loading?.abort();
      saveAbort?.abort();
      dialog.remove();
      if (active === dialog) active = null;
      if (anchor?.isConnected) anchor.focus();
    });
    document.body.append(dialog);
    active = dialog;
    dialog.showModal();
    loadCourse();
    baseFolder().then((value) => { folder = value; if (dialog.open) update(); }).catch(() => {});
  }

  globalThis.StudylogQuizBulkExport = Object.freeze({ open, attachLessonDates, parseGradeList, parseResultParams, parseResultList, csvText, ALL_COLUMNS, FILE_COLUMNS });
})();
