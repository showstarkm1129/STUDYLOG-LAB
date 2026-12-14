(() => {
  "use strict";

  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const unique = (items, key) => [...new Map(items.map(item => [key(item), item])).values()];
  const array = value => Array.isArray(value) ? value : [];
  // 保存先は2つ（save-destination.js）。Chrome のダウンロードフォルダーの下へは background.js が chrome.downloads で保存し、
  // 利用者が指定したフォルダーへは、この画面が直接書き込む。
  const Rules = globalThis.StudylogDownloadRules;
  const Destination = globalThis.StudylogSaveDestination;
  const safeName = value => Rules.safeName(value);
  let active;
  // リンクを解決するスタログのオリジン。ダッシュボード（拡張機能のページ）から開くときは helpers.origin で渡す。
  let ORIGIN = location.origin;
  // 以前の形式の保存先の記憶は使わないため消す。
  try { indexedDB.deleteDatabase("studylog-bulk-download"); } catch { /* 消せなくても保存には影響しない。 */ }

  function fileLabel(link) {
    return [link.textContent, link.getAttribute("title"), link.getAttribute("aria-label"),
      link.querySelector("img[alt]")?.getAttribute("alt"), link.getAttribute("download")]
      .map(value => String(value || "").trim())
      .find(value => /[\p{L}\p{N}]/u.test(value) && !/^(?:ダウンロード|download|保存|開く|表示|受講)$/i.test(value)) || "";
  }

  function fileItems(doc, baseUrl) {
    const root = doc.querySelector("#div-class-contents") || doc.body;
    const links = [...root.querySelectorAll("a[href]")];
    const names = new Map();
    // スタログは名前付き閲覧リンクと「.」だけの保存リンクを別々に表示する。
    for (const link of links) {
      try {
        const url = new URL(link.getAttribute("href"), baseUrl);
        const key = url.searchParams.get("fileKey");
        const label = fileLabel(link);
        if (url.origin === ORIGIN && url.pathname === "/portal/lmsinc/gxFileView.php" && key && label && !names.has(key)) names.set(key, label);
      } catch { /* 無効なリンクは対象外。 */ }
    }
    const items = new Map();
    for (const link of links) {
      try {
        const url = new URL(link.getAttribute("href"), baseUrl);
        if (url.origin !== ORIGIN || !/^https?:$/.test(url.protocol)) continue;
        if (/\/(?:quiz|report|survey)\//i.test(url.pathname)) continue;
        const downloadable = link.hasAttribute("download") || /\/lms\/(?:file|download)\//i.test(url.pathname)
          || /\/lms\/content\/\d+\/(?:file|download)\//i.test(url.pathname)
          || /\.(?:pdf|docx?|xlsx?|pptx?|zip|7z|rar|txt|csv|png|jpe?g|gif|webp|mp[34]|wav)(?:$)/i.test(url.pathname);
        if (!downloadable) continue;
        const key = url.pathname.match(/^\/lms\/file\/([^/]+)\/?$/)?.[1];
        const label = fileLabel(link) || (key && names.get(decodeURIComponent(key))) || "";
        const filename = link.getAttribute("download") || (/\.[a-z\d]{1,10}$/i.test(label) ? label : "")
          || decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "配布物");
        const previous = items.get(url.href);
        if (!previous || (!previous.named && label)) items.set(url.href, { url: url.href, title: label || filename, filename: safeName(filename), named: Boolean(label) });
      } catch { /* 無効なリンクは対象外。 */ }
    }
    return [...items.values()];
  }

  function close() {
    if (!active) return;
    clearTimeout(active.loadTimer);
    active.controller?.abort();
    active.dialog.close();
  }

  function urlItems(doc, baseUrl) {
    const root = doc.querySelector("#div-class-contents") || doc.body;
    const items = new Map();
    const add = (href, title = "") => {
      try {
        const url = new URL(href, baseUrl);
        if (!/^https?:$/.test(url.protocol)) return;
        if (/\/portal\/lmsinc\/gxFileView\.php$/i.test(url.pathname)) return;
        const wrapper = url.origin === ORIGIN && /\/lms\/content\/\d+\/(?:url|link)\//i.test(url.pathname);
        if (url.origin === ORIGIN && !wrapper) return;
        if (items.has(url.href)) return;
        title = !title || /^https?:\/\//i.test(title) ? url.hostname : title;
        items.set(url.href, { url: url.href, title, filename: `${safeName(title.replace(/\.(?:url|html)$/i, ""))}.html`, kind: wrapper ? "url-page" : "url" });
      } catch { /* HTTP(S)以外はショートカットにしない。 */ }
    };
    root.querySelectorAll("a[href]:not([download])").forEach(link => add(link.getAttribute("href"), fileLabel(link)));
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest("a, script, style, textarea")) continue;
      for (const href of node.textContent.match(/https?:\/\/[^\s<>"'\u3000]+/g) || []) add(href.replace(/[。、）)]*$/, ""));
    }
    return [...items.values()];
  }

  async function resolveUrlItems(doc, baseUrl, signal, onError) {
    const result = [];
    for (const item of urlItems(doc, baseUrl)) {
      if (item.kind === "url") { result.push(item); continue; }
      try {
        const response = await fetch(item.url, { credentials: "include", signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const page = new DOMParser().parseFromString(await response.text(), "text/html");
        if (page.querySelector('input[type="password"]')) throw new Error("スタログに再ログインしてください。");
        const links = urlItems(page, response.url || item.url).filter(link => link.kind === "url");
        if (!links.length) throw new Error("リンク先URLを確認できませんでした。");
        result.push(...links);
      } catch (error) { if (signal.aborted) throw error; onError(`${item.title}: ${error.message}`); }
    }
    return unique(result, item => item.url);
  }

  async function resolveFileItems(doc, baseUrl, signal, onError) {
    const result = [];
    for (const item of fileItems(doc, baseUrl)) {
      if (!/\/lms\/content\/\d+\/file\//i.test(new URL(item.url).pathname)) {
        result.push(item);
        continue;
      }
      // ファイル教材がHTMLの表示ページを挟む場合は、その中の配布リンクを使う。
      try {
        const response = await fetch(item.url, { credentials: "include", signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        if (/text\/html|application\/xhtml/i.test(response.headers.get("Content-Type") || "") && !/attachment/i.test(response.headers.get("Content-Disposition") || "")) {
          const page = new DOMParser().parseFromString(await response.text(), "text/html");
          if (page.querySelector('input[type="password"]')) throw new Error("スタログに再ログインしてください。");
          const links = fileItems(page, response.url || item.url).filter(link => link.url !== item.url);
          if (!links.length) throw new Error(`${item.title}: ダウンロードリンクを確認できませんでした。`);
          result.push(...links.map(link => links.length === 1 && !link.named && item.named
            ? { ...link, title: item.title, filename: /\.[a-z\d]{1,10}$/i.test(item.filename) ? item.filename : link.filename, named: true }
            : link));
        } else {
          await response.body?.cancel();
          result.push(item);
        }
      } catch (error) {
        if (signal.aborted) throw error;
        onError(`${item.title}: ${error.message}`);
      }
    }
    return unique(result, item => item.url);
  }

  function clear() {
    close();
    document.querySelectorAll(".studylog-download-button, .studylog-download-day-bar").forEach(el => el.remove());
  }

  function render(snapshot, helpers) {
    const wanted = new Set();
    const add = (host, scope, label, directory = false, after = false) => {
      if (!host) return;
      let button = after ? (host.nextElementSibling?.matches(".studylog-download-button") ? host.nextElementSibling : null)
        : [...host.children].find(el => el.matches(".studylog-download-button"));
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "studylog-download-button";
        button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg>';
        if (directory) button.classList.add("studylog-download-directory");
        if (after) { button.classList.add("studylog-download-near-toggle"); host.after(button); }
        else if (directory && !host.matches(".panel-heading")) host.prepend(button);
        else host.append(button);
      }
      if (directory && host.matches(".panel-heading")) {
        const toggle = host.querySelector(".studylog-course-section-toggle");
        // 右隣に置く科目メモのボタンは並び順の確認から除く。
        let next = button.nextElementSibling;
        if (next?.matches(".studylog-memo-lesson")) next = next.nextElementSibling;
        if (toggle && next !== toggle) host.insertBefore(button, toggle);
      }
      button.setAttribute("aria-label", `${label}の配布物を一括保存`);
      button.title = button.getAttribute("aria-label");
      button.onclick = event => {
        event.preventDefault(); event.stopPropagation();
        open(button, scope, snapshot, helpers).catch(error => {
          const status = active?.dialog.querySelector("[data-status]");
          if (status) status.textContent = `配布物を取得できませんでした。${error.message}`;
        });
      };
      wanted.add(button);
    };
    let dayBar = document.querySelector(".studylog-download-day-bar");
    const selectors = [...document.querySelectorAll("a.a-load-timetable-select, button.a-load-timetable-select")];
    helpers.columns.forEach((column, index) => {
      if (!StudylogDateRules.validIsoDate(column.date)) return;
      let host = column.header || column.datedCell;
      if (!host || host.matches(".top-timetable-table-td")) {
        if (!dayBar) {
          dayBar = document.createElement("div");
          dayBar.className = "studylog-download-day-bar";
          (selectors[0]?.parentElement || document.querySelector(".top-timetable-table-td")?.closest("table"))?.before(dayBar);
        }
        host = [...dayBar.children].find(el => el.dataset.date === column.date);
        if (!host) {
          host = document.createElement("span");
          host.dataset.date = column.date;
          host.textContent = column.date.slice(5);
          dayBar.append(host);
        }
      }
      add(host, { date: column.date }, column.date);
    });
    if (helpers.context.directoryId) {
      const toggles = [...document.querySelectorAll(".a-open-contents[directory_id], .a-load-contents[directory_id]")]
        .filter(el => el.getAttribute("directory_id") === String(helpers.context.directoryId));
      const toggle = toggles.find(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden")
        || [...document.querySelectorAll('[aria-controls="div-class-contents"], [data-toggle="collapse"][href="#div-class-contents"], [data-bs-toggle="collapse"][href="#div-class-contents"]')]
          .find(el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden");
      const contents = document.querySelector("#div-class-contents");
      add(toggle || contents?.querySelector(".panel-heading") || contents, helpers.context, "この回", true, Boolean(toggle));
    }
    document.querySelectorAll(".studylog-download-button").forEach(button => { if (!wanted.has(button)) button.remove(); });
    document.querySelectorAll(".studylog-download-day-bar > span").forEach(host => { if (!host.querySelector("button")) host.remove(); });
    if (dayBar && !dayBar.childElementCount) dayBar.remove();
  }

  async function open(anchor, scope, snapshot, helpers) {
    close();
    ORIGIN = helpers.origin || location.origin;
    const yearItems = items => array(items).filter(item => !item.academicYear || Number(item.academicYear) === helpers.academicYear);
    const slots = unique([...yearItems(snapshot.timetableSlots), ...helpers.slots], item => `${item.date}:${item.classId}:${item.period}`);
    const directories = yearItems(snapshot.directories);
    // ダッシュボードの授業回一覧から開いた場合は、指定された授業回だけを取得する。日付・科目・授業回の手順は使わない。
    const lessonScope = scope.lessons ? unique(array(scope.lessons).filter(item => item.classId && item.directoryId).map(item => ({
      classId: String(item.classId), directoryId: String(item.directoryId), title: item.title || "",
      date: StudylogDateRules.validIsoDate(item.date) ? item.date : "@undated"
    })), item => `${item.classId}:${item.directoryId}`) : null;
    const scheduledDates = [...new Set(slots.filter(item => item.classId === scope.classId && item.directoryId === scope.directoryId && StudylogDateRules.validIsoDate(item.date)).map(item => item.date))];
    const currentDate = scope.date || directories.find(item => item.classId === scope.classId && item.directoryId === scope.directoryId)?.lessonDate
      || (scheduledDates.length === 1 ? scheduledDates[0] : undefined);
    const initialDate = lessonScope ? lessonScope[0]?.date || "@undated" : currentDate || "@current";
    const dates = new Set(lessonScope ? lessonScope.map(item => item.date) : [initialDate]);
    const courses = unique([...yearItems(snapshot.courses), ...slots.map(item => ({ classId: item.classId, name: item.courseName })), ...(scope.classId ? [{ classId: scope.classId, name: helpers.courseName(scope.classId) }] : [])].filter(item => item.classId), item => item.classId);
    const initialClasses = lessonScope ? lessonScope.map(item => item.classId) : scope.classId ? [scope.classId] : slots.filter(item => item.date === scope.date).map(item => item.classId);
    const classes = new Set(initialClasses);
    const courseName = classId => slots.find(item => item.classId === classId && item.courseName)?.courseName || helpers.courseName(classId);
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-bulk-download";
    dialog.setAttribute("aria-labelledby", "studylog-download-title");
    dialog.innerHTML = `
      <header><div><h2 id="studylog-download-title">${lessonScope ? lessonScope.length === 1 ? "この回の配布物を保存" : `選択した${lessonScope.length}回の配布物を保存` : scope.directoryId ? "この回の配布物を保存" : "配布物を一括保存"}</h2></div><button type="button" data-close aria-label="閉じる">×</button></header>
      <nav aria-label="一括保存の手順" class="studylog-download-steps">${["日付", "科目", "授業回", "配布物", "保存先"].map((label, index) => `<button type="button" data-step="${index}"><span>${index + 1}</span>${label}</button>`).join("")}</nav>
      <p data-selection-summary class="studylog-download-summary"></p>
      <div class="studylog-download-next"><p data-next role="status" aria-live="polite"></p></div>
      <div class="studylog-download-page">
      <fieldset data-page="0" data-date-step><legend>対象の日付</legend><label>表示する月 <select data-month></select></label><small data-date-summary></small><div data-dates></div><label>日付を追加 <input type="date" data-add-date></label><button type="button" data-date-add>追加</button></fieldset>
      <fieldset data-page="1" data-course-step hidden><legend>対象の科目</legend><small>選択した日付にある科目から選んでください。複数選択できます。</small><div class="studylog-download-choices" data-courses></div></fieldset>
      <fieldset data-page="2" data-round-step hidden><legend>授業回を選択</legend><small>日付との対応が登録されていない科目です。この日に保存する授業回を選んでから次へ進んでください。</small><div data-rounds></div></fieldset>
      <section data-page="3" data-item-step hidden aria-labelledby="studylog-download-items-title"><div class="studylog-download-toolbar"><h3 id="studylog-download-items-title">保存する配布物</h3>
        <div class="studylog-download-actions"><button type="button" data-load>配布物を取得</button><button type="button" data-all>すべて選択</button><button type="button" data-none>選択解除</button></div></div>
        <div data-items></div>
      </section>
      <fieldset data-page="4" hidden><legend>保存先とファイル名</legend><p data-save-summary></p>
        <div class="studylog-download-save">
          <div class="studylog-download-row studylog-download-destinations"><span class="studylog-download-label">保存先</span><div data-destination></div></div>
          <label class="studylog-download-row"><span class="studylog-download-label">ファイル名</span><select data-naming><option value="original">元の名前</option><option value="date">日付_元の名前</option><option value="course">科目_元の名前</option><option value="date-course">日付_科目_元の名前</option></select></label>
          <details class="studylog-download-folders" data-folder-options><summary>フォルダーに分ける（任意）</summary><div>
            <label class="studylog-download-row"><span class="studylog-download-label">フォルダー</span><input type="text" data-folder-input maxlength="80" placeholder="例: 授業資料"></label>
            <label class="studylog-download-row"><span class="studylog-download-label">分け方</span><select data-group><option value="none">分けない</option><option value="course">科目ごと</option><option value="date">日付ごと</option></select></label>
          </div></details>
          <p class="studylog-download-preview"><small>保存例</small><span><span data-path-preview></span> / <strong data-name-preview></strong></span></p>
          <button type="button" data-show-folder hidden>保存したフォルダーを開く</button>
        </div>
        <small data-url-note hidden>URLはリンクを開くHTMLファイルとして保存します。</small>
      </fieldset>
      </div>
      <p role="status" aria-live="polite" data-status></p><details data-error-details hidden><summary>取得・保存の詳細</summary><ul data-errors></ul></details>
      <footer><button type="button" data-back hidden>戻る</button><span data-count></span><button type="button" data-cancel hidden>処理を中止</button><button type="button" data-forward>科目へ進む</button><button type="button" data-save hidden disabled>選択した配布物を保存</button></footer>`;
    document.documentElement.append(dialog);
    const state = { dialog, anchor, dates, classes, step: scope.directoryId || lessonScope ? 3 : 0, items: [], lessons: [], directoryCache: new Map(), roundChoices: new Map(), pendingRounds: [], lastDownloadId: null, folder: null, busy: false, loaded: false, completed: false };
    active = state;
    const query = selector => dialog.querySelector(selector);
    const status = message => { query("[data-status]").textContent = message; };
    const target = Destination.create({ onChange: () => update(), onPick: () => { state.completed = false; status(""); update(); }, onError: status });
    query("[data-destination]").replaceWith(target.element);
    const selected = () => state.items.filter(item => item.selected);
    const groupKey = item => query("[data-group]").value === "course" ? item.classId : item.date;
    const groupLabel = key => query("[data-group]").value === "course" ? courseName(key) : key === "@current" ? "日付未確認" : key;
    const dateLabel = date => date === "@current" ? "現在の授業（日付未確認）" : date === "@undated" ? "日付未確認" : new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "numeric", day: "numeric", weekday: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
    const folderName = () => query("[data-folder-input]").value.trim();
    // 保存先（ダウンロードフォルダー、または選んだフォルダー）の中の位置。例: スタログ/数学_101/
    const directoryOf = item => {
      const mode = query("[data-group]").value;
      const key = groupKey(item);
      return [folderName(), mode === "none" ? "" : mode === "course" ? `${groupLabel(key)}_${key}` : groupLabel(key)];
    };
    const prefixOf = item => {
      const mode = query("[data-naming]").value;
      return [mode.includes("date") && StudylogDateRules.validIsoDate(item.date) ? item.date : "", mode.includes("course") ? safeName(courseName(item.classId)).slice(0, 80) : ""].filter(Boolean).join("_");
    };
    const saveName = (item, filename = item.filename) => Rules.withPrefix(prefixOf(item), filename);
    const update = () => {
      dialog.dataset.busy = String(state.busy);
      dialog.dataset.completed = String(state.completed);
      query(".studylog-download-page").setAttribute("aria-busy", String(state.busy));
      const count = selected().length;
      const missingRounds = state.pendingRounds.some(item => !state.roundChoices.has(item.key));
      dialog.querySelectorAll("[data-page]").forEach(el => { el.hidden = Number(el.dataset.page) !== state.step; });
      let stepNumber = 0;
      dialog.querySelectorAll("[data-step]").forEach(el => {
        el.hidden = Boolean(lessonScope) && Number(el.dataset.step) < 3;
        // 「授業回」は要らないときも消さずに押せなくするだけにする（手順の数が変わってボタンの位置がずれないように）。
        el.disabled = state.busy || (el.dataset.step === "2" && !state.pendingRounds.length && state.step !== 2);
        if (!el.hidden) el.querySelector("span").textContent = ++stepNumber;
        if (Number(el.dataset.step) === state.step) el.setAttribute("aria-current", "step"); else el.removeAttribute("aria-current");
      });
      query("[data-selection-summary]").textContent = `${dates.size}日 · ${classes.size}科目 · ${state.items.length}件の配布物`;
      const unresolved = state.pendingRounds.filter(item => !state.roundChoices.has(item.key)).length;
      query("[data-save-summary]").textContent = unresolved ? `授業回が未選択の日付・科目${unresolved}件は含まれません。` : "";
      query("[data-name-preview]").textContent = count ? saveName(selected()[0]) : "資料.pdf";
      const root = !target.toFolder() ? "ダウンロード" : target.folderName() || "（フォルダー未選択）";
      query("[data-path-preview]").textContent = [root, ...(count ? directoryOf(selected()[0]) : [folderName()]).map(name => String(name || "").trim()).filter(Boolean).map(name => Rules.safeName(name, "_"))].join(" / ");
      target.setDisabled(state.busy);
      query("[data-show-folder]").hidden = target.toFolder() || state.lastDownloadId === null;
      query("[data-url-note]").hidden = !selected().some(item => item.kind === "url");
      query("[data-back]").hidden = state.step === 0 || (lessonScope && state.step === 3);
      query("[data-forward]").hidden = state.step === 4;
      query("[data-save]").hidden = state.step !== 4;
      query("[data-forward]").textContent = ["科目へ進む", "授業回・配布物を確認", "配布物へ進む", "保存先へ進む"][state.step] || "";
      if (state.step === 2 && missingRounds && count) query("[data-forward]").textContent = "取得済みの配布物へ進む";
      query("[data-forward]").disabled = state.busy || !dates.size || (state.step > 0 && !classes.size)
        || (state.step === 2 && missingRounds && (!state.loaded || !count)) || (state.step === 3 && (!state.loaded || !count));
      query("[data-count]").textContent = `${count} / ${state.items.length}件を選択`;
      query("[data-save]").disabled = state.busy || !state.loaded || !count || !dates.size || !classes.size || target.missing();
      query("[data-load]").disabled = state.busy || !dates.size || !classes.size;
      dialog.querySelectorAll("[data-all], [data-none], [data-course-all], [data-course-none], [data-item], [data-shortcut]").forEach(el => { el.disabled = state.busy || !state.loaded || !state.items.length; });
      // URLのない科目でもボタンは消さず、押せなくするだけにする。
      dialog.querySelectorAll("[data-course-skip-url]").forEach(el => { el.disabled = state.busy || !state.loaded || !state.items.some(item => item.classId === el.dataset.courseSkipUrl && item.kind === "url"); });
      query("[data-items]").classList.toggle("is-stale", !state.loaded);
      dialog.querySelectorAll("[data-item-group]").forEach(group => {
        const checked = group.querySelectorAll("[data-item]:checked").length;
        const total = group.querySelectorAll("[data-item]").length;
        group.querySelector("[data-group-count]").textContent = total ? `${checked} / ${total}件を選択` : "";
      });
      let next = null;
      let hint;
      if (state.busy) hint = "処理中です。完了するまでお待ちください。";
      else if (state.step === 0) { next = dates.size ? "[data-forward]" : "[data-date-step]"; hint = ""; }
      else if (state.step === 1) { next = classes.size ? "[data-forward]" : "[data-course-step]"; hint = ""; }
      else if (state.step === 2) { next = missingRounds && !count ? "[data-round-step]" : "[data-forward]"; hint = missingRounds ? count ? "授業回を選択できます。未選択の科目を含めず、取得済みの配布物だけ保存することもできます。" : "この日に保存する授業回を選んでください。" : ""; }
      else if (!dates.size || !classes.size) hint = "上部の「日付」「科目」から対象を選んでください。";
      else if (!state.loaded) { next = state.step === 3 ? "[data-load]" : null; hint = state.loadTimer ? "" : "対象が変更されています。「配布物」で一覧を更新してください。"; }
      else if (!state.items.length) hint = missingRounds ? "上部の「授業回」で保存する回を選んでください。" : "配布物が見つかりません。上部から別の日付・科目を選んでください。";
      else if (!count && state.completed) hint = "保存が完了しました。追加で保存する場合は配布物を選んでください。";
      else if (!count) { next = state.step === 3 ? "[data-item-step]" : null; hint = ""; }
      else if (state.step === 3) { next = "[data-forward]"; hint = missingRounds ? "授業回が未選択の科目は含めず、取得済みの項目を保存できます。" : ""; }
      else if (target.missing()) { next = "[data-pick-folder]"; hint = target.missingMessage(); }
      else { next = "[data-save]"; hint = ""; }
      dialog.querySelectorAll(".is-next").forEach(el => { el.classList.remove("is-next"); el.removeAttribute("aria-describedby"); });
      query("[data-next]").id = "studylog-download-next";
      query("[data-next]").textContent = hint;
      // 案内の欄は常に場所を取っておき、文が無いときは見えなくするだけにする（下の内容を押し下げない）。
      query("[data-next]").parentElement.classList.toggle("is-empty", !hint);
      if (next) { query(next).classList.add("is-next"); query(next).setAttribute("aria-describedby", "studylog-download-next"); }
    };
    const go = step => {
      state.step = step;
      update();
      query(`[data-step="${step}"]`).focus({ preventScroll: true });
      query(".studylog-download-page").scrollTop = 0;
      dialog.scrollTop = 0;
    };
    const dateCourses = date => new Set([
      ...slots.filter(item => item.date === date).map(item => item.classId),
      ...[...directories, ...[...state.directoryCache.values()].flat()].filter(item => item.lessonDate === date).map(item => item.classId),
      ...(scope.classId && date === initialDate ? [scope.classId] : []),
      ...(lessonScope || []).filter(item => item.date === date).map(item => item.classId)
    ].filter(Boolean));
    const renderCourses = (selectNew = false) => {
      const previous = new Set([...dialog.querySelectorAll("[data-class]")].map(input => input.dataset.class));
      const available = new Set([...dates].flatMap(date => [...dateCourses(date)]));
      for (const classId of classes) if (!available.has(classId)) classes.delete(classId);
      query("[data-courses]").innerHTML = courses.filter(item => available.has(item.classId)).map(item => {
        if (selectNew && !previous.has(item.classId)) classes.add(item.classId);
        return `<label><input type="checkbox" data-class="${escape(item.classId)}" ${classes.has(item.classId) ? "checked" : ""}>${escape(courseName(item.classId))}</label>`;
      }).join("") || '<small>選択した日付にある科目はまだ確認できていません。スタログで該当週の時間割を表示してから開き直してください。</small>';
      state.pendingRounds = state.pendingRounds.filter(item => dates.has(item.date) && classes.has(item.classId));
    };
    const keptDates = new Set();
    const renderDates = () => {
      const choices = [...new Set([initialDate, ...slots.map(item => item.date), ...directories.map(item => item.lessonDate), ...dates].filter(date => date === "@current" || StudylogDateRules.validIsoDate(date)))].sort();
      const months = [...new Set(choices.filter(date => date !== "@current").map(date => date.slice(0, 7)))];
      const month = query("[data-month]").value || (initialDate === "@current" ? months.at(-1) : initialDate.slice(0, 7));
      query("[data-month]").innerHTML = months.map(value => `<option value="${value}">${Number(value.slice(0, 4))}年${Number(value.slice(5))}月</option>`).join("");
      query("[data-month]").value = months.includes(month) ? month : months.at(-1) || "";
      query("[data-month]").disabled = state.busy || !months.length;
      // 選んだ日付を先頭へ並べ替えると、押した位置の日付が入れ替わるため、並びは日付順のまま固定する。
      query("[data-dates]").innerHTML = choices.map(date => `<label class="studylog-download-date"><input type="checkbox" data-date="${escape(date)}" ${dates.has(date) ? "checked" : ""}><span class="studylog-download-date-copy"><span>${escape(dateLabel(date))}</span><small data-date-courses>${escape([...dateCourses(date)].map(courseName).join("、") || "科目未確認")}</small></span></label>`).join("");
      filterDates();
    };
    const filterDates = () => {
      // 表示中の月以外の日付は、選択中か、この月の表示中にチェックを外したものだけ残す（外した途端に消して並びを詰めない）。
      dialog.querySelectorAll("[data-date]").forEach(input => { input.closest("label").hidden = !input.checked && !keptDates.has(input.dataset.date) && input.dataset.date !== "@current" && input.dataset.date.slice(0, 7) !== query("[data-month]").value; });
      query("[data-date-summary]").textContent = query("[data-date-summary]").title = dates.size ? `選択中 ${dates.size}日: ${[...dates].sort().map(dateLabel).join("、")}` : "対象の日付を選んでください。";
    };
    const renderItems = () => {
      const groups = new Map();
      state.items.forEach((item, index) => {
        const key = `${item.date}:${item.classId}`;
        if (!groups.has(key)) groups.set(key, { item, rows: [] });
        const type = item.kind === "url" ? "LINK" : item.filename.match(/\.([a-z\d]{1,7})$/i)?.[1].toUpperCase() || "FILE";
        groups.get(key).rows.push(`<div class="studylog-download-item-row"><label class="studylog-download-item"><input type="checkbox" data-item="${index}" ${item.selected ? "checked" : ""}><span class="studylog-download-file-type" aria-hidden="true">${escape(type)}</span><span class="studylog-download-item-copy"><span class="studylog-download-item-title">${escape(item.title)}</span><small>${item.kind === "url" ? "リンクファイル · .html" : escape(`${type} ファイル`)}</small></span></label>${item.kind === "url" ? `<a class="studylog-download-url" href="${escape(item.url)}" target="_blank" rel="noopener noreferrer">${escape(item.url)}</a><div class="studylog-download-link-actions"><button type="button" data-shortcut="${index}">Windows用ショートカットをダウンロード (.url)</button></div>` : ""}</div>`);
      });
      for (const item of state.lessons) {
        const key = `${item.date}:${item.classId}`;
        if (!groups.has(key)) groups.set(key, { item, rows: [] });
        if (item.message) groups.get(key).rows.push(`<small class="studylog-download-unavailable" data-unavailable>${escape(item.title ? `${item.title}: ${item.message}` : item.message)}</small>`);
      }
      for (const item of state.pendingRounds.filter(item => !state.roundChoices.has(item.key))) {
        const key = `${item.date}:${item.classId}`;
        if (!groups.has(key)) groups.set(key, { item, rows: [] });
        groups.get(key).rows.push('<small class="studylog-download-unavailable" data-unavailable>授業回が未選択のため取得していません。「授業回」で指定できます。この科目を含めず保存することもできます。</small>');
      }
      const byDate = new Map();
      for (const { item, rows } of groups.values()) {
        if (!byDate.has(item.date)) byDate.set(item.date, []);
        const name = escape(courseName(item.classId));
        byDate.get(item.date).push(`<section class="studylog-download-item-group" data-item-group><h4><span>${name}</span><small data-group-count></small></h4><div class="studylog-download-course-actions"><button type="button" data-course-all="${escape(item.classId)}" aria-label="${name}を全選択">全選択</button><button type="button" data-course-none="${escape(item.classId)}" aria-label="${name}の全選択を解除">全選択解除</button><button type="button" data-course-skip-url="${escape(item.classId)}" aria-label="${name}のURL関連を選択しない">URL関連を選択しない</button></div><div class="studylog-download-item-grid">${rows.length ? rows.join("") : '<small class="studylog-download-unavailable" data-unavailable>保存できる配布物・URLはありません。</small>'}</div></section>`);
      }
      query("[data-items]").innerHTML = [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, sections]) => `<section class="studylog-download-date-group"><h4 data-item-date="${escape(date)}">${escape(dateLabel(date))}</h4>${sections.join("")}</section>`).join("") || "ダウンロード可能な配布物はありません。";
      update();
    };
    const busy = value => {
      state.busy = value;
      dialog.querySelectorAll("input, select, button:not([data-close]):not([data-cancel])").forEach(el => { el.disabled = value; });
      query("[data-cancel]").hidden = !value;
      update();
    };
    const showErrors = errors => { query("[data-errors]").innerHTML = errors.map(error => `<li>${escape(error)}</li>`).join(""); query("[data-error-details]").hidden = !errors.length; };
    const renderRounds = () => {
      query("[data-rounds]").innerHTML = state.pendingRounds.map(item => `<label><span>${escape(dateLabel(item.date))} · ${escape(courseName(item.classId))}</span><select data-round="${escape(item.key)}"><option value="">授業回を選んでください</option>${item.options.map(option => `<option value="${escape(option.directoryId)}" ${state.roundChoices.get(item.key) === option.directoryId ? "selected" : ""}>${escape(option.title || `授業回 ${option.directoryId}`)}</option>`).join("")}</select></label>`).join("");
    };
    const load = async () => {
      clearTimeout(state.loadTimer);
      state.loadTimer = null;
      if (state.busy) return;
      if (!dates.size || !classes.size) return;
      busy(true);
      state.loaded = false;
      state.completed = false;
      state.controller = new AbortController();
      const signal = state.controller.signal;
      const errors = [];
      const targets = [];
      state.pendingRounds = [];
      const retained = new Map(state.items.map(item => [item.key, item.selected]));
      const items = [];
      const lessons = [];
      status("日付に対応する授業と配布物を取得しています…");
      try {
        if (lessonScope) targets.push(...lessonScope);
        else if (scope.directoryId && classes.has(scope.classId) && dates.has(initialDate)) targets.push({ ...scope, date: initialDate });
        for (const classId of lessonScope ? [] : classes) {
          if (signal.aborted) break;
          // 授業回から開いた場合、同日の別の回を初期対象に混ぜない。
          const isCurrentRound = date => scope.directoryId && classId === scope.classId && date === initialDate;
          const relevant = slots.filter(item => item.classId === classId && dates.has(item.date) && !isCurrentRound(item.date));
          relevant.filter(item => item.directoryId).forEach(item => targets.push(item));
          let available = directories.filter(item => item.classId === classId);
          // カレンダーのリンクは同日の最初の単元だけの場合がある。直近に取得済みでなければ実施単元一覧で同日の全単元を確認する。
          const needsDates = [...dates].some(date => date !== "@current" && !isCurrentRound(date));
          if (needsDates) {
            try {
              if (!state.directoryCache.has(classId)) {
                if (available.length && StudylogDateRules.isFreshLessonSchedule?.(snapshot, helpers.academicYear, classId)) {
                  state.directoryCache.set(classId, available);
                } else if (helpers.fetchCourseLessons) {
                  const pair = await helpers.fetchCourseLessons(classId, helpers.academicYear, signal);
                  if (pair.scheduleError) errors.push(`${helpers.courseName(classId)}: 授業日付の取得に失敗しました。${pair.scheduleError.message}`);
                  const merged = new Map(available.map(item => [item.directoryId, item]));
                  for (const item of pair.directories) merged.set(item.directoryId, { ...merged.get(item.directoryId), ...Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) });
                  state.directoryCache.set(classId, [...merged.values()]);
                } else {
                  const fetched = await helpers.fetchDirectories(classId, helpers.academicYear, signal);
                  const dated = await helpers.fetchDates(classId, helpers.academicYear, signal, fetched).catch(error => {
                    errors.push(`${helpers.courseName(classId)}: 授業日付の取得に失敗しました。${error.message}`);
                    return [];
                  });
                  // 日付が明示された既存情報は、日付のない見出しで消さない。
                  const merged = new Map(available.map(item => [item.directoryId, item]));
                  for (const item of [...fetched, ...dated]) merged.set(item.directoryId, { ...merged.get(item.directoryId), ...Object.fromEntries(Object.entries(item).filter(([, value]) => value !== undefined)) });
                  state.directoryCache.set(classId, [...merged.values()]);
                }
              }
              available = state.directoryCache.get(classId);
            } catch (error) { errors.push(`${helpers.courseName(classId)}: 授業一覧の取得に失敗しました。${error.message}`); }
          }
          for (const date of dates) {
            if (isCurrentRound(date)) continue;
            const matches = available.filter(item => item.lessonDate === date && StudylogDateRules.isConfirmedDateSource(item.dateSource));
            matches.forEach(item => targets.push({ ...item, date }));
            if (date === "@current" || matches.length || relevant.some(item => item.date === date && item.directoryId)) continue;
            if (slots.some(item => item.date === date) && !relevant.some(item => item.date === date)) continue;
            const options = available.filter(item => item.directoryId && item.directoryId !== "0");
            if (options.length) {
              const key = `${date}:${classId}`;
              const chosen = options.find(item => item.directoryId === state.roundChoices.get(key));
              if (!chosen) state.roundChoices.delete(key);
              state.pendingRounds.push({ key, date, classId, options });
              if (chosen) targets.push({ ...chosen, date });
            } else {
              errors.push(`${date} ${courseName(classId)}: 選択できる授業回がありません。「配布物を取得」で再取得してください。`);
              lessons.push({ date, classId, message: "配布物を取得できませんでした。授業回を確認できません。" });
            }
          }
        }
        for (const target of unique(targets, item => `${item.date}:${item.classId}:${item.directoryId}`)) {
          if (signal.aborted) break;
          const href = `/lms/class/${encodeURIComponent(target.classId)}/${encodeURIComponent(target.directoryId)}/`;
          const lesson = { ...target, message: "" };
          lessons.push(lesson);
          try {
            const onPage = location.origin === ORIGIN && helpers.context.classId === target.classId && helpers.context.directoryId === target.directoryId;
            const doc = onPage ? document : new DOMParser().parseFromString(await helpers.fetchMaterials(target.classId, target.directoryId, signal), "text/html");
            if (signal.aborted) break;
            if (doc.querySelector('input[type="password"]')) throw new Error("スタログに再ログインしてください。");
            const onError = error => { lesson.message = "一部の配布物を取得できませんでした。再取得できます。"; errors.push(`${target.date} ${courseName(target.classId)}: ${error}`); };
            const baseUrl = new URL(href, ORIGIN).href;
            const materialItems = [...await resolveFileItems(doc, baseUrl, signal, onError), ...await resolveUrlItems(doc, baseUrl, signal, onError)];
            for (const item of materialItems) {
              const key = `${target.date}:${target.classId}:${item.url}`;
              items.push({ ...target, ...item, key, selected: retained.get(key) ?? true });
            }
          } catch (error) { lesson.message = "配布物を取得できませんでした。再取得できます。"; errors.push(`${target.date} ${courseName(target.classId)}: 配布物の取得に失敗しました。${error.message}`); }
        }
        if (signal.aborted) { status("取得を中止しました。「配布物を取得」で再取得できます。"); return; }
        state.items = unique(items, item => item.key);
        state.lessons = lessons;
        state.loaded = true;
        renderItems();
        const remaining = state.pendingRounds.filter(item => !state.roundChoices.has(item.key)).length;
        status(`${remaining ? `${remaining}件の日付・科目は授業回を選択してください。` : ""}${errors.length ? "取得できなかった授業があります。" : ""}`);
      } finally { renderCourses(); renderDates(); renderRounds(); showErrors(errors); busy(false); }
    };
    const scheduleLoad = () => {
      clearTimeout(state.loadTimer);
      if (!dates.size || !classes.size) { update(); return; }
      status("選択を確認しています。2.5秒後に配布物を自動取得します…");
      state.loadTimer = setTimeout(() => {
        if (dialog.open && !state.busy) load().catch(error => status(`取得に失敗しました。${error.message}`));
      }, 2500);
      update();
    };
    const rememberSettings = () => chrome.storage.local.set({ [Rules.SETTINGS_KEY]: { folder: folderName(), group: query("[data-group]").value, naming: query("[data-naming]").value } }).catch(() => {});
    // Windows用のショートカット。Chrome は .url をフォルダーへ直接書き込ませないため、保存先の指定に関係なくダウンロードする。
    const downloadShortcut = item => {
      const url = URL.createObjectURL(new Blob([`[InternetShortcut]\r\nURL=${item.url}\r\n`], { type: "application/octet-stream" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = saveName(item, item.filename.replace(/\.html$/i, ".url"));
      link.hidden = true;
      dialog.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      status(`Chromeにショートカットのダウンロードを要求しました。ダウンロードの完了はChromeで確認してください。${target.toFolder() ? "ショートカット（.url）は、指定したフォルダーには保存できません。" : ""}`);
    };
    // URL教材は、開くとリンク先へ移動できるHTMLとして保存する。自動転送やスクリプトは含めない。
    const linkHtml = item => `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(item.title)}</title><style>body{font:16px/1.7 sans-serif;max-width:760px;margin:48px auto;padding:0 24px;overflow-wrap:anywhere}a{color:#176b4d}</style><h1>${escape(item.title)}</h1><p>${escape(item.date === "@current" ? "日付未確認" : item.date)} · ${escape(courseName(item.classId))}</p><a href="${escape(item.url)}" rel="noopener noreferrer">${escape(item.url)}</a></html>`;
    const save = async () => {
      if (state.busy || !state.loaded) return;
      const pending = selected();
      if (!pending.length) return;
      if (target.missing()) return;
      // 保存先のフォルダーは、許可を待つ間に指定されることがある。許可が出てから読み直す。
      const toFolder = target.toFolder();
      let folder = null;
      state.controller = new AbortController();
      const signal = state.controller.signal;
      const cancel = () => { if (!toFolder) chrome.runtime.sendMessage({ type: "studylog-bridge:download-cancel" }).catch(() => {}); };
      signal.addEventListener("abort", cancel);
      busy(true);
      const errors = [];
      let saved = 0;
      let stopped = "";
      const saveToDownloads = async (item, request) => {
        const result = await chrome.runtime.sendMessage({ type: "studylog-bridge:download", directory: directoryOf(item), ...request });
        if (!result) throw new Error("拡張機能が応答しません。ページを再読み込みしてください。");
        if (Number.isInteger(result.id)) state.lastDownloadId = result.id;
        if (result.canceled) state.controller.abort();
        if (!result.ok) throw new Error(result.error || "保存できませんでした。");
      };
      try {
        if (!await target.allow(signal, () => status("保存の許可用のウィンドウを開きました。そこで許可してください。"))) {
          status(signal.aborted ? "" : Destination.DENIED);
          return;
        }
        folder = target.folder();
        for (const item of pending) {
          if (signal.aborted) break;
          status(`保存中 ${saved + errors.length + 1} / ${pending.length}件: ${item.title}`);
          try {
            if (folder) {
              await Destination.write(folder, item.kind === "url"
                ? { directory: directoryOf(item), filename: saveName(item), content: linkHtml(item) }
                : { directory: directoryOf(item), url: item.url, prefix: prefixOf(item), fallbackName: item.filename }, signal);
            } else {
              await saveToDownloads(item, item.kind === "url"
                ? { url: Rules.dataUrl(linkHtml(item), "text/html"), filename: saveName(item) }
                // 名前はサーバーが返したもの（Content-Disposition）を優先し、命名規則はbackground.jsで当てる。
                : { url: item.url, prefix: prefixOf(item), fallbackName: item.filename, rejectHtml: true });
            }
            item.selected = false;
            saved++;
            state.completed = !selected().length;
          } catch (error) {
            if (signal.aborted) break;
            if (error instanceof Destination.FolderError) { stopped = error.message; break; }
            errors.push(`${item.title}: ${error.message}`);
          }
        }
        renderItems();
        status(`${saved}件を${folder ? `「${folder.name}」に` : ""}保存しました。${signal.aborted ? "処理を中止しました。残りは再実行できます。" : stopped || (errors.length ? `${errors.length}件の保存に失敗しました。失敗した項目は再実行できます。` : "")}`);
        showErrors(errors);
      } finally { signal.removeEventListener("abort", cancel); busy(false); }
    };
    dialog.addEventListener("close", () => { target.release(); clearTimeout(state.loadTimer); state.controller?.abort(); dialog.remove(); if (active === state) active = null; if (anchor.isConnected) anchor.focus(); });
    dialog.addEventListener("cancel", () => state.controller?.abort());
    dialog.addEventListener("change", event => {
      const input = event.target;
      if (input.matches("[data-date], [data-class]")) {
        const set = input.hasAttribute("data-date") ? dates : classes;
        const key = input.dataset.date || input.dataset.class;
        if (input.checked) set.add(key); else set.delete(key);
        if (input.hasAttribute("data-date")) keptDates.add(key);
        state.pendingRounds = state.pendingRounds.filter(item => dates.has(item.date) && classes.has(item.classId));
        renderRounds();
        state.loaded = false;
        state.completed = false;
        if (input.hasAttribute("data-date")) { renderCourses(true); renderRounds(); filterDates(); }
        scheduleLoad();
      } else if (input.matches("[data-round]")) {
        if (input.value) state.roundChoices.set(input.dataset.round, input.value); else state.roundChoices.delete(input.dataset.round);
        state.loaded = false; state.completed = false;
        scheduleLoad();
      } else if (input.matches("[data-month]")) { keptDates.clear(); filterDates(); }
      else if (input.matches("[data-item]")) { state.items[Number(input.dataset.item)].selected = input.checked; state.completed = false; update(); }
      else if (input.matches("[data-group], [data-naming], [data-folder-input]")) { update(); rememberSettings(); }
    });
    dialog.addEventListener("input", event => { if (event.target.matches("[data-folder-input]")) update(); });
    dialog.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.hasAttribute("data-close")) close();
      else if (button.hasAttribute("data-step")) go(Number(button.dataset.step));
      else if (button.hasAttribute("data-back")) go(state.step === 3 && !state.pendingRounds.length ? 1 : state.step - 1);
      else if (button.hasAttribute("data-forward")) {
        if (state.step === 2 && state.loaded) go(3);
        else if (state.step === 1 || state.step === 2) {
          (state.loaded ? Promise.resolve() : load()).then(() => { if (!state.controller?.signal.aborted && dialog.open) go(state.pendingRounds.some(item => !state.roundChoices.has(item.key)) ? 2 : 3); }).catch(error => status(`取得に失敗しました。${error.message}`));
        } else go(state.step === 0 ? 1 : 4);
      }
      else if (button.hasAttribute("data-cancel")) state.controller?.abort();
      else if (button.hasAttribute("data-load")) load().catch(error => status(`取得に失敗しました。${error.message}`));
      else if (button.hasAttribute("data-show-folder")) chrome.runtime.sendMessage({ type: "studylog-bridge:download-show", id: state.lastDownloadId }).catch(() => {});
      else if (button.hasAttribute("data-save")) save().catch(error => status(`保存に失敗しました。${error.message}`));
      else if (button.hasAttribute("data-shortcut")) downloadShortcut(state.items[Number(button.dataset.shortcut)]);
      else if (button.hasAttribute("data-all") || button.hasAttribute("data-none")) { state.items.forEach(item => { item.selected = button.hasAttribute("data-all"); }); state.completed = false; renderItems(); }
      else if (button.hasAttribute("data-course-all") || button.hasAttribute("data-course-none")) {
        const classId = button.dataset.courseAll || button.dataset.courseNone;
        state.items.filter(item => item.classId === classId).forEach(item => { item.selected = button.hasAttribute("data-course-all"); });
        state.completed = false; renderItems();
      }
      else if (button.hasAttribute("data-course-skip-url")) {
        // ファイルの選択はそのままにして、URL（LINK）の項目だけ外す。
        state.items.filter(item => item.classId === button.dataset.courseSkipUrl && item.kind === "url").forEach(item => { item.selected = false; });
        state.completed = false; renderItems();
      }
      else if (button.hasAttribute("data-date-add")) {
        const date = query("[data-add-date]").value;
        if (!StudylogDateRules.validIsoDate(date)) return;
        dates.add(date); renderDates(); renderCourses(true); state.loaded = false; state.completed = false; update();
        scheduleLoad();
      }
    });
    renderDates();
    renderCourses();
    dialog.showModal();
    const [settings] = await Promise.all([
      chrome.storage.local.get(Rules.SETTINGS_KEY).then(stored => stored?.[Rules.SETTINGS_KEY] || {}).catch(() => ({})),
      target.ready
    ]);
    if (!dialog.open || active !== state) return;
    query("[data-folder-input]").value = Rules.folderOf(settings);
    query("[data-group]").value = ["none", "course", "date"].includes(settings.group) ? settings.group : "none";
    query("[data-naming]").value = ["original", "date", "course", "date-course"].includes(settings.naming) ? settings.naming : "original";
    // フォルダー分けを使っている人だけ、最初から開いておく。
    query("[data-folder-options]").open = Boolean(folderName()) || query("[data-group]").value !== "none";
    update();
    if (scope.directoryId || lessonScope) await load();
    else scheduleLoad();
  }

  globalThis.StudylogBulkDownload = { render, clear, open };
})();
