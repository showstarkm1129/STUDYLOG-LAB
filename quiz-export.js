(() => {
  "use strict";

  const columns = ["問題番号", "問題", "正解", "解答", "解説"];
  const resultColumns = ["ページ", ...columns];
  const questionColumns = ["ページ", "番号", "問題文", "回答群", "記述した解答"];
  const writtenTypes = new Set(["text", "search", "number", "email", "url", "tel"]);
  const cellText = cell => (cell?.innerText || "").replace(/\r\n?/g, "\n").trim();
  let active;

  function questionText(node) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE || /^(INPUT|TEXTAREA|SELECT|BUTTON|SCRIPT|STYLE)$/.test(node.tagName)) return "";
    if (node.tagName === "BR") return "\n";
    if (node.tagName === "IMG") return node.getAttribute("alt") || node.getAttribute("src") || "";
    const text = [...node.childNodes].map(questionText).join("");
    return /^(P|DIV|LI|PRE|TR)$/.test(node.tagName) ? `\n${text}\n` : text;
  }

  const cleanQuestionText = node => questionText(node).replace(/[ \t]*\n[ \t]*/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

  function currentQuestionPage(form) {
    const doc = form.ownerDocument;
    const scripts = [...doc.scripts].map(script => script.textContent).join("\n");
    // page_numberは「次へ」の送信先を指す場合があるため、実際の表示ページを優先する。
    return scripts.match(/function\s+loadQuestions\s*\([^)]*\)[\s\S]*?params\s*:\s*\{[^}]*\bpage_number\s*:\s*(\d+)/)?.[1]
      || doc.title.match(/\((\d+)\s*\/\s*\d+\)\s*\|\s*Quiz/)?.[1]
      || scripts.match(/\$\(['"]#prev_page_number['"]\)\.val\(\s*(\d+)\s*\)/)?.[1]
      || form.querySelector('[name="prev_page_number"]')?.value
      || form.querySelector('[name="page_number"]')?.value;
  }

  function readQuestions(form, pageNumber) {
    const page = String(pageNumber || currentQuestionPage(form) || "");
    if (!/^\d+$/.test(page)) return null;
    const introduction = [...form.querySelectorAll(".qtype-1 .div-instructions")].map(cleanQuestionText).filter(Boolean).join("\n\n");
    const rows = [];
    for (const question of form.querySelectorAll('.do_table[class*="question_"]')) {
      const controls = [...question.querySelectorAll('[name^="answers["]')];
      if (!controls.length) continue;
      const numberCell = question.closest("tr")?.cells[0];
      const number = numberCell !== question ? cleanQuestionText(numberCell) : String(rows.length + 1);
      const instruction = cleanQuestionText(question.querySelector(".div-instructions"));
      if (!instruction) continue;
      const choices = controls.filter(control => ["radio", "checkbox"].includes(control.type));
      const selects = controls.filter(control => control.tagName === "SELECT");
      // 記述式の入力欄だけを対象にする。選択状態や非表示値は出力しない。
      const written = controls.filter(control => control.tagName === "TEXTAREA" || (control.tagName === "INPUT" && writtenTypes.has(control.type)))
        .map(control => control.value.replace(/\r\n?/g, "\n").trim()).filter(Boolean).join("\n\n");
      let answers;
      if (choices.length) {
        answers = choices.map(control => cleanQuestionText(control.labels?.[0] || control.closest("label") || control.parentElement)).join("\n");
      } else if (selects.length) {
        answers = selects.map(control => [...control.options].filter(option => !option.disabled && option.getAttribute("value") !== "").map(cleanQuestionText).join("\n")).join("\n\n");
      } else {
        answers = controls.some(control => control.type === "file") ? "ファイル回答" : "記述式";
      }
      rows.push({ page, values: [page, number, [introduction, instruction].filter(Boolean).join("\n\n"), answers, written] });
    }
    return rows.length ? { rows } : null;
  }

  function questionPages(form, currentPage) {
    // ページ本来の問題一覧取得と同じIDを使用する。フォーム全体や解答値は送信しない。
    const loader = [...document.scripts].map(script => script.textContent)
      .find(text => /function\s+loadQuestions\s*\(/.test(text) && text.includes("plugin_quiz_student_ajax_page_question_list"));
    const block = loader?.match(/function\s+loadQuestions\s*\([^)]*\)[\s\S]*?params\s*:\s*\{([^}]+)\}/)?.[1];
    const params = {};
    for (const key of ["quiz_id", "content_id", "plugin_id"]) {
      const value = block?.match(new RegExp(`\\b${key}\\s*:\\s*(\\d+)\\b`))?.[1];
      if (!value) return { pages: [currentPage], params: null };
      params[key] = value;
    }
    // 画面に移動先として提示されたページだけを対象にする。
    const pages = [...new Set([currentPage, ...[...form.querySelectorAll(".a-move-page[page_number]")]
      .filter(link => !link.closest('.disabled, [aria-disabled="true"]'))
      .map(link => link.getAttribute("page_number")).filter(page => /^\d+$/.test(page))])]
      .sort((a, b) => Number(a) - Number(b));
    return { pages, params };
  }

  async function fetchQuestionDocument(params, page) {
    try {
      const url = new URL("/lms/", location.origin);
      url.search = new URLSearchParams({ action: "plugin_quiz_student_ajax_page_question_list", ...params, page_number: page });
      const response = await fetch(url, { credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok || response.redirected) throw new Error("取得失敗");
      // HTMLは画面に挿入しない。取得先のスクリプト・保存・ページ移動処理を実行しない。
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const form = doc.querySelector("#form-answers");
      if (!form || currentQuestionPage(form) !== page) throw new Error("異なるページ");
      return form;
    } catch {
      throw Object.assign(new Error(`ページ ${page} の問題を取得できませんでした。再度試すか、このページを選択から外してください。`), { name: "QuizPageReadError" });
    }
  }

  async function fetchQuestionPage(params, page) {
    const form = await fetchQuestionDocument(params, page);
    const result = readQuestions(form, page);
    if (!result) {
      throw Object.assign(new Error(`ページ ${page} の問題を取得できませんでした。再度試すか、このページを選択から外してください。`), { name: "QuizPageReadError" });
    }
    return result.rows;
  }

  function linkedExplanation(cells) {
    const link = cells.map(cell => cell?.querySelector("a.open-follow[data-id]")).find(Boolean);
    const id = link?.getAttribute("data-id");
    const source = id?.startsWith("#") ? document.getElementById(id.slice(1)) : null;
    if (!source) return "";
    // 結果ページの解説は非表示のダイアログ内にあり、innerTextでは改行が失われる。
    const copy = source.cloneNode(true);
    copy.querySelectorAll("br").forEach(node => node.replaceWith("\n"));
    copy.querySelectorAll("p, div, li, tr").forEach(node => node.append("\n"));
    return copy.textContent.replace(/\r\n?/g, "\n").trim();
  }

  function readResults(table) {
    const header = table.tHead?.rows[0];
    if (!header) return null;
    const names = [...header.cells].map(cell => cell.textContent.replace(/\s/g, ""));
    const indices = columns.map(name => names.indexOf(name));
    const pageIndex = names.indexOf("ページ");
    if (pageIndex < 0 || indices.slice(0, 4).includes(-1)) return null;
    const linked = indices[4] < 0;
    if (linked && !table.querySelector("a.open-follow[data-id]")) return null;

    // ページ番号や複数の解答にまたがる結合セルを、各行の列位置へ展開する。
    const rows = [];
    for (const body of table.tBodies) {
      const spans = [];
      for (const [rowIndex, row] of [...body.rows].entries()) {
        const cells = [];
        spans.forEach((span, index) => {
          if (span.remaining > 0) {
            cells[index] = span.cell;
            span.remaining--;
          }
        });
        let index = 0;
        for (const cell of row.cells) {
          while (cells[index]) index++;
          const remaining = (cell.rowSpan || body.rows.length - rowIndex) - 1;
          for (let offset = 0; offset < cell.colSpan; offset++) {
            cells[index] = cell;
            spans[index++] = { cell, remaining };
          }
        }
        if (cells.length !== names.length || indices.slice(0, 4).some(i => !cells[i])) continue;
        const page = cellText(cells[pageIndex]);
        if (page) rows.push({ page, values: [
          page,
          ...indices.slice(0, 4).map(i => cellText(cells[i])),
          linked ? linkedExplanation(cells) : cellText(cells[indices[4]])
        ] });
      }
    }
    return rows.length ? { rows } : null;
  }

  const tableRows = (rows, headings) => [headings, ...rows.map(row => row.values)];

  function csvText(table) {
    return table.map(values => values.map(value => `"${value.replace(/"/g, '""')}"`).join(",")).join("\r\n") + "\r\n";
  }

  // 保存の形式。copy はタブ区切り（とHTMLの表）でクリップボードへ入れ、表計算ソフトに貼り付けると列に分かれる。
  const FORMATS = {
    csv: { label: "CSVで保存", action: "CSVを保存", extension: "csv" },
    xlsx: { label: "Excel（.xlsx）で保存", action: "Excelで保存", extension: "xlsx" },
    copy: { label: "表をコピー", action: "表をコピー" }
  };

  // 保存先は save-destination.js の2択。Chromeのダウンロードでは、配布物の一括保存でフォルダー名を決めていれば、その中に保存する。
  const Rules = globalThis.StudylogDownloadRules;
  const Destination = globalThis.StudylogSaveDestination;
  const Sheet = globalThis.StudylogSheetRules;

  async function baseFolder() {
    const stored = await chrome.storage.local.get(Rules.SETTINGS_KEY).catch(() => ({}));
    return Rules.folderOf(stored?.[Rules.SETTINGS_KEY]);
  }

  const downloadError = message => Object.assign(new Error(message), { name: "QuizDownloadError" });

  // folder は「保存先を指定」で選んだフォルダー。null なら Chromeのダウンロードに保存する。
  async function writeTable(folder, title, table, format, suffix = "解答") {
    const base = (title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/g, "").slice(0, 100) || "Quiz") + `_${suffix}`;
    const filename = `${base}.${FORMATS[format].extension}`;
    // CSVはExcelで日本語を読めるようBOMを付ける。.xlsxはシート名を「解答」「問題」にする。
    const content = format === "xlsx" ? await Sheet.xlsx([{ name: suffix, rows: table }]) : `\ufeff${csvText(table)}`;
    if (folder) {
      const name = await Destination.write(folder, { filename, content }).catch(error => { throw downloadError(error.message); });
      return { name, path: folder.name };
    }
    const directory = [await baseFolder()];
    const url = format === "xlsx" ? Sheet.xlsxDataUrl(content) : Rules.dataUrl(content, "text/csv");
    // 同名のファイルは上書きせず、連番で保存する（Chromeが「名前 (1).csv」にする）。
    const result = await chrome.runtime.sendMessage({ type: "studylog-bridge:download", url, directory, filename });
    if (!result) throw downloadError("拡張機能が応答しません。ページを再読み込みしてください。");
    if (!result.ok) throw downloadError(result.error || "ファイルを保存できませんでした。");
    return { name: result.filename || filename, path: ["ダウンロード", ...directory.filter(Boolean)].join(" / ") };
  }

  // HTMLの表も入れると、セル内の改行が貼り付け先で保たれる。使えない環境ではタブ区切りの文字列だけを入れる。
  async function copyTable(table) {
    const tsv = Sheet.tsvText(table);
    if (typeof ClipboardItem === "function" && navigator.clipboard.write) {
      await navigator.clipboard.write([new ClipboardItem({
        "text/plain": new Blob([tsv], { type: "text/plain" }),
        "text/html": new Blob([Sheet.htmlTable(table)], { type: "text/html" })
      })]);
    } else {
      await navigator.clipboard.writeText(tsv);
    }
    return tsv;
  }

  function openExport(table, button, questions = false) {
    if (active.dialog?.open) return;
    const result = questions ? readQuestions(table) : readResults(table);
    if (!result) return;
    const title = document.querySelector("h1")?.textContent.trim() || "Quiz";
    const currentPages = [...new Set(result.rows.map(row => row.page))];
    const context = questions ? questionPages(table, currentPages[0]) : null;
    const pages = context?.pages || currentPages;
    const rowsByPage = new Map(currentPages.map(page => [page, result.rows.filter(row => row.page === page)]));
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-quiz-export";
    dialog.setAttribute("aria-labelledby", "studylog-quiz-export-title");
    dialog.innerHTML = `
      <header><div><h2 id="studylog-quiz-export-title">解答を保存</h2><p data-title></p></div><button type="button" data-close aria-label="閉じる">×</button></header>
      <p class="studylog-quiz-export-note">ページ・問題番号・問題・正解・解答・解説を、1つの表にまとめます。</p>
      <fieldset data-controls>
        <fieldset><legend>保存するページ</legend>
          <label class="studylog-quiz-export-all"><input type="checkbox" data-all checked> 全ページを選択</label>
          <div class="studylog-quiz-export-pages" data-pages></div>
        </fieldset>
        <fieldset><legend>保存方法</legend><div class="studylog-quiz-export-modes">
          ${Object.entries(FORMATS).map(([value, format]) => `<label><input type="radio" name="studylog-quiz-export-mode" value="${value}"${value === "csv" ? " checked" : ""}> ${format.label}</label>`).join("")}
        </div></fieldset>
        <fieldset data-destination-field><legend>保存先</legend></fieldset>
        <p class="studylog-quiz-export-note" data-hint></p>
        <footer><span data-count></span><button type="button" data-export></button></footer>
      </fieldset>
      <p role="status" data-status></p>
      <div data-fallback hidden><label>コピーできない場合は、以下を選択してコピーしてください。<textarea readonly aria-label="コピーする表"></textarea></label></div>`;
    const query = selector => dialog.querySelector(selector);
    if (questions) {
      query("h2").textContent = "問題を保存";
      query(".studylog-quiz-export-note").textContent = "ページ・番号・問題文・回答群・記述した解答を保存します。選択した解答は含みません。"
        + (pages.length > 1 ? "" : " 現在のページを保存します。");
    }
    query("[data-title]").textContent = title;
    for (const page of pages) {
      const label = document.createElement("label");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = true;
      checkbox.value = page;
      checkbox.dataset.page = "";
      label.append(checkbox, ` ページ ${page}`);
      query("[data-pages]").append(label);
    }
    let busy = false;
    let folder = Rules.DEFAULT_FOLDER;
    const selectedPages = () => [...dialog.querySelectorAll("[data-page]:checked")].map(input => input.value);
    const selectedRows = () => selectedPages().flatMap(page => rowsByPage.get(page) || []);
    const collectRows = async () => {
      for (const page of selectedPages()) {
        if (rowsByPage.has(page)) continue;
        query("[data-status]").textContent = `ページ ${page} の問題を取得しています…`;
        rowsByPage.set(page, await fetchQuestionPage(context.params, page));
      }
      return selectedRows();
    };
    const format = () => query('[name="studylog-quiz-export-mode"]:checked').value;
    const target = Destination.create({ onChange: () => update(), onPick: () => { query("[data-status]").textContent = ""; }, onError: message => { query("[data-status]").textContent = message; } });
    query("[data-destination-field]").append(target.element);
    const update = () => {
      const selected = dialog.querySelectorAll("[data-page]:checked").length;
      query("[data-all]").checked = selected === pages.length;
      query("[data-all]").indeterminate = selected > 0 && selected < pages.length;
      const pending = selectedPages().some(page => !rowsByPage.has(page));
      query("[data-count]").textContent = `${selected} / ${pages.length}ページ` + (pending ? "（保存時に取得）" : `・${selectedRows().length}行`);
      query("[data-export]").textContent = FORMATS[format()].action;
      // コピーではファイルを作らないが、欄は消さずに押せなくするだけにする（下の保存ボタンの位置を動かさない）。
      query("[data-destination-field]").disabled = format() === "copy";
      query("[data-export]").disabled = !selected || (format() !== "copy" && target.missing());
      const place = target.missing() ? target.missingMessage()
        : target.toFolder() && !target.folderName() ? "保存を押すと、保存先を指定するウィンドウが開きます。"
        : `「${target.toFolder() ? target.folderName() : ["ダウンロード", folder].filter(Boolean).join(" / ")}」に保存します。同名のファイルは上書きしません。`;
      query("[data-hint]").textContent = format() === "copy" ? "選んだページの表をコピーします。Excel や Googleスプレッドシートに貼り付けると、列に分かれます。"
        : place;
    };
    dialog.addEventListener("change", event => {
      if (event.target.matches("[data-all]")) {
        dialog.querySelectorAll("[data-page]").forEach(input => { input.checked = event.target.checked; });
      }
      query("[data-fallback]").hidden = true;
      query("[data-status]").textContent = "";
      update();
    });
    query("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("cancel", event => { if (busy) event.preventDefault(); });
    dialog.addEventListener("close", () => {
      target.release();
      dialog.remove();
      if (active?.dialog === dialog) active.dialog = null;
      if (button.isConnected) button.focus();
    });
    const exportTable = async () => {
      if (busy) return;
      const chosen = format();
      if (!selectedPages().length || (chosen !== "copy" && target.missing())) return;
      const toFolder = chosen !== "copy" && target.toFolder();
      // 保存先のフォルダーは、許可を待つ間に指定されることがある。許可が出てから読み直す。
      let destination = null;
      busy = true;
      query("[data-controls]").disabled = true;
      query("[data-close]").disabled = true;
      query("[data-fallback]").hidden = true;
      const status = query("[data-status]");
      try {
        // 許可の確認は利用者の操作が有効なうちに出す必要があるため、問題の取得より先に行う。
        if (toFolder) {
          if (!await target.allow(undefined, () => { status.textContent = "保存の許可用のウィンドウを開きました。そこで許可してください。"; })) {
            status.textContent = Destination.DENIED;
            return;
          }
          destination = target.folder();
        }
        const rows = await collectRows();
        const table = tableRows(rows, questions ? questionColumns : resultColumns);
        if (chosen !== "copy") {
          status.textContent = "保存しています…";
          const saved = await writeTable(destination, title, table, chosen, questions ? "問題" : "解答");
          status.textContent = `${rows.length}行を「${saved.path} / ${saved.name}」に保存しました。`;
        } else {
          try {
            await copyTable(table);
            status.textContent = `${rows.length}行の表をコピーしました。`;
          } catch {
            query("[data-fallback]").hidden = false;
            const textarea = query("textarea");
            textarea.value = Sheet.tsvText(table);
            textarea.focus();
            textarea.select();
            status.textContent = "クリップボードにアクセスできませんでした。表示した表（タブ区切り）を手動でコピーできます。";
          }
        }
      } catch (error) {
        status.textContent = error.name === "AbortError" ? "保存をキャンセルしました。"
          : error.name === "QuizPageReadError" ? error.message
          : error.name === "QuizDownloadError" ? error.message
          : "保存できませんでした。もう一度お試しください。";
      } finally {
        busy = false;
        query("[data-controls]").disabled = false;
        query("[data-close]").disabled = false;
        update();
      }
    };
    query("[data-export]").addEventListener("click", () => exportTable());
    document.body.append(dialog);
    active.dialog = dialog;
    update();
    dialog.showModal();
    baseFolder().then(value => {
      folder = value;
      if (dialog.open) update();
    }).catch(() => {});
  }

  function findQuizTarget() {
    const questionForm = document.querySelector("#form-answers");
    const questionData = questionForm && readQuestions(questionForm);
    if (questionData) return { table: questionForm, questions: true };
    const resultTable = [...document.querySelectorAll("table")].find(table => readResults(table));
    return resultTable ? { table: resultTable, questions: false } : null;
  }

  function ensureToolbar(table) {
    const host = table.closest(".table-responsive") || table;
    const prev = host.previousElementSibling;
    if (prev?.id === "studylog-quiz-export-toolbar") return prev;
    document.getElementById("studylog-quiz-export-toolbar")?.remove();
    const toolbar = document.createElement("div");
    toolbar.id = "studylog-quiz-export-toolbar";
    // 横スクロール領域の外に置き、見出しの高さや列幅を変えずに表の直上へ揃える。
    host.before(toolbar);
    return toolbar;
  }

  function pruneToolbar(toolbar) {
    if (toolbar?.isConnected && !toolbar.children.length) toolbar.remove();
  }

  function clear() {
    if (!active) return;
    active.dialog?.remove();
    active.button?.remove();
    pruneToolbar(active.toolbar);
    active = null;
  }

  function install() {
    const target = findQuizTarget();
    if (!target) {
      clear();
      return;
    }
    const toolbar = ensureToolbar(target.table);
    if (active?.table === target.table && active.button.isConnected && active.toolbar === toolbar) return;
    clear();
    const button = document.createElement("button");
    button.id = "studylog-quiz-export-button";
    button.type = "button";
    button.textContent = "CSV・Excel保存";
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => openExport(target.table, button, target.questions));
    toolbar.append(button);
    active = { button, toolbar, table: target.table, dialog: null };
  }

  globalThis.StudylogQuizExport = {
    install,
    clear,
    findQuizTarget,
    ensureToolbar,
    pruneToolbar,
    cleanQuestionText,
    currentQuestionPage,
    questionPages,
    fetchQuestionDocument
  };
})();
