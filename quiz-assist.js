(() => {
  "use strict";

  // クイズ受験画面の入力補助。
  //   1. 記述欄の幅・高さを直し、1行の欄（中・大）を折り返して表示し、文字数を欄の右下に表示する。
  //   2. 添付したファイルを簡易プレビューする。
  // 解答の送信・保存・ページ移動はしない。ファイルはこの画面で選んだものだけを読み、サーバーからは取得しない。

  const ANSWER_SCOPE = "#form-answers";
  const TEXT_CONTROLS = 'textarea.x-answer, input.x-answer[type="text"], input.x-answer:not([type]), input.question_fill';
  const PREVIEW_MAX_BYTES = 30 * 1024 * 1024;
  const TABLE_MAX_ROWS = 300;
  const TABLE_MAX_COLS = 60;
  const TEXT_MAX_CHARS = 200000;

  // ---------- 文字数 ----------

  const countChars = value => [...String(value || "").replace(/\r\n?|\n/g, "")].length;
  const counters = new WeakMap();

  function updateCounter(control) {
    const node = counters.get(control);
    if (node) node.textContent = `${countChars(control.value)}字`;
  }

  function sizeOf(control) {
    if (control.tagName === "TEXTAREA") {
      return ["area-small", "area-large"].find(name => control.classList.contains(name))?.slice(5) || "middle";
    }
    return ["text-small", "text-large"].find(name => control.classList.contains(name))?.slice(5) || "middle";
  }

  const PREFS_KEY = "studylogDashboardPreferencesV1";
  let assistEnabled = true;
  let assistInitialized = false;
  let assistObserver = null;

  // ---------- 1行の欄を折り返して表示する ----------
  // <input type="text"> は折り返せないため、見えない元の欄の上に折り返す欄（textarea）を置き、
  // 入力をそのまま元の欄へ写す。送信・自動保存・GLEXAの処理は、これまでどおり元の欄を使う。

  const NEWLINES = /\r\n?|\n/g;
  const mirrors = new WeakMap();

  function mirrorInput(input) {
    const controller = new AbortController();
    const { signal } = controller;
    const originalTabIndex = input.getAttribute("tabindex");
    const originalAriaHidden = input.getAttribute("aria-hidden");
    const mirror = document.createElement("textarea");
    mirror.className = "form-control studylog-quiz-input studylog-quiz-mirror";
    mirror.rows = 1;
    mirror.value = input.value;
    mirror.spellcheck = false;
    mirror.setAttribute("autocomplete", "off");
    const maxLength = input.getAttribute("maxlength");
    if (maxLength) mirror.setAttribute("maxlength", maxLength);
    mirror.setAttribute("aria-label", input.getAttribute("aria-label") || input.closest(".do_table")?.querySelector(".div-instructions")?.textContent.trim().slice(0, 120) || "解答");
    input.classList.add("studylog-quiz-mirrored");
    input.tabIndex = -1;
    input.setAttribute("aria-hidden", "true");
    mirrors.set(input, { mirror, controller, originalTabIndex, originalAriaHidden });

    let writing = false;
    const forward = type => {
      writing = true;
      try {
        input.dispatchEvent(type === "keyup" ? new KeyboardEvent("keyup", { bubbles: true }) : new Event(type, { bubbles: true }));
      } finally {
        writing = false;
      }
    };
    const write = () => {
      // 1行の解答なので、貼り付けなどで入った改行は空白にする。
      if (/[\r\n]/.test(mirror.value)) {
        const caret = mirror.selectionStart;
        mirror.value = mirror.value.replace(NEWLINES, " ");
        mirror.setSelectionRange(caret, caret);
      }
      if (input.value === mirror.value) return;
      input.value = mirror.value;
      forward("input");
    };
    mirror.addEventListener("input", write, { signal });
    mirror.addEventListener("keydown", event => {
      // 変換の確定（IME入力中のEnter）は止めない。
      if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) event.preventDefault();
    }, { signal });
    // GLEXA の英単語数の表示（textWordCount）は keyup で、解答時刻は change で動く。
    mirror.addEventListener("keyup", () => forward("keyup"), { signal });
    mirror.addEventListener("change", () => { write(); forward("change"); }, { signal });
    // ほかの処理が元の欄を変えたときは、表示側にも反映する。
    const pull = () => {
      if (writing || mirror.value === input.value) return;
      mirror.value = input.value;
      updateCounter(mirror);
    };
    input.addEventListener("input", pull, { signal });
    input.addEventListener("change", pull, { signal });
    input.addEventListener("focus", () => mirror.focus(), { signal });
    mirror.addEventListener("focus", pull, { signal });
    input.after(mirror);
    return mirror;
  }

  function enhanceControl(control) {
    if (control.dataset.studylogAssist || control.type === "hidden" || !control.isConnected) return;
    control.dataset.studylogAssist = "1";
    if (control.classList.contains("question_fill")) {
      // 穴埋めは文中の欄なので、文字数は出さず入力に合わせて幅だけ広げる。
      control.classList.add("studylog-quiz-fill");
      return;
    }
    const size = sizeOf(control);
    const mirrored = control.tagName === "INPUT" && size !== "small";
    const wrapper = document.createElement("span");
    wrapper.className = `studylog-quiz-field studylog-quiz-field--${control.tagName === "TEXTAREA" ? "area" : "text"} studylog-quiz-field--${size}${mirrored ? " studylog-quiz-field--mirror" : ""}`;
    const counter = document.createElement("span");
    counter.className = "studylog-quiz-count";
    counter.setAttribute("aria-hidden", "true");
    // 要素を移すだけなので、GLEXAが付けたイベントや name はそのまま残る。
    control.before(wrapper);
    wrapper.append(control);
    control.classList.add("studylog-quiz-input");
    const shown = mirrored ? mirrorInput(control) : control;
    wrapper.append(counter);
    counters.set(shown, counter);
    updateCounter(shown);
  }

  // ---------- 添付ファイル ----------

  const pickedFiles = [];
  const fileByPreview = new WeakMap();
  const previewControllers = new WeakMap();

  function rememberFiles(list) {
    for (const file of list || []) {
      if (!(file instanceof File)) continue;
      pickedFiles.push({ file, used: false });
    }
    if (pickedFiles.length > 40) pickedFiles.splice(0, pickedFiles.length - 40);
  }

  function takeFile(name) {
    for (let index = pickedFiles.length - 1; index >= 0; index--) {
      const entry = pickedFiles[index];
      if (!entry.used && entry.file.name === name) {
        entry.used = true;
        return entry.file;
      }
    }
    return null;
  }

  function previewButton(file) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "studylog-quiz-preview-button";
    button.textContent = "プレビュー";
    button.title = `${file.name} をプレビュー`;
    button.addEventListener("click", event => {
      // Dropzone のファイル選択を開かせない。
      event.preventDefault();
      event.stopPropagation();
      openPreview(file);
    });
    return button;
  }

  function enhanceDropzonePreview(element) {
    if (element.classList.contains("studylog-quiz-has-preview")) return;
    let file = fileByPreview.get(element);
    if (!file) {
      const name = element.querySelector("[data-dz-name]")?.textContent || "";
      file = name && takeFile(name);
      if (file) fileByPreview.set(element, file);
    }
    if (!file) return;
    const controller = new AbortController();
    previewControllers.set(element, controller);
    element.classList.add("studylog-quiz-has-preview");
    element.append(previewButton(file));
    // サムネイル部分を押してもプレビューを開く。
    element.querySelector(".dz-image, .dz-details")?.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openPreview(file);
    }, { signal: controller.signal });
  }

  function enhanceFileInput(input) {
    // .label-files の通常のファイル欄。GLEXAは label の次の span にファイル名を書く。
    const file = input.files?.[0];
    const anchor = input.closest("label") || input;
    const holder = anchor.nextElementSibling?.matches("span") ? anchor.nextElementSibling : anchor;
    holder.parentElement?.querySelector(`.studylog-quiz-preview-button[data-for="${CSS.escape(input.name || "")}"]`)?.remove();
    if (!file) return;
    const button = previewButton(file);
    button.dataset.for = input.name || "";
    holder.after(button);
  }

  // ---------- プレビュー画面 ----------

  let dialog;
  let objectUrls = [];
  let previewRequest = 0;

  const formatSize = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
  const extensionOf = name => (String(name).match(/\.([^.]+)$/)?.[1] || "").toLowerCase();
  const element = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function ensureDialog() {
    if (dialog?.isConnected) return dialog;
    dialog = element("dialog", "studylog-quiz-preview");
    dialog.setAttribute("aria-labelledby", "studylog-quiz-preview-title");
    const header = element("header", "studylog-quiz-preview-head");
    const titles = element("div", "studylog-quiz-preview-titles");
    const title = element("h2", "studylog-quiz-preview-title");
    title.id = "studylog-quiz-preview-title";
    titles.append(title, element("p", "studylog-quiz-preview-meta"));
    const close = element("button", "studylog-quiz-preview-close", "閉じる");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());
    header.append(titles, close);
    dialog.append(header, element("div", "studylog-quiz-preview-body"), element("p", "studylog-quiz-preview-note"));
    dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener("close", () => {
      objectUrls.forEach(url => URL.revokeObjectURL(url));
      objectUrls = [];
      dialog.querySelector(".studylog-quiz-preview-body").replaceChildren();
    });
    document.body.append(dialog);
    return dialog;
  }

  const objectUrl = file => {
    const url = URL.createObjectURL(file);
    objectUrls.push(url);
    return url;
  };

  async function openPreview(file) {
    const box = ensureDialog();
    const body = box.querySelector(".studylog-quiz-preview-body");
    const note = box.querySelector(".studylog-quiz-preview-note");
    box.querySelector(".studylog-quiz-preview-title").textContent = file.name;
    const modified = file.lastModified ? new Date(file.lastModified).toLocaleString("ja-JP") : "";
    box.querySelector(".studylog-quiz-preview-meta").textContent = [formatSize(file.size), modified && `更新 ${modified}`].filter(Boolean).join(" ・ ");
    body.replaceChildren(element("p", "studylog-quiz-preview-message", "読み込み中…"));
    note.textContent = "";
    if (!box.open) box.showModal();
    const token = String(++previewRequest);
    box.dataset.request = token;
    try {
      const { nodes, notice } = await renderFile(file);
      if (!box.open || box.dataset.request !== token) return;
      body.replaceChildren(...nodes);
      note.textContent = notice || "";
    } catch (error) {
      if (!box.open || box.dataset.request !== token) return;
      body.replaceChildren(element("p", "studylog-quiz-preview-message", error?.message || "このファイルはプレビューできませんでした。"));
    }
  }

  const TEXT_EXTENSIONS = new Set(["txt", "csv", "tsv", "md", "json", "xml", "html", "htm", "css", "js", "mjs", "ts", "java", "c", "h", "cpp", "hpp", "cs", "py", "rb", "php", "sql", "sh", "bat", "ps1", "yml", "yaml", "ini", "log", "go", "rs", "kt", "swift", "vb"]);
  const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif", "ico"]);

  async function renderFile(file) {
    const ext = extensionOf(file.name);
    const type = file.type || "";
    if (type.startsWith("image/") || IMAGE_EXTENSIONS.has(ext)) {
      const image = element("img", "studylog-quiz-preview-image");
      image.alt = file.name;
      image.src = objectUrl(file);
      return { nodes: [image] };
    }
    if (type === "application/pdf" || ext === "pdf") {
      const frame = element("iframe", "studylog-quiz-preview-frame");
      frame.title = file.name;
      frame.src = objectUrl(file);
      return { nodes: [frame] };
    }
    if (type.startsWith("video/") || type.startsWith("audio/")) {
      const media = element(type.startsWith("video/") ? "video" : "audio", "studylog-quiz-preview-media");
      media.controls = true;
      media.src = objectUrl(file);
      return { nodes: [media] };
    }
    if (file.size > PREVIEW_MAX_BYTES) throw new Error(`ファイルが大きいため（${formatSize(file.size)}）、プレビューしません。`);
    if (["xlsx", "xlsm"].includes(ext)) return renderWorkbook(await readZip(await file.arrayBuffer()));
    if (["docx", "docm"].includes(ext)) return renderDocument(await readZip(await file.arrayBuffer()));
    if (["pptx", "pptm"].includes(ext)) return renderSlides(await readZip(await file.arrayBuffer()));
    if (type.startsWith("text/") || TEXT_EXTENSIONS.has(ext)) {
      const text = decodeText(await file.arrayBuffer());
      if (ext === "csv" || ext === "tsv") return { nodes: [table(parseDelimited(text, ext === "tsv" ? "\t" : ","))], notice: tableNotice() };
      const pre = element("pre", "studylog-quiz-preview-text", text.length > TEXT_MAX_CHARS ? `${text.slice(0, TEXT_MAX_CHARS)}\n…（以下省略）` : text);
      return { nodes: [pre] };
    }
    if (["xls", "doc", "ppt"].includes(ext)) throw new Error("古い Office 形式（.xls・.doc・.ppt）はプレビューできません。");
    throw new Error("この形式のファイルはプレビューできません。");
  }

  function decodeText(buffer) {
    const bytes = new Uint8Array(buffer);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
    } catch {
      return new TextDecoder("shift_jis").decode(bytes);
    }
  }

  function parseDelimited(text, separator) {
    const rows = [];
    let row = [], value = "", quoted = false;
    for (let index = 0; index < text.length && rows.length < TABLE_MAX_ROWS; index++) {
      const char = text[index];
      if (quoted) {
        if (char === '"' && text[index + 1] === '"') { value += '"'; index++; }
        else if (char === '"') quoted = false;
        else value += char;
      } else if (char === '"' && value === "") quoted = true;
      else if (char === separator) { row.push(value); value = ""; }
      else if (char === "\n" || char === "\r") {
        if (char === "\r" && text[index + 1] === "\n") index++;
        row.push(value); rows.push(row); row = []; value = "";
      } else value += char;
    }
    if (value || row.length) { row.push(value); rows.push(row); }
    return rows;
  }

  const columnName = index => {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
    return name;
  };

  let truncated = false;
  const tableNotice = () => truncated ? `${TABLE_MAX_ROWS}行・${TABLE_MAX_COLS}列までを表示しています。` : "";

  function table(rows) {
    truncated = rows.length >= TABLE_MAX_ROWS || rows.some(row => row.length > TABLE_MAX_COLS);
    const width = Math.min(TABLE_MAX_COLS, Math.max(1, ...rows.map(row => row.length)));
    const wrap = element("div", "studylog-quiz-preview-table-wrap");
    const grid = element("table", "studylog-quiz-preview-table");
    const head = grid.createTHead().insertRow();
    head.append(element("th", "studylog-quiz-preview-corner"));
    for (let col = 0; col < width; col++) head.append(element("th", "", columnName(col)));
    const body = grid.createTBody();
    rows.slice(0, TABLE_MAX_ROWS).forEach((cells, index) => {
      const row = body.insertRow();
      row.append(element("th", "", String(cells.rowNumber || index + 1)));
      for (let col = 0; col < width; col++) row.insertCell().textContent = cells[col] ?? "";
    });
    if (!rows.length) return element("p", "studylog-quiz-preview-message", "データがありません。");
    wrap.append(grid);
    return wrap;
  }

  // ---------- zip（Office ファイル） ----------

  async function readZip(buffer) {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    let end = -1;
    for (let index = bytes.length - 22; index >= Math.max(0, bytes.length - 65557); index--) {
      if (view.getUint32(index, true) === 0x06054b50) { end = index; break; }
    }
    if (end < 0) throw new Error("ファイルが壊れているか、対応していない形式です。");
    const entries = new Map();
    let offset = view.getUint32(end + 16, true);
    const total = view.getUint16(end + 10, true);
    const utf8 = new TextDecoder();
    for (let index = 0; index < total; index++) {
      if (view.getUint32(offset, true) !== 0x02014b50) throw new Error("ファイルが壊れているか、対応していない形式です。");
      const nameLength = view.getUint16(offset + 28, true);
      const name = utf8.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
      entries.set(name, {
        method: view.getUint16(offset + 10, true),
        size: view.getUint32(offset + 20, true),
        local: view.getUint32(offset + 42, true)
      });
      offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return {
      has: name => entries.has(name),
      names: () => [...entries.keys()],
      async text(name) {
        const entry = entries.get(name);
        if (!entry) return "";
        const start = entry.local + 30 + view.getUint16(entry.local + 26, true) + view.getUint16(entry.local + 28, true);
        const data = bytes.subarray(start, start + entry.size);
        if (entry.method === 0) return utf8.decode(data);
        if (entry.method !== 8) throw new Error("対応していない圧縮形式です。");
        const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        return utf8.decode(await new Response(stream).arrayBuffer());
      },
      async xml(name) {
        const text = await this.text(name);
        return text ? new DOMParser().parseFromString(text, "application/xml") : null;
      }
    };
  }

  const byName = (root, name) => root ? [...root.getElementsByTagNameNS("*", name)] : [];
  const childrenByName = (node, name) => [...(node?.children || [])].filter(child => child.localName === name);
  const textOf = (node, name = "t") => byName(node, name).filter(t => !t.closest?.("rPh")).map(t => t.textContent).join("");

  function resolvePath(base, target) {
    if (target.startsWith("/")) return target.slice(1);
    const parts = base.split("/").slice(0, -1);
    for (const part of target.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  }

  async function relationships(zip, part) {
    const slash = part.lastIndexOf("/");
    const rels = await zip.xml(`${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`);
    return new Map(byName(rels, "Relationship").map(rel => [rel.getAttribute("Id"), resolvePath(part, rel.getAttribute("Target") || "")]));
  }

  const relId = node => node.getAttribute("r:id") || [...node.attributes].find(attr => attr.localName === "id" && attr.prefix)?.value;

  async function renderWorkbook(zip) {
    const workbook = await zip.xml("xl/workbook.xml");
    if (!workbook) throw new Error("Excel ファイルとして読めませんでした。");
    const rels = await relationships(zip, "xl/workbook.xml");
    const shared = byName(await zip.xml("xl/sharedStrings.xml"), "si").map(si => textOf(si));
    const sheets = byName(workbook, "sheet").map(sheet => ({ name: sheet.getAttribute("name") || "シート", path: rels.get(relId(sheet)) })).filter(sheet => sheet.path);
    if (!sheets.length) throw new Error("シートが見つかりませんでした。");

    const readSheet = async path => {
      const doc = await zip.xml(path);
      const rows = [];
      for (const rowNode of byName(doc, "row")) {
        const rowNumber = Number(rowNode.getAttribute("r")) || rows.length + 1;
        if (rowNumber > TABLE_MAX_ROWS) break;
        const cells = [];
        childrenByName(rowNode, "c").forEach((cell, position) => {
          const ref = cell.getAttribute("r") || "";
          const letters = ref.match(/^[A-Z]+/)?.[0];
          const col = letters ? [...letters].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 64, 0) - 1 : position;
          const type = cell.getAttribute("t");
          const raw = childrenByName(cell, "v")[0]?.textContent ?? "";
          let value = raw;
          if (type === "s") value = shared[Number(raw)] ?? "";
          else if (type === "inlineStr") value = textOf(childrenByName(cell, "is")[0]);
          else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
          cells[col] = value;
        });
        rows[rowNumber - 1] = Object.assign(cells, { rowNumber });
      }
      for (let index = 0; index < rows.length; index++) if (!rows[index]) rows[index] = Object.assign([], { rowNumber: index + 1 });
      return rows;
    };

    const container = element("div", "studylog-quiz-preview-sheets");
    const tabs = element("div", "studylog-quiz-preview-tabs");
    tabs.setAttribute("role", "tablist");
    const panel = element("div", "studylog-quiz-preview-sheet");
    const show = async index => {
      [...tabs.children].forEach((tab, tabIndex) => tab.setAttribute("aria-selected", String(tabIndex === index)));
      panel.replaceChildren(element("p", "studylog-quiz-preview-message", "読み込み中…"));
      const rows = await readSheet(sheets[index].path);
      panel.replaceChildren(rows.length ? table(rows) : element("p", "studylog-quiz-preview-message", "空のシートです。"));
      const note = dialog?.querySelector(".studylog-quiz-preview-note");
      if (note) note.textContent = [tableNotice(), "書式・数式・図形は表示しません。日付は数値で表示されることがあります。"].filter(Boolean).join(" ");
    };
    sheets.forEach((sheet, index) => {
      const tab = element("button", "studylog-quiz-preview-tab", sheet.name);
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.addEventListener("click", () => show(index).catch(() => panel.replaceChildren(element("p", "studylog-quiz-preview-message", "このシートは読めませんでした。"))));
      tabs.append(tab);
    });
    if (sheets.length > 1) container.append(tabs);
    container.append(panel);
    await show(0);
    return { nodes: [container], notice: dialog?.querySelector(".studylog-quiz-preview-note")?.textContent };
  }

  function paragraphs(root, paragraphName, textName) {
    return byName(root, paragraphName).map(paragraph => byName(paragraph, textName).map(node => node.textContent).join(""));
  }

  async function renderDocument(zip) {
    const doc = await zip.xml("word/document.xml");
    if (!doc) throw new Error("Word ファイルとして読めませんでした。");
    const article = element("div", "studylog-quiz-preview-doc");
    const lines = paragraphs(doc, "p", "t");
    lines.forEach(line => article.append(element("p", "", line || " ")));
    if (!lines.some(Boolean)) article.replaceChildren(element("p", "studylog-quiz-preview-message", "本文の文字がありません。"));
    return { nodes: [article], notice: "本文の文字だけを表示します。書式・画像・表の罫線は表示しません。" };
  }

  async function renderSlides(zip) {
    const presentation = await zip.xml("ppt/presentation.xml");
    if (!presentation) throw new Error("PowerPoint ファイルとして読めませんでした。");
    const rels = await relationships(zip, "ppt/presentation.xml");
    const paths = byName(presentation, "sldId").map(slide => rels.get(relId(slide))).filter(Boolean);
    const list = element("ol", "studylog-quiz-preview-slides");
    for (const path of paths) {
      const item = element("li", "studylog-quiz-preview-slide");
      const lines = paragraphs(await zip.xml(path), "p", "t").filter(Boolean);
      if (!lines.length) item.append(element("p", "studylog-quiz-preview-empty", "（文字なし）"));
      lines.forEach(line => item.append(element("p", "", line)));
      list.append(item);
    }
    if (!paths.length) return { nodes: [element("p", "studylog-quiz-preview-message", "スライドがありません。")] };
    return { nodes: [list], notice: "各スライドの文字だけを表示します。画像・図形・レイアウトは表示しません。" };
  }

  // ---------- 取り付け・取り外し ----------

  function scan(root = document) {
    if (!assistEnabled || !root.querySelectorAll) return;
    for (const control of root.querySelectorAll(TEXT_CONTROLS)) if (control.closest(ANSWER_SCOPE)) enhanceControl(control);
    for (const preview of root.querySelectorAll(".dz-preview")) if (preview.closest(ANSWER_SCOPE)) enhanceDropzonePreview(preview);
    for (const fileInput of root.querySelectorAll('input[type="file"]')) {
      if (fileInput.closest(ANSWER_SCOPE) && !fileInput.classList.contains("dz-hidden-input") && fileInput.files?.length) {
        enhanceFileInput(fileInput);
      }
    }
  }

  function teardownAll() {
    if (dialog?.open) dialog.close();
    document.querySelectorAll(".studylog-quiz-preview-button").forEach(node => node.remove());
    document.querySelectorAll(".studylog-quiz-has-preview").forEach(el => {
      previewControllers.get(el)?.abort();
      previewControllers.delete(el);
      el.classList.remove("studylog-quiz-has-preview");
    });
    document.querySelectorAll(".studylog-quiz-fill").forEach(el => {
      el.classList.remove("studylog-quiz-fill");
      delete el.dataset.studylogAssist;
    });
    document.querySelectorAll(".studylog-quiz-field").forEach(wrapper => {
      const control = wrapper.querySelector(".studylog-quiz-input:not(.studylog-quiz-mirror)");
      if (!control) {
        wrapper.remove();
        return;
      }
      const mirrorState = mirrors.get(control);
      if (mirrorState) {
        mirrorState.controller.abort();
        mirrorState.mirror.remove();
        mirrors.delete(control);
        control.classList.remove("studylog-quiz-mirrored");
        if (mirrorState.originalTabIndex === null) control.removeAttribute("tabindex");
        else control.setAttribute("tabindex", mirrorState.originalTabIndex);
        if (mirrorState.originalAriaHidden === null) control.removeAttribute("aria-hidden");
        else control.setAttribute("aria-hidden", mirrorState.originalAriaHidden);
      }
      control.classList.remove("studylog-quiz-input");
      delete control.dataset.studylogAssist;
      wrapper.replaceWith(control);
    });
  }

  function setEnabled(enabled) {
    const next = Boolean(enabled);
    if (next === assistEnabled && assistInitialized) return;
    assistEnabled = next;
    if (!assistEnabled) {
      teardownAll();
    } else if (assistInitialized) {
      scan();
    }
  }

  let scheduled = false;
  function scheduleScan() {
    if (!assistEnabled || scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  }

  document.addEventListener("input", event => {
    if (!assistEnabled) return;
    if (counters.has(event.target)) updateCounter(event.target);
  }, true);

  // Dropzone はファイルを読んだあとに選択欄を作り直すため、先に（キャプチャで）受け取る。
  document.addEventListener("change", event => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || target.type !== "file") return;
    rememberFiles(target.files);
    if (!assistEnabled) return;
    if (target.closest(ANSWER_SCOPE) && !target.classList.contains("dz-hidden-input")) enhanceFileInput(target);
    scheduleScan();
  }, true);
  document.addEventListener("drop", event => {
    if (event.target instanceof Element && event.target.closest(".dropzone")) rememberFiles(event.dataTransfer?.files);
    if (!assistEnabled) return;
    scheduleScan();
  }, true);

  async function readInitialEnabled() {
    if (globalThis.StudylogQuizSettingsRules && globalThis.chrome?.storage?.local) {
      try {
        const stored = await chrome.storage.local.get(PREFS_KEY);
        return globalThis.StudylogQuizSettingsRules.readQuizFeaturesFromPrefs(stored?.[PREFS_KEY]).assist;
      } catch {
        return true;
      }
    }
    return true;
  }

  async function start() {
    assistEnabled = await readInitialEnabled();
    assistInitialized = true;
    if (assistEnabled) scan();
    assistObserver = new MutationObserver(scheduleScan);
    assistObserver.observe(document.body || document.documentElement, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => { start(); }, { once: true });
  else start();

  window.StudylogQuizAssist = { countChars, readZip, setEnabled, isEnabled: () => assistEnabled };
})();
