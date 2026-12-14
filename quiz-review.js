(() => {
  "use strict";

  const Export = globalThis.StudylogQuizExport;
  const Import = globalThis.StudylogQuizImport;
  const CACHE_STORAGE_KEY = "studylogQuizReviewCacheV1";
  const CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

  let enabled = !globalThis.StudylogQuizSettings;
  let reviewBox = null;
  let debounceTimer = 0;
  let fetchToken = 0;
  let fetchedKey = "";
  let cachedRowsForSubmit = null;

  function formQuizKey(form) {
    const quizId = form?.querySelector('[name="quiz_id"]')?.value || "";
    const contentId = form?.querySelector('[name="content_id"]')?.value || "";
    if (quizId || contentId) return `quiz:${quizId}:content:${contentId}`;
    return `path:${location.pathname}`;
  }

  function readParams(form) {
    const params = {};
    for (const key of ["quiz_id", "content_id", "plugin_id"]) {
      const value = form?.querySelector(`[name="${key}"]`)?.value;
      if (value) params[key] = value;
    }
    return params.quiz_id && params.content_id && params.plugin_id ? params : null;
  }

  function readCache(quizKey) {
    try {
      const raw = sessionStorage.getItem(CACHE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || Date.now() - Number(parsed.updatedAt || 0) > CACHE_MAX_AGE_MS) {
        sessionStorage.removeItem(CACHE_STORAGE_KEY);
        return null;
      }
      if (quizKey && parsed.quizKey !== quizKey) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function writeCache(cache) {
    try {
      sessionStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify({ ...cache, updatedAt: Date.now() }));
    } catch {
      // sessionStorage が使えない環境では保存しない。
    }
  }

  function clearCache() {
    fetchedKey = "";
    cachedRowsForSubmit = null;
    try {
      sessionStorage.removeItem(CACHE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  function toReviewEntries(form, pageNumber) {
    if (!Import?.readEditableQuestions) return [];
    const questions = Import.readEditableQuestions(form, pageNumber);
    return questions.map((q) => {
      let answer = q.currentPreview || "";
      let answered = q.kind === "file" ? Boolean(answer.trim()) : q.hasExisting;
      if (q.kind === "written" && Array.isArray(q.rawValues) && q.rawValues.length > 1) {
        const filled = q.rawValues.filter(Boolean).length;
        answered = filled === q.rawValues.length;
        answer = filled > 0 ? q.rawValues.map((v, idx) => `(${idx + 1}) ${v || "未入力"}`).join("\n") : "";
      }
      return {
        key: q.key,
        page: String(q.page),
        number: String(q.number),
        instruction: q.instruction,
        kind: q.kind,
        answer,
        answered
      };
    });
  }

  function recordCurrentEntryForm(form) {
    if (!enabled || !form) return;
    const page = String(Export?.currentQuestionPage?.(form) || form.querySelector('[name="prev_page_number"]')?.value || "1");
    if (!/^\d+$/.test(page)) return;
    const entries = toReviewEntries(form, page);
    if (!entries.length) return;
    const quizKey = formQuizKey(form);
    const existing = readCache(quizKey) || { quizKey, params: null, pages: {}, knownPages: [] };
    const pageInfo = Export?.questionPages ? Export.questionPages(form, page) : { pages: [page], params: null };
    const params = pageInfo.params || readParams(form) || existing.params;
    const knownPages = [...new Set([...(existing.knownPages || []), ...(pageInfo.pages || [page])])].sort((a, b) => Number(a) - Number(b));
    existing.pages[page] = entries;
    existing.params = params;
    existing.knownPages = knownPages;
    writeCache(existing);
  }

  function findSubmitTarget() {
    if (document.querySelector("#form-answers")) return null;
    const formQuiz = document.querySelector("#form-quiz");
    if (!formQuiz) return null;
    const isSubmit = Boolean(formQuiz.querySelector(".a-send-quiz, .a-retry-quiz")) || /\(提出\)/.test(document.title);
    if (!isSubmit) return null;
    const container = document.querySelector("#div-questions") || formQuiz.parentElement || formQuiz;
    return { formQuiz, container };
  }

  function mergeEntries(cachePages, serverPages) {
    const pagesMap = new Map();
    for (const [page, list] of Object.entries(cachePages || {})) {
      pagesMap.set(String(page), list);
    }
    for (const [page, list] of Object.entries(serverPages || {})) {
      const existing = pagesMap.get(String(page));
      if (!existing?.length) {
        pagesMap.set(String(page), list);
        continue;
      }
      // サーバーの最新値をベースにしつつ、直前画面で保存されたばかりで空だった場合は入力控えで補う。
      const byKey = new Map(existing.map((item) => [item.key, item]));
      pagesMap.set(String(page), list.map((item) => {
        if (item.answered) return item;
        const cached = byKey.get(item.key);
        if (cached?.answered) return cached;
        return !item.answer.trim() && cached?.answer?.trim() ? cached : item;
      }));
    }
    return [...pagesMap.keys()]
      .sort((a, b) => Number(a) - Number(b))
      .flatMap((page) => pagesMap.get(page) || []);
  }

  async function fetchServerPages(params, knownPages) {
    if (!params || !Export?.fetchQuestionDocument) return null;
    const serverPages = {};
    const firstForm = await Export.fetchQuestionDocument(params, "1").catch(() => null);
    if (!firstForm) return null;
    serverPages["1"] = toReviewEntries(firstForm, "1");
    const pageInfo = Export.questionPages ? Export.questionPages(firstForm, "1") : { pages: ["1"] };
    const pagesToFetch = [...new Set([...(pageInfo.pages || []), ...(knownPages || [])])]
      .filter((p) => p !== "1" && /^\d+$/.test(p))
      .sort((a, b) => Number(a) - Number(b));
    for (const page of pagesToFetch) {
      const remoteForm = await Export.fetchQuestionDocument(params, page).catch(() => null);
      if (remoteForm) serverPages[page] = toReviewEntries(remoteForm, page);
    }
    return serverPages;
  }

  function renderPanel(target, entries) {
    const { formQuiz, container } = target;
    if (!reviewBox || !reviewBox.isConnected) {
      reviewBox = document.createElement("section");
      reviewBox.id = "studylog-quiz-review";
      reviewBox.setAttribute("aria-labelledby", "studylog-quiz-review-title");
      const existingToolbar = container.querySelector("#studylog-quiz-export-toolbar");
      const alertBox = container.querySelector(".alert");
      if (existingToolbar && existingToolbar.parentElement === container) existingToolbar.after(reviewBox);
      else if (alertBox && alertBox.parentElement === container) alertBox.after(reviewBox);
      else if (formQuiz.parentElement === container) formQuiz.before(reviewBox);
      else container.prepend(reviewBox);
    }

    const total = entries.length;
    const answeredCount = entries.filter((e) => e.answered).length;
    const unansweredCount = total - answeredCount;
    const pages = new Set(entries.map((e) => e.page));
    const showPageCol = pages.size > 1;
    const kindLabel = { written: "記述式", choice: "選択式", select: "プルダウン", file: "添付ファイル", unsupported: "その他" };

    const head = document.createElement("div");
    head.className = "studylog-quiz-review-head";
    const titleWrap = document.createElement("div");
    titleWrap.className = "studylog-quiz-review-title-wrap";
    const h2 = document.createElement("h2");
    h2.id = "studylog-quiz-review-title";
    h2.textContent = "回答の振り返り";
    const summary = document.createElement("p");
    summary.className = "studylog-quiz-review-summary";
    summary.textContent = total ? `全 ${total}問・回答済み ${answeredCount}問` : "";
    titleWrap.append(h2, summary);
    if (unansweredCount > 0) {
      const warn = document.createElement("span");
      warn.className = "studylog-quiz-review-warn-pill";
      warn.textContent = `未回答 ${unansweredCount}問`;
      titleWrap.append(warn);
    }

    const controls = document.createElement("div");
    controls.className = "studylog-quiz-review-controls";
    const filterLabel = document.createElement("label");
    filterLabel.className = "studylog-quiz-review-filter";
    const filterCheckbox = document.createElement("input");
    filterCheckbox.type = "checkbox";
    filterCheckbox.dataset.onlyUnanswered = "1";
    filterCheckbox.disabled = unansweredCount === 0;
    filterLabel.append(filterCheckbox, "未回答のみ表示");
    controls.append(filterLabel);
    head.append(titleWrap, controls);

    if (!total) {
      const empty = document.createElement("p");
      empty.className = "studylog-quiz-review-empty";
      empty.textContent = "表示できる回答データがありません。下の「１ページに戻って見直しをします」から確認してください。";
      reviewBox.replaceChildren(head, empty);
      return;
    }

    const wrap = document.createElement("div");
    wrap.className = "studylog-quiz-review-table-wrap";
    const table = document.createElement("table");
    table.className = "studylog-quiz-review-table";
    const thead = table.createTHead();
    const headRow = thead.insertRow();
    const headings = showPageCol ? ["ページ", "番号", "問題文", "あなたの回答"] : ["番号", "問題文", "あなたの回答"];
    headings.forEach((label, idx) => {
      const th = document.createElement("th");
      th.textContent = label;
      if (showPageCol && idx === 0) th.className = "studylog-quiz-review-col-page";
      if ((showPageCol && idx === 1) || (!showPageCol && idx === 0)) th.className = "studylog-quiz-review-col-num";
      if ((showPageCol && idx === 2) || (!showPageCol && idx === 1)) th.className = "studylog-quiz-review-col-question";
      headRow.append(th);
    });

    const tbody = table.createTBody();
    const renderRows = (onlyUnanswered) => {
      const visible = onlyUnanswered ? entries.filter((e) => !e.answered) : entries;
      const frag = document.createDocumentFragment();
      for (const entry of visible) {
        const tr = document.createElement("tr");
        tr.dataset.answered = String(entry.answered);
        if (showPageCol) {
          const tdP = document.createElement("td");
          tdP.className = "studylog-quiz-review-col-page";
          tdP.textContent = `P${entry.page}`;
          tr.append(tdP);
        }
        const tdNum = document.createElement("td");
        tdNum.className = "studylog-quiz-review-col-num";
        tdNum.textContent = entry.number;

        const tdQ = document.createElement("td");
        tdQ.className = "studylog-quiz-review-col-question";
        const qDiv = document.createElement("div");
        qDiv.className = "studylog-quiz-review-qtext";
        qDiv.textContent = entry.instruction;
        const kindSpan = document.createElement("span");
        kindSpan.className = "studylog-quiz-review-kind";
        kindSpan.textContent = kindLabel[entry.kind] || "その他";
        tdQ.append(qDiv, kindSpan);

        const tdA = document.createElement("td");
        if (entry.answered || entry.answer.trim()) {
          const ansDiv = document.createElement("div");
          ansDiv.className = "studylog-quiz-review-answer";
          ansDiv.textContent = entry.answer;
          tdA.append(ansDiv);
        } else {
          const badge = document.createElement("span");
          badge.className = "studylog-quiz-review-unanswered";
          badge.textContent = "未回答";
          tdA.append(badge);
        }

        tr.append(tdNum, tdQ, tdA);
        frag.append(tr);
      }
      tbody.replaceChildren(frag);
    };

    renderRows(false);
    filterCheckbox.addEventListener("change", () => renderRows(filterCheckbox.checked));
    wrap.append(table);
    reviewBox.replaceChildren(head, wrap);
  }

  function removePanel() {
    if (reviewBox) {
      reviewBox.remove();
      reviewBox = null;
    }
  }

  function clear({ keepCache = false } = {}) {
    window.clearTimeout(debounceTimer);
    debounceTimer = 0;
    removePanel();
    if (!keepCache) clearCache();
  }

  function sync() {
    if (!enabled) {
      clear({ keepCache: false });
      return;
    }

    const entryForm = document.querySelector("#form-answers");
    if (entryForm) {
      removePanel();
      recordCurrentEntryForm(entryForm);
      return;
    }

    if (/\/quiz\/result\//.test(location.pathname)) {
      clear({ keepCache: false });
      return;
    }

    const submitTarget = findSubmitTarget();
    if (!submitTarget) {
      removePanel();
      return;
    }

    const quizKey = formQuizKey(submitTarget.formQuiz);
    const cache = readCache(quizKey);
    const initialEntries = mergeEntries(cache?.pages, null);

    if (!reviewBox?.isConnected) {
      renderPanel(submitTarget, cachedRowsForSubmit || initialEntries);
    }

    const params = readParams(submitTarget.formQuiz) || cache?.params;
    if (params && fetchedKey !== quizKey) {
      fetchedKey = quizKey;
      const token = ++fetchToken;
      fetchServerPages(params, cache?.knownPages).then((serverPages) => {
        if (!enabled || token !== fetchToken || !serverPages) return;
        const latestTarget = findSubmitTarget();
        if (!latestTarget) return;
        const latestCache = readCache(quizKey);
        const merged = mergeEntries(latestCache?.pages, serverPages);
        cachedRowsForSubmit = merged;
        if (merged.length) renderPanel(latestTarget, merged);
      }).catch(() => {});
    }
  }

  function setEnabled(next) {
    const value = Boolean(next);
    if (value === enabled) return;
    enabled = value;
    if (!enabled) clear({ keepCache: false });
    else sync();
  }

  function scheduleRecord() {
    if (!enabled) return;
    const form = document.querySelector("#form-answers");
    if (!form) return;
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => recordCurrentEntryForm(document.querySelector("#form-answers")), 120);
  }

  document.addEventListener("input", (event) => {
    if (enabled && event.target?.closest?.("#form-answers")) scheduleRecord();
  }, true);

  document.addEventListener("change", (event) => {
    if (enabled && event.target?.closest?.("#form-answers")) recordCurrentEntryForm(document.querySelector("#form-answers"));
  }, true);

  document.addEventListener("click", (event) => {
    if (!enabled) return;
    const form = document.querySelector("#form-answers");
    if (form && event.target?.closest?.(".a-send-answers, .a-move-page")) {
      recordCurrentEntryForm(form);
    }
  }, true);

  window.addEventListener("pagehide", () => {
    if (!enabled) return;
    const form = document.querySelector("#form-answers");
    if (form) recordCurrentEntryForm(form);
  });

  globalThis.StudylogQuizReview = {
    sync,
    clear,
    setEnabled,
    findSubmitTarget,
    recordCurrentEntryForm
  };
})();
