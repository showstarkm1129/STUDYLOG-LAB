(() => {
  "use strict";

  const Rules = globalThis.StudylogQuizImportRules;
  const Export = globalThis.StudylogQuizExport;
  const writtenTypes = new Set(["text", "search", "number", "email", "url", "tel"]);
  const JOB_STORAGE_KEY = "studylogQuizImportJobV1";
  const JOB_MAX_AGE_MS = 2 * 60 * 60 * 1000;

  let active = null;
  let banner = null;
  let autoStepRunning = false;
  let waitingTransitionTimer = 0;

  const cleanText = (node) => Export?.cleanQuestionText
    ? Export.cleanQuestionText(node)
    : (node?.textContent || "").replace(/\r\n?/g, "\n").trim();

  const currentQuestionPage = (form) => Export?.currentQuestionPage
    ? Export.currentQuestionPage(form)
    : form?.querySelector('[name="prev_page_number"]')?.value || form?.querySelector('[name="page_number"]')?.value || "1";

  function currentQuizKey(form) {
    const quizId = form?.querySelector('[name="quiz_id"]')?.value || "";
    const contentId = form?.querySelector('[name="content_id"]')?.value || "";
    if (quizId || contentId) return `quiz:${quizId}:content:${contentId}`;
    return `path:${location.pathname}`;
  }

  function readEditableQuestions(form, pageNumber) {
    const page = String(pageNumber || currentQuestionPage(form) || "");
    if (!/^\d+$/.test(page)) return [];
    const introduction = [...form.querySelectorAll(".qtype-1 .div-instructions")].map(cleanText).filter(Boolean).join("\n\n");
    const list = [];
    const usedKeys = new Set();

    for (const question of form.querySelectorAll('.do_table[class*="question_"]')) {
      if (question.classList.contains("question_intro")) continue;
      const controls = [...question.querySelectorAll('[name^="answers["]')];
      const fileInputs = [...question.querySelectorAll('input[type="file"]')];
      const hasDropzone = Boolean(question.querySelector(".dropzone"));
      if (!controls.length && !fileInputs.length && !hasDropzone) continue;
      const instruction = cleanText(question.querySelector(".div-instructions"));
      if (!instruction) continue;
      const numberCell = question.closest("tr")?.cells[0];
      const number = numberCell && numberCell !== question ? cleanText(numberCell) : String(list.length + 1);

      const choices = controls.filter((c) => c.type === "radio" || c.type === "checkbox");
      const selects = controls.filter((c) => c.tagName === "SELECT");
      const writtenControls = controls.filter((c) =>
        c.tagName === "TEXTAREA" || (c.tagName === "INPUT" && (writtenTypes.has(c.type) || !c.getAttribute("type")))
      );
      const hasFileInput = fileInputs.length > 0;
      const hasFile = hasFileInput || (hasDropzone && !choices.length && !selects.length && !writtenControls.length);

      let key = `${page}::${controls[0]?.getAttribute("name") || fileInputs[0]?.getAttribute("name") || `q${list.length}`}`;
      if (usedKeys.has(key)) key = `${key}::${list.length}`;
      usedKeys.add(key);

      const fullText = [introduction, instruction].filter(Boolean).join("\n\n");
      const base = { key, page, number, instruction, fullText };

      if (hasFile) {
        const dzNames = [...question.querySelectorAll(".dz-preview [data-dz-name]")].map((el) => cleanText(el)).filter(Boolean);
        const linkNames = [...question.querySelectorAll('a[href*="/lms/file/"]')].map((el) => cleanText(el)).filter(Boolean);
        const inputNames = fileInputs.flatMap((c) => [...(c.files || [])].map((f) => f.name));
        const fileNames = [...new Set([...dzNames, ...linkNames, ...inputNames])];
        list.push({ ...base, kind: "file", hasFile: true, hasExisting: false, currentPreview: fileNames.join("\n"), controlNames: [] });
        continue;
      }

      if (choices.length) {
        const multiple = choices[0].type === "checkbox";
        const items = choices.map((control, index) => ({
          index,
          value: control.value,
          label: cleanText(control.labels?.[0] || control.closest("label") || control.parentElement) || control.value,
          control
        }));
        const selected = items.filter((item) => item.control.checked);
        list.push({
          ...base,
          kind: "choice",
          multiple,
          hasFile: false,
          choices: items.map(({ index, value, label }) => ({ index, value, label })),
          choiceControls: choices,
          controlNames: [...new Set(choices.map((c) => c.getAttribute("name")).filter(Boolean))],
          hasExisting: selected.length > 0,
          currentPreview: selected.map((item) => item.label).join("\n")
        });
        continue;
      }

      if (selects.length) {
        const selectGroups = selects.map((select) =>
          [...select.options]
            .filter((option) => !option.disabled && option.getAttribute("value") !== "")
            .map((option, index) => ({
              index,
              value: option.value,
              label: cleanText(option) || option.value
            }))
        );
        const selectedLabels = selects.map((select) => {
          const opt = select.options[select.selectedIndex];
          return opt && opt.getAttribute("value") !== "" ? cleanText(opt) || opt.value : "";
        }).filter(Boolean);
        list.push({
          ...base,
          kind: "select",
          hasFile: false,
          selectGroups,
          choices: selectGroups[0] || [],
          selectControls: selects,
          controlNames: selects.map((s) => s.getAttribute("name")).filter(Boolean),
          hasExisting: selectedLabels.length > 0,
          currentPreview: selectedLabels.join("\n")
        });
        continue;
      }

      if (writtenControls.length) {
        const controlTypes = writtenControls.map((c) =>
          c.tagName === "TEXTAREA" ? "textarea" : c.classList.contains("question_fill") ? "fill" : "text"
        );
        const rawValues = writtenControls.map((c) => c.value.replace(/\r\n?/g, "\n").trim());
        const existing = rawValues.filter(Boolean);
        list.push({
          ...base,
          kind: "written",
          hasFile: false,
          controlTypes,
          writtenControls,
          controlNames: writtenControls.map((c) => c.getAttribute("name")).filter(Boolean),
          hasExisting: existing.length > 0,
          currentPreview: existing.join("\n"),
          rawValues
        });
        continue;
      }

      list.push({ ...base, kind: "unsupported", hasFile: false, hasExisting: false, currentPreview: "", controlNames: [] });
    }
    return list;
  }

  function dispatchAnswerEvents(control, includeKeyup = false) {
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    if (includeKeyup) control.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true }));
  }

  function applyItemToQuestion(question, item) {
    if (!question || !item || question.hasFile) return false;
    if (question.kind === "written" && question.writtenControls?.length) {
      let changed = false;
      question.writtenControls.forEach((control, index) => {
        const nextValue = String(item.values?.[index] ?? "");
        if (control.value !== nextValue) {
          control.value = nextValue;
          changed = true;
        }
        dispatchAnswerEvents(control, true);
      });
      return changed || question.writtenControls.some((_, idx) => String(item.values?.[idx] ?? "") !== "");
    }
    if (question.kind === "choice" && question.choiceControls?.length) {
      const selectedSet = new Set(item.selectedIndices || []);
      if (!selectedSet.size) return false;
      if (question.multiple) {
        question.choiceControls.forEach((control, index) => {
          const targetChecked = selectedSet.has(index);
          if (control.checked !== targetChecked) {
            control.checked = targetChecked;
            dispatchAnswerEvents(control, false);
          }
        });
      } else {
        const targetIndex = item.selectedIndices[0];
        const target = question.choiceControls[targetIndex];
        if (!target) return false;
        if (!target.checked) {
          target.checked = true;
          dispatchAnswerEvents(target, false);
        }
      }
      return true;
    }
    if (question.kind === "select" && question.selectControls?.length) {
      question.selectControls.forEach((select, index) => {
        const targetValue = item.values?.[index];
        if (targetValue === undefined || targetValue === "") return;
        if (select.value !== targetValue) {
          select.value = targetValue;
          dispatchAnswerEvents(select, false);
        }
      });
      return true;
    }
    return false;
  }

  function applyItemsToForm(form, page, items) {
    const questions = readEditableQuestions(form, page);
    let applied = 0;
    for (const item of items || []) {
      const target = questions.find((q) => q.key === item.key)
        || (item.controlNames?.[0] ? questions.find((q) => q.controlNames?.[0] === item.controlNames[0]) : null);
      if (target && applyItemToQuestion(target, item)) applied++;
    }
    return applied;
  }

  function readJob() {
    try {
      const raw = sessionStorage.getItem(JOB_STORAGE_KEY);
      if (!raw) return null;
      const job = JSON.parse(raw);
      if (!job || !job.pages || Date.now() - Number(job.createdAt || 0) > JOB_MAX_AGE_MS) {
        sessionStorage.removeItem(JOB_STORAGE_KEY);
        return null;
      }
      return job;
    } catch {
      return null;
    }
  }

  function saveJob(job) {
    try {
      sessionStorage.setItem(JOB_STORAGE_KEY, JSON.stringify(job));
    } catch {
      // sessionStorage が使えない環境では保存しない。
    }
  }

  function clearJob() {
    window.clearTimeout(waitingTransitionTimer);
    waitingTransitionTimer = 0;
    autoStepRunning = false;
    try {
      sessionStorage.removeItem(JOB_STORAGE_KEY);
    } catch {
      // ignore
    }
  }

  function ensureBanner(anchor) {
    if (banner?.isConnected) return banner;
    banner = document.createElement("div");
    banner.id = "studylog-quiz-import-banner";
    banner.setAttribute("role", "status");
    banner.hidden = true;
    const textNode = document.createElement("span");
    textNode.className = "studylog-quiz-import-banner-text";
    const actions = document.createElement("div");
    actions.className = "studylog-quiz-import-banner-actions";
    banner.append(textNode, actions);
    if (anchor) anchor.before(banner);
    else document.body.prepend(banner);
    return banner;
  }

  function renderBanner({ text, state = "info", buttons = [] }) {
    const toolbar = active?.toolbar;
    const box = ensureBanner(toolbar || document.querySelector("#form-answers"));
    if (toolbar && box.nextElementSibling !== toolbar) toolbar.before(box);
    box.dataset.state = state;
    box.hidden = false;
    box.querySelector(".studylog-quiz-import-banner-text").textContent = text;
    const actions = box.querySelector(".studylog-quiz-import-banner-actions");
    actions.replaceChildren(...buttons.map((def) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = def.label;
      if (def.primary) btn.dataset.bannerPrimary = "1";
      btn.addEventListener("click", def.onClick);
      return btn;
    }));
  }

  function hideBanner() {
    if (banner) banner.hidden = true;
  }

  const FORBIDDEN_NEXT_LABELS = /提出|完了|終了|中断|戻る|前へ|キャンセル/;

  function findNextPageControl(form, currentPage, targetPage) {
    const scope = form || document;
    const direct = [...document.querySelectorAll(`.a-move-page[page_number="${CSS.escape(String(targetPage))}"]`)]
      .find((el) => !el.closest('.disabled, [aria-disabled="true"]') && !FORBIDDEN_NEXT_LABELS.test(el.textContent || ""));
    if (direct) return direct;

    if (Number(targetPage) === Number(currentPage) + 1) {
      const sendNext = [...document.querySelectorAll("a.a-send-answers, button.a-send-answers")]
        .find((el) => !el.disabled && !el.closest('.disabled, [aria-disabled="true"]') && !FORBIDDEN_NEXT_LABELS.test(el.textContent || ""));
      if (sendNext) return sendNext;
      const candidates = [...scope.querySelectorAll('a, button, input[type="button"], input[type="submit"]'), ...document.querySelectorAll('a, button, input[type="button"], input[type="submit"]')];
      const unique = [...new Set(candidates)];
      return unique.find((el) => {
        if (el.closest("#studylog-quiz-export, #studylog-quiz-import, #studylog-quiz-import-banner, #studylog-quiz-export-toolbar")) return false;
        if (el.disabled || el.getAttribute("aria-disabled") === "true" || el.closest('.disabled, [aria-disabled="true"]')) return false;
        const label = (el.tagName === "INPUT" ? el.value : el.textContent || "").replace(/\s+/g, " ").trim();
        if (!label || FORBIDDEN_NEXT_LABELS.test(label)) return false;
        return /^(?:次のページへ進む|次のページ|次へ)$/.test(label) || label.includes("次のページへ進む");
      }) || null;
    }
    return null;
  }

  function remainingJobPages(job) {
    const done = new Set(job.completedPages || []);
    return Object.keys(job.pages || {}).filter((page) => !done.has(page)).sort((a, b) => Number(a) - Number(b));
  }

  async function saveCurrentPageIfNeeded() {
    if (!globalThis.StudylogQuizAutoSave?.saveNow) return { ok: true, skipped: true };
    return await globalThis.StudylogQuizAutoSave.saveNow();
  }

  async function runAutoStep(form) {
    if (autoStepRunning) return;
    const job = readJob();
    if (!job || job.mode !== "auto") return;
    if (job.quizKey !== currentQuizKey(form)) {
      clearJob();
      return;
    }
    const currentPage = String(currentQuestionPage(form) || "");
    if (!currentPage) return;

    autoStepRunning = true;
    window.clearTimeout(waitingTransitionTimer);
    waitingTransitionTimer = 0;

    try {
      const remainingBefore = remainingJobPages(job);
      const totalPages = Object.keys(job.pages).length;
      const doneCount = (job.completedPages || []).length;

      let skippedByDisabled = false;
      if (!(job.completedPages || []).includes(currentPage) && job.pages[currentPage]) {
        renderBanner({
          text: `自動入力中… ページ ${currentPage}（${Math.min(doneCount + 1, totalPages)} / ${totalPages}ページ）に入力・保存しています`,
          buttons: [{ label: "中止", onClick: () => { clearJob(); renderBanner({ text: "自動入力を中止しました（入力済みのページは保存されています）。", buttons: [{ label: "閉じる", onClick: hideBanner }] }); } }]
        });
        const count = applyItemsToForm(form, currentPage, job.pages[currentPage]);
        job.appliedCount = Number(job.appliedCount || 0) + count;
        const saveResult = await saveCurrentPageIfNeeded();
        if (!readJob()) return; // 待機中に中止された
        if (saveResult.skippedByDisabled) skippedByDisabled = true;
        if (!saveResult.ok && !saveResult.skippedByFile && !saveResult.skippedByNoForm && !saveResult.skipped && !saveResult.skippedByDisabled) {
          job.mode = "manual";
          saveJob(job);
          renderBanner({
            state: "error",
            text: `ページ ${currentPage} の保存に失敗したため停止しました（${saveResult.error || "通信エラー"}）。`,
            buttons: [
              { label: "再試行", primary: true, onClick: () => { const latest = readJob(); if (latest) { latest.mode = "auto"; saveJob(latest); runAutoStep(document.querySelector("#form-answers")); } } },
              { label: "終了", onClick: () => { clearJob(); hideBanner(); } }
            ]
          });
          return;
        }
        job.completedPages = [...new Set([...(job.completedPages || []), currentPage])];
        saveJob(job);
      }

      const remaining = remainingJobPages(job);
      if (!remaining.length) {
        const appliedTotal = Number(job.appliedCount || 0);
        clearJob();
        renderBanner({
          text: skippedByDisabled
            ? `全 ${totalPages}ページ（${appliedTotal}問）の入力が完了しました。自動保存がオフのため、内容を確認して「中断」や画面操作で保存・提出してください。`
            : `全 ${totalPages}ページ（${appliedTotal}問）の入力・保存が完了しました。内容を確認してから提出してください。`,
          buttons: [{ label: "閉じる", onClick: hideBanner }]
        });
        return;
      }

      const nextPage = remaining.find((p) => Number(p) > Number(currentPage)) || remaining[0];
      const nextControl = findNextPageControl(form, currentPage, nextPage);
      if (!nextControl) {
        job.mode = "manual";
        saveJob(job);
        renderBanner({
          state: "error",
          text: `ページ ${nextPage} へ移動するボタンが見つからないため停止しました。手動で移動すると続きを自動入力します。`,
          buttons: [{ label: "終了", onClick: () => { clearJob(); hideBanner(); } }]
        });
        return;
      }

      renderBanner({
        text: `自動入力中… ページ ${nextPage} へ移動しています（残り ${remaining.length}ページ）`,
        buttons: [{ label: "中止", onClick: () => { clearJob(); renderBanner({ text: "自動入力を中止しました（入力済みのページは保存されています）。", buttons: [{ label: "閉じる", onClick: hideBanner }] }); } }]
      });

      job.waitingFromPage = currentPage;
      saveJob(job);
      await new Promise((resolve) => window.setTimeout(resolve, 60));
      if (!readJob()) return;
      nextControl.click();

      // ページ移動せず Ajax で差し替わる場合に備え、10秒以内に変化しなければ手動待機へ切り替える。
      waitingTransitionTimer = window.setTimeout(() => {
        const currentJob = readJob();
        const latestForm = document.querySelector("#form-answers");
        if (!currentJob || currentJob.mode !== "auto") return;
        if (latestForm && currentQuestionPage(latestForm) === currentPage) {
          currentJob.mode = "manual";
          saveJob(currentJob);
          renderBanner({
            state: "error",
            text: `ページ ${nextPage} へ切り替わらなかったため停止しました。手動で移動すると続きを自動入力します。`,
            buttons: [{ label: "終了", onClick: () => { clearJob(); hideBanner(); } }]
          });
        }
      }, 10000);
    } finally {
      autoStepRunning = false;
    }
  }

  function handleJobOnCurrentPage(form) {
    const job = readJob();
    if (!job) return;
    if (job.quizKey !== currentQuizKey(form)) {
      clearJob();
      hideBanner();
      return;
    }
    const currentPage = String(currentQuestionPage(form) || "");
    if (!currentPage) return;

    if (job.mode === "auto") {
      if (job.waitingFromPage && job.waitingFromPage === currentPage) return;
      if (job.waitingFromPage && job.waitingFromPage !== currentPage) {
        delete job.waitingFromPage;
        saveJob(job);
      }
      runAutoStep(form);
      return;
    }

    if (job.mode === "manual") {
      const done = new Set(job.completedPages || []);
      if (!done.has(currentPage) && job.pages[currentPage]) {
        const count = applyItemsToForm(form, currentPage, job.pages[currentPage]);
        job.appliedCount = Number(job.appliedCount || 0) + count;
        job.completedPages = [...done, currentPage];
        saveJob(job);
      }
      const remaining = remainingJobPages(job);
      if (!remaining.length) {
        const appliedTotal = Number(job.appliedCount || 0);
        clearJob();
        renderBanner({
          text: `予定していた全ページの入力が完了しました（${appliedTotal}問）。`,
          buttons: [{ label: "閉じる", onClick: hideBanner }]
        });
        return;
      }
      renderBanner({
        text: `別のページの入力を待機中（残り: ページ ${remaining.join(", ")}）。ページを移動すると自動で入力します。`,
        buttons: [
          ...(job.pages[currentPage] ? [{
            label: "このページに再入力",
            onClick: () => { applyItemsToForm(document.querySelector("#form-answers"), currentPage, job.pages[currentPage]); }
          }] : []),
          { label: "終了", onClick: () => { clearJob(); hideBanner(); } }
        ]
      });
    }
  }

  async function collectAllPageQuestions(currentForm) {
    const currentPage = String(currentQuestionPage(currentForm) || "");
    const context = Export?.questionPages ? Export.questionPages(currentForm, currentPage) : { pages: [currentPage], params: null };
    const pages = context.pages.length ? context.pages : [currentPage];
    const all = [];
    const failedPages = [];
    for (const page of pages) {
      if (page === currentPage) {
        all.push(...readEditableQuestions(currentForm, page));
      } else if (context.params && Export?.fetchQuestionDocument) {
        try {
          const remoteForm = await Export.fetchQuestionDocument(context.params, page);
          all.push(...readEditableQuestions(remoteForm, page));
        } catch {
          failedPages.push(page);
        }
      }
    }
    return { pages, currentPage, questions: all, failedPages };
  }

  function createEditableAnswerNode(question, assignment, onUpdate) {
    const box = document.createElement("div");
    const res = assignment.resolution;

    if (question.hasFile || question.kind === "unsupported") {
      const span = document.createElement("span");
      span.className = "studylog-quiz-import-state-detail";
      span.textContent = question.hasFile ? "ファイル添付欄のため対象外" : "対応していない形式";
      box.append(span);
      return box;
    }

    if (question.kind === "written") {
      const count = Math.max(1, question.controlTypes?.length || 1);
      for (let i = 0; i < count; i++) {
        const area = document.createElement("textarea");
        area.className = "studylog-quiz-import-edit-area";
        area.value = res.values?.[i] ?? "";
        area.placeholder = count > 1 ? `空欄 ${i + 1} の内容` : "入力する解答";
        area.addEventListener("input", () => {
          const nextValues = [...box.querySelectorAll("textarea")].map((el) => el.value);
          res.values = nextValues;
          const hasAny = nextValues.some((v) => v.trim() !== "");
          res.status = hasAny ? "ready" : "empty";
          res.message = hasAny ? "" : "解答が空欄です";
          assignment.checked = hasAny;
          onUpdate();
        });
        box.append(area);
      }
      return box;
    }

    if (question.kind === "choice" && !question.multiple) {
      const select = document.createElement("select");
      select.className = "studylog-quiz-import-edit-select";
      const emptyOpt = document.createElement("option");
      emptyOpt.value = "";
      emptyOpt.textContent = "（選択しない）";
      select.append(emptyOpt);
      (question.choices || []).forEach((choice) => {
        const opt = document.createElement("option");
        opt.value = String(choice.index);
        opt.textContent = choice.label;
        select.append(opt);
      });
      select.value = res.selectedIndices?.length ? String(res.selectedIndices[0]) : "";
      select.addEventListener("change", () => {
        if (select.value === "") {
          res.selectedIndices = [];
          res.values = [];
          res.labels = [];
          res.status = "empty";
          res.message = "選択されていません";
          assignment.checked = false;
        } else {
          const idx = Number(select.value);
          const choice = question.choices[idx];
          res.selectedIndices = [idx];
          res.values = [choice.value];
          res.labels = [choice.label];
          res.status = "ready";
          res.message = "";
          assignment.checked = true;
        }
        onUpdate();
      });
      box.append(select);
      return box;
    }

    if (question.kind === "choice" && question.multiple) {
      const list = document.createElement("div");
      list.className = "studylog-quiz-import-choice-list";
      const selected = new Set(res.selectedIndices || []);
      (question.choices || []).forEach((choice) => {
        const label = document.createElement("label");
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selected.has(choice.index);
        checkbox.addEventListener("change", () => {
          const indices = [];
          list.querySelectorAll("input").forEach((input, idx) => {
            if (input.checked) indices.push(idx);
          });
          res.selectedIndices = indices;
          res.values = indices.map((i) => question.choices[i].value);
          res.labels = indices.map((i) => question.choices[i].label);
          res.status = indices.length ? "ready" : "empty";
          res.message = indices.length ? "" : "選択されていません";
          assignment.checked = indices.length > 0;
          onUpdate();
        });
        label.append(checkbox, choice.label);
        list.append(label);
      });
      box.append(list);
      return box;
    }

    if (question.kind === "select") {
      const groups = question.selectGroups || [];
      groups.forEach((options, groupIndex) => {
        const select = document.createElement("select");
        select.className = "studylog-quiz-import-edit-select";
        const emptyOpt = document.createElement("option");
        emptyOpt.value = "";
        emptyOpt.textContent = "（選択しない）";
        select.append(emptyOpt);
        options.forEach((choice) => {
          const opt = document.createElement("option");
          opt.value = String(choice.index);
          opt.textContent = choice.label;
          select.append(opt);
        });
        select.value = res.selectedIndices?.[groupIndex] !== undefined ? String(res.selectedIndices[groupIndex]) : "";
        select.addEventListener("change", () => {
          const selects = [...box.querySelectorAll("select")];
          const indices = selects.map((el) => (el.value === "" ? -1 : Number(el.value)));
          const allSelected = indices.every((idx) => idx >= 0);
          res.selectedIndices = indices.filter((idx) => idx >= 0);
          res.values = indices.map((idx, gIdx) => (idx >= 0 ? groups[gIdx][idx].value : ""));
          res.labels = indices.map((idx, gIdx) => (idx >= 0 ? groups[gIdx][idx].label : ""));
          res.status = allSelected ? "ready" : indices.some((idx) => idx >= 0) ? "partial" : "empty";
          res.message = res.status === "ready" ? "" : "プルダウンが未選択です";
          assignment.checked = indices.some((idx) => idx >= 0);
          onUpdate();
        });
        box.append(select);
      });
      return box;
    }

    return box;
  }

  function statusPresentation(question, assignment) {
    const status = assignment.resolution.status;
    if (status === "unsupported-file" || status === "unsupported") return { tone: "muted", label: "対象外", detail: assignment.resolution.message };
    if (status === "kept-existing") return { tone: "muted", label: "既存を保持", detail: assignment.resolution.message };
    if (status === "ready") {
      return question.hasExisting
        ? { tone: "ok", label: "上書き予定", detail: "すでに入力済みの値を置き換えます" }
        : { tone: "ok", label: "一致・準備OK", detail: assignment.sourceRowNumber ? `${assignment.sourceRowNumber}行目と一致` : "" };
    }
    if (status === "partial") return { tone: "warn", label: "一部のみ", detail: assignment.resolution.message };
    if (status === "unmatched-choice") return { tone: "warn", label: "選択肢不一致", detail: `${assignment.resolution.message}${assignment.rawAnswer ? `（元値: ${assignment.rawAnswer.slice(0, 30)}）` : ""}` };
    if (status === "empty") return { tone: "muted", label: "空欄", detail: assignment.resolution.message };
    return { tone: "warn", label: "未一致", detail: assignment.resolution.message };
  }

  function openImportDialog(form, button) {
    if (active?.dialog?.open) return;
    const title = document.querySelector("h1")?.textContent.trim() || "Quiz";
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-quiz-import";
    dialog.dataset.step = "0";
    dialog.setAttribute("aria-labelledby", "studylog-quiz-import-title");
    dialog.innerHTML = `
      <header>
        <div>
          <h2 id="studylog-quiz-import-title">回答を一括入力</h2>
          <p data-title></p>
        </div>
        <button type="button" data-close aria-label="閉じる">×</button>
      </header>
      <nav aria-label="一括入力の手順" class="studylog-quiz-import-steps">
        <button type="button" data-step="0" aria-current="step"><span>1</span>データを読み込む</button>
        <button type="button" data-step="1" disabled><span>2</span>内容を確認して入力</button>
      </nav>
      <div class="studylog-quiz-import-body">
        <section class="studylog-quiz-import-panel" data-step-panel="0">
          <fieldset class="studylog-quiz-import-method">
            <legend>読み込み方法</legend>
            <div class="studylog-quiz-import-modes">
              <label><input type="radio" name="studylog-quiz-import-source" value="file" checked> ファイルを選ぶ（CSV・Excel）</label>
              <label><input type="radio" name="studylog-quiz-import-source" value="paste"> 表を貼り付ける</label>
            </div>
          </fieldset>

          <div class="studylog-quiz-import-source-stage">
            <div class="studylog-quiz-import-drop" data-dropzone data-input-panel="file">
              <label class="studylog-quiz-import-file-btn">ファイルを選ぶ<input type="file" accept=".csv,.tsv,.txt,.xlsx,.xlsm" data-file-input></label>
              <span class="studylog-quiz-import-file-name" data-file-name>CSV・Excel（.xlsx）を選ぶか、ここにドロップしてください</span>
            </div>
            <div class="studylog-quiz-import-paste-box" data-input-panel="paste" hidden>
              <div class="studylog-quiz-import-paste-head">
                <span data-paste-count>Excel・スプレッドシート・AIの表を貼り付け</span>
                <button type="button" data-clear-paste class="studylog-quiz-import-sub-btn">クリア</button>
              </div>
              <textarea id="studylog-quiz-import-paste" data-paste aria-label="表を貼り付け" placeholder="コピーした表をここに貼り付けてください"></textarea>
            </div>
          </div>
        </section>

        <section class="studylog-quiz-import-panel" data-step-panel="1" hidden>
          <div class="studylog-quiz-import-step2-head">
            <p class="studylog-quiz-import-summary" data-summary></p>
            <label class="studylog-quiz-import-sheet-inline" data-sheet-wrap hidden>シート
              <select data-sheet><option value="0">-</option></select>
            </label>
          </div>

          <details class="studylog-quiz-import-advanced" data-advanced>
            <summary>列の選び方・合わせ方を調整（うまく合わないとき）</summary>
            <div class="studylog-quiz-import-options">
              <label class="studylog-quiz-import-field">答えの列
                <select data-answer-col disabled><option value="-1">-</option></select>
              </label>
              <label class="studylog-quiz-import-field">問題の合わせ方
                <select data-match-mode disabled>
                  <option value="auto">自動（問題文を優先）</option>
                  <option value="question">問題文で合わせる</option>
                  <option value="number">ページ・番号で合わせる</option>
                  <option value="order">上から順に合わせる</option>
                </select>
              </label>
              <label class="studylog-quiz-import-field">入力済みの欄
                <select data-overwrite disabled>
                  <option value="overwrite">上書きする</option>
                  <option value="keep">空欄だけ入力する</option>
                </select>
              </label>
              <label class="studylog-quiz-import-field">区切り方（貼付時）
                <select data-delimiter disabled>
                  <option value="auto">自動判別</option>
                  <option value="tsv">タブ区切り</option>
                  <option value="csv">カンマ区切り</option>
                  <option value="markdown">Markdown表</option>
                  <option value="lines">1行ずつ</option>
                </select>
              </label>
              <label class="studylog-quiz-import-check-inline"><input type="checkbox" data-has-header disabled> 1行目は見出し</label>
            </div>
          </details>

          <div class="studylog-quiz-import-preview-wrap">
            <table class="studylog-quiz-import-table">
              <thead>
                <tr>
                  <th class="studylog-quiz-import-col-check"><input type="checkbox" data-check-all aria-label="すべて選択" disabled></th>
                  <th class="studylog-quiz-import-col-pos">位置</th>
                  <th class="studylog-quiz-import-col-question">スタログの問題</th>
                  <th>入力する内容（編集・変更できます）</th>
                  <th class="studylog-quiz-import-col-state">状態</th>
                </tr>
              </thead>
              <tbody data-rows></tbody>
            </table>
          </div>

          <details class="studylog-quiz-import-unmatched" data-unmatched hidden>
            <summary data-unmatched-title></summary>
            <ul data-unmatched-list></ul>
          </details>

          <fieldset class="studylog-quiz-import-exec" data-exec-box>
            <legend>複数ページの入力方法</legend>
            <div class="studylog-quiz-import-modes">
              <label><input type="radio" name="studylog-quiz-import-mode" value="manual" checked> ページを自分で移動したときに自動入力</label>
              <label><input type="radio" name="studylog-quiz-import-mode" value="auto"> 自動でページをめくりながら全ページに入力</label>
            </div>
          </fieldset>
        </section>
      </div>
      <footer>
        <button type="button" class="studylog-quiz-import-back" data-back hidden>戻る</button>
        <p role="status" data-status></p>
        <button type="button" class="studylog-quiz-import-primary" data-next disabled>内容を確認する</button>
        <button type="button" class="studylog-quiz-import-primary" data-apply hidden disabled>入力を実行する</button>
      </footer>`;

    const query = (selector) => dialog.querySelector(selector);
    query("[data-title]").textContent = title;

    const state = {
      step: 0,
      sourceTab: "file", // "file" | "paste"
      sourceKind: "none", // "file" | "paste"
      sheets: [],
      sheetIndex: 0,
      rawRows: null,
      table: null,
      quizContext: null,
      matchResult: null,
      manualHasHeader: null,
      manualAnswerCol: null,
      busy: false
    };

    const pageInfo = Export?.questionPages
      ? Export.questionPages(form, currentQuestionPage(form))
      : { pages: [String(currentQuestionPage(form) || "1")], params: null };
    const isMultiPage = pageInfo.pages.length > 1;
    query("[data-exec-box]").hidden = !isMultiPage;

    function syncStepUi() {
      const hasData = state.sourceTab === "file"
        ? (state.sourceKind === "file" && Boolean(state.rawRows?.length))
        : (state.sourceKind === "paste" && Boolean(state.rawRows?.length));
      dialog.dataset.step = String(state.step);
      dialog.querySelectorAll("[data-step-panel]").forEach((panel) => {
        panel.hidden = Number(panel.dataset.stepPanel) !== state.step;
      });
      dialog.querySelectorAll("[data-step]").forEach((stepBtn) => {
        const idx = Number(stepBtn.dataset.step);
        if (idx === state.step) stepBtn.setAttribute("aria-current", "step");
        else stepBtn.removeAttribute("aria-current");
        stepBtn.disabled = state.busy || (idx === 1 && !hasData);
      });
      dialog.querySelectorAll("[data-input-panel]").forEach((panel) => {
        panel.hidden = panel.dataset.inputPanel !== state.sourceTab;
      });
      query("[data-back]").hidden = state.step === 0;
      query("[data-next]").hidden = state.step !== 0;
      query("[data-next]").disabled = state.busy || !hasData;
      query("[data-apply]").hidden = state.step !== 1;
    }

    async function goToStep(nextStep) {
      if (nextStep === 1 && !state.rawRows?.length) return;
      state.step = nextStep;
      syncStepUi();
      if (state.step === 1 && !state.matchResult) {
        await recomputeMatching();
      }
    }

    async function ensureQuizQuestions() {
      if (state.quizContext) return state.quizContext;
      query("[data-status]").textContent = isMultiPage ? "全ページの問題を読み込んでいます…" : "問題を読み込んでいます…";
      state.quizContext = await collectAllPageQuestions(form);
      query("[data-status]").textContent = state.quizContext.failedPages?.length
        ? `ページ ${state.quizContext.failedPages.join(", ")} を取得できなかったため、読み取れたページのみ表示しています。`
        : "";
      return state.quizContext;
    }

    function updateCheckAllState() {
      const assignments = state.matchResult?.assignments || [];
      const editable = assignments.filter((_, idx) => {
        const q = state.quizContext?.questions[idx];
        return q && !q.hasFile && q.kind !== "unsupported";
      });
      const checkedCount = editable.filter((a) => a.checked).length;
      const checkAll = query("[data-check-all]");
      checkAll.disabled = !editable.length;
      checkAll.checked = editable.length > 0 && checkedCount === editable.length;
      checkAll.indeterminate = checkedCount > 0 && checkedCount < editable.length;

      const selectedAssignments = assignments.filter((a) => a.checked);
      const writtenCount = selectedAssignments.filter((_, i) => {
        const idx = assignments.indexOf(selectedAssignments[i]);
        return state.quizContext?.questions[idx]?.kind === "written";
      }).length;
      const choiceCount = selectedAssignments.length - writtenCount;
      const warnCount = assignments.filter((a) => ["unmatched-choice", "unmatched-row", "partial"].includes(a.resolution.status)).length;
      if (state.matchResult) {
        query("[data-summary]").textContent =
          `対象 ${selectedAssignments.length} / ${assignments.length}問（記述 ${writtenCount}問・選択 ${choiceCount}問）`
          + (warnCount ? ` ・ 要確認 ${warnCount}問` : "");
      }
      query("[data-apply]").disabled = state.busy || !selectedAssignments.length;
      syncStepUi();
    }

    function refreshRowStateCells() {
      const rows = query("[data-rows]").querySelectorAll("tr[data-index]");
      const assignments = state.matchResult?.assignments || [];
      rows.forEach((tr) => {
        const idx = Number(tr.dataset.index);
        const question = state.quizContext.questions[idx];
        const assignment = assignments[idx];
        tr.dataset.checked = String(assignment.checked);
        const checkbox = tr.querySelector("input[data-row-check]");
        if (checkbox) checkbox.checked = assignment.checked;
        const pres = statusPresentation(question, assignment);
        const badge = tr.querySelector(".studylog-quiz-import-badge");
        const detail = tr.querySelector(".studylog-quiz-import-state-detail");
        if (badge) {
          badge.dataset.tone = pres.tone;
          badge.textContent = pres.label;
        }
        if (detail) detail.textContent = pres.detail;
      });
      updateCheckAllState();
    }

    function renderPreviewTable() {
      const tbody = query("[data-rows]");
      const questions = state.quizContext?.questions || [];
      const assignments = state.matchResult?.assignments || [];
      if (!assignments.length) {
        tbody.replaceChildren();
        query("[data-unmatched]").hidden = true;
        updateCheckAllState();
        return;
      }

      const kindLabel = { written: "記述式", choice: "選択式", select: "プルダウン", file: "添付ファイル", unsupported: "その他" };
      const frag = document.createDocumentFragment();
      questions.forEach((question, index) => {
        const assignment = assignments[index];
        const tr = document.createElement("tr");
        tr.dataset.index = String(index);
        tr.dataset.checked = String(assignment.checked);

        const tdCheck = document.createElement("td");
        tdCheck.className = "studylog-quiz-import-col-check";
        const check = document.createElement("input");
        check.type = "checkbox";
        check.dataset.rowCheck = "1";
        check.checked = assignment.checked;
        check.disabled = question.hasFile || question.kind === "unsupported";
        check.setAttribute("aria-label", `ページ${question.page} 番号${question.number}を入力対象にする`);
        check.addEventListener("change", () => {
          assignment.checked = check.checked;
          tr.dataset.checked = String(assignment.checked);
          updateCheckAllState();
        });
        tdCheck.append(check);

        const tdPos = document.createElement("td");
        tdPos.className = "studylog-quiz-import-col-pos";
        tdPos.textContent = `P${question.page} #${question.number}`;

        const tdQ = document.createElement("td");
        tdQ.className = "studylog-quiz-import-col-question";
        const qText = document.createElement("div");
        qText.className = "studylog-quiz-import-qtext";
        qText.textContent = question.instruction;
        const qMeta = document.createElement("div");
        qMeta.className = "studylog-quiz-import-qmeta";
        const kindBadge = document.createElement("span");
        kindBadge.className = "studylog-quiz-import-kind";
        kindBadge.textContent = kindLabel[question.kind] || "その他";
        qMeta.append(kindBadge);
        if (question.hasExisting) {
          const cur = document.createElement("span");
          cur.textContent = `現在: ${question.currentPreview.replace(/\n/g, " / ").slice(0, 32)}`;
          qMeta.append(cur);
        }
        tdQ.append(qText, qMeta);

        const tdAns = document.createElement("td");
        tdAns.append(createEditableAnswerNode(question, assignment, refreshRowStateCells));

        const tdState = document.createElement("td");
        tdState.className = "studylog-quiz-import-col-state";
        const pres = statusPresentation(question, assignment);
        const badge = document.createElement("span");
        badge.className = "studylog-quiz-import-badge";
        badge.dataset.tone = pres.tone;
        badge.textContent = pres.label;
        const detail = document.createElement("p");
        detail.className = "studylog-quiz-import-state-detail";
        detail.textContent = pres.detail;
        tdState.append(badge, detail);

        tr.append(tdCheck, tdPos, tdQ, tdAns, tdState);
        frag.append(tr);
      });
      tbody.replaceChildren(frag);

      const unmatched = state.matchResult?.unmatchedRows || [];
      const unmatchedBox = query("[data-unmatched]");
      if (unmatched.length) {
        unmatchedBox.hidden = false;
        query("[data-unmatched-title]").textContent = `スタログの問題と結びつかなかった行が ${unmatched.length}件あります`;
        const items = unmatched.slice(0, 20).map((row) => {
          const li = document.createElement("li");
          const parts = [`${row.sourceRowNumber}行目`];
          if (row.questionPreview) parts.push(`問題: ${row.questionPreview.replace(/\s+/g, " ").slice(0, 40)}`);
          parts.push(`内容: ${row.answerPreview.replace(/\s+/g, " ").slice(0, 60)}`);
          li.textContent = parts.join(" ／ ");
          return li;
        });
        query("[data-unmatched-list]").replaceChildren(...items);
      } else {
        unmatchedBox.hidden = true;
      }

      updateCheckAllState();
    }

    async function recomputeMatching() {
      if (!state.rawRows) return;
      const context = await ensureQuizQuestions();
      const analyzeOpts = typeof state.manualHasHeader === "boolean" ? { hasHeader: state.manualHasHeader } : {};
      state.table = Rules.analyzeTable(state.rawRows, analyzeOpts);

      const answerSelect = query("[data-answer-col]");
      answerSelect.replaceChildren(...state.table.columns.map((col) => {
        const opt = document.createElement("option");
        opt.value = String(col.index);
        opt.textContent = col.label;
        return opt;
      }));
      const selectedCol = state.manualAnswerCol !== null && state.manualAnswerCol < state.table.columns.length
        ? state.manualAnswerCol
        : state.table.answerCol;
      answerSelect.value = String(selectedCol);
      answerSelect.disabled = !state.table.columns.length;

      const hasHeaderCheckbox = query("[data-has-header]");
      hasHeaderCheckbox.disabled = state.rawRows.length < 2;
      hasHeaderCheckbox.checked = state.table.hasHeader;

      query("[data-match-mode]").disabled = !state.table.rows.length;
      query("[data-overwrite]").disabled = !state.table.rows.length;

      state.matchResult = Rules.matchQuestions(context.questions, state.table, {
        answerCol: selectedCol,
        matchMode: query("[data-match-mode]").value,
        overwriteExisting: query("[data-overwrite]").value === "overwrite"
      });
      // 1件も一致しなかったときだけ詳細設定を自動で開いて調整しやすくする。
      if (!state.matchResult.assignments.some((a) => a.checked)) {
        query("[data-advanced]").open = true;
      }
      renderPreviewTable();
    }

    async function loadFile(file) {
      if (!file || state.busy) return;
      state.busy = true;
      syncStepUi();
      query("[data-status]").textContent = "ファイルを読み込んでいます…";
      try {
        const ext = (file.name.match(/\.([^.]+)$/)?.[1] || "").toLowerCase();
        if (ext === "xls") {
          throw new Error("古い Excel 形式（.xls）は読み込めません。.xlsx または .csv に保存し直してください。");
        }
        let sheets;
        if (ext === "xlsx" || ext === "xlsm") {
          if (!globalThis.StudylogQuizAssist?.readZip) throw new Error("Excel 読込機能が利用できません。");
          const zip = await globalThis.StudylogQuizAssist.readZip(await file.arrayBuffer());
          sheets = await Rules.readWorkbookSheets(zip);
        } else {
          const text = Rules.decodeText(await file.arrayBuffer());
          const rows = ext === "tsv"
            ? Rules.parseDelimited(text, "\t")
            : ext === "csv"
              ? Rules.parseDelimited(text, ",")
              : Rules.parsePastedText(text).rows;
          sheets = [{ name: "シート1", rows }];
        }
        state.sourceKind = "file";
        state.sheets = sheets;
        state.sheetIndex = 0;
        state.rawRows = sheets[0]?.rows || [];
        state.manualHasHeader = null;
        state.manualAnswerCol = null;
        state.matchResult = null;
        query("[data-file-name]").textContent = file.name;
        query("[data-paste]").value = "";
        query("[data-paste-count]").textContent = "Excel・スプレッドシート・AIの表を貼り付け";
        query("[data-delimiter]").disabled = true;

        const sheetSelect = query("[data-sheet]");
        sheetSelect.replaceChildren(...sheets.map((s, idx) => {
          const opt = document.createElement("option");
          opt.value = String(idx);
          opt.textContent = s.name;
          return opt;
        }));
        sheetSelect.value = "0";
        query("[data-sheet-wrap]").hidden = sheets.length <= 1;
        query("[data-advanced]").open = false;

        await recomputeMatching();
        state.step = 1;
      } catch (error) {
        query("[data-status]").textContent = error?.message || "ファイルを読み込めませんでした。";
      } finally {
        state.busy = false;
        updateCheckAllState();
      }
    }

    function updatePasteDraft(text) {
      if (!text.trim()) {
        state.sourceKind = "none";
        state.rawRows = null;
        state.table = null;
        state.matchResult = null;
        query("[data-delimiter]").disabled = true;
        query("[data-paste-count]").textContent = "Excel・スプレッドシート・AIの表を貼り付け";
        query("[data-status]").textContent = "";
        syncStepUi();
        return;
      }
      state.sourceKind = "paste";
      state.sheets = [];
      state.manualHasHeader = null;
      state.manualAnswerCol = null;
      state.matchResult = null;
      query("[data-sheet-wrap]").hidden = true;
      query("[data-delimiter]").disabled = false;
      const parsed = Rules.parsePastedText(text, query("[data-delimiter]").value);
      state.rawRows = parsed.rows;
      query("[data-paste-count]").textContent = `${parsed.rows.length}行を読み取りました`;
      query("[data-status]").textContent = "";
      syncStepUi();
    }

    dialog.querySelectorAll('[name="studylog-quiz-import-source"]').forEach((radio) => {
      radio.addEventListener("change", () => {
        state.sourceTab = radio.value;
        if (state.sourceTab === "paste" && pasteArea.value.trim()) updatePasteDraft(pasteArea.value);
        else syncStepUi();
        if (state.sourceTab === "paste") query("[data-paste]").focus();
      });
    });

    dialog.querySelectorAll("[data-step]").forEach((stepBtn) => {
      stepBtn.addEventListener("click", () => {
        const idx = Number(stepBtn.dataset.step);
        if (!stepBtn.disabled) goToStep(idx).catch((e) => { query("[data-status]").textContent = e?.message || "問題を読み込めませんでした。"; });
      });
    });

    query("[data-back]").addEventListener("click", () => { goToStep(0); });
    query("[data-next]").addEventListener("click", async () => {
      if (state.busy || !state.rawRows?.length) return;
      state.busy = true;
      syncStepUi();
      try {
        query("[data-advanced]").open = false;
        await recomputeMatching();
        state.step = 1;
      } catch (error) {
        query("[data-status]").textContent = error?.message || "問題を読み込めませんでした。";
      } finally {
        state.busy = false;
        updateCheckAllState();
      }
    });

    query("[data-file-input]").addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (file) loadFile(file);
      event.target.value = "";
    });

    const dropzone = query("[data-dropzone]");
    dropzone.addEventListener("dragover", (event) => {
      event.preventDefault();
      dropzone.dataset.drag = "true";
    });
    dropzone.addEventListener("dragleave", () => {
      delete dropzone.dataset.drag;
    });
    dropzone.addEventListener("drop", (event) => {
      event.preventDefault();
      delete dropzone.dataset.drag;
      const file = event.dataTransfer?.files?.[0];
      if (file) loadFile(file);
    });

    const pasteArea = query("[data-paste]");
    pasteArea.addEventListener("input", () => { updatePasteDraft(pasteArea.value); });
    query("[data-clear-paste]").addEventListener("click", () => {
      pasteArea.value = "";
      updatePasteDraft("");
      pasteArea.focus();
    });

    query("[data-sheet]").addEventListener("change", async (event) => {
      state.sheetIndex = Number(event.target.value) || 0;
      state.rawRows = state.sheets[state.sheetIndex]?.rows || [];
      state.manualHasHeader = null;
      state.manualAnswerCol = null;
      await recomputeMatching().catch((e) => { query("[data-status]").textContent = e?.message || "再照合に失敗しました。"; });
    });

    query("[data-delimiter]").addEventListener("change", () => {
      if (state.sourceKind === "paste") {
        state.rawRows = Rules.parsePastedText(pasteArea.value, query("[data-delimiter]").value).rows;
        state.manualHasHeader = null;
        state.manualAnswerCol = null;
        recomputeMatching().catch((e) => { query("[data-status]").textContent = e?.message || "再照合に失敗しました。"; });
      }
    });

    query("[data-answer-col]").addEventListener("change", (event) => {
      state.manualAnswerCol = Number(event.target.value);
      recomputeMatching().catch(() => {});
    });

    query("[data-match-mode]").addEventListener("change", () => {
      recomputeMatching().catch(() => {});
    });

    query("[data-overwrite]").addEventListener("change", () => {
      recomputeMatching().catch(() => {});
    });

    query("[data-has-header]").addEventListener("change", (event) => {
      state.manualHasHeader = event.target.checked;
      state.manualAnswerCol = null;
      recomputeMatching().catch(() => {});
    });

    query("[data-check-all]").addEventListener("change", (event) => {
      const checked = event.target.checked;
      const assignments = state.matchResult?.assignments || [];
      assignments.forEach((a, idx) => {
        const q = state.quizContext?.questions[idx];
        if (!q || q.hasFile || q.kind === "unsupported") return;
        if (checked && !a.resolution.values?.length && !a.resolution.selectedIndices?.length) return;
        a.checked = checked;
      });
      refreshRowStateCells();
    });

    query("[data-apply]").addEventListener("click", async () => {
      if (state.busy || !state.matchResult || !state.quizContext) return;
      const mode = query('[name="studylog-quiz-import-mode"]:checked').value;
      const pagesMap = {};
      let selectedCount = 0;

      state.matchResult.assignments.forEach((assignment, index) => {
        if (!assignment.checked) return;
        const question = state.quizContext.questions[index];
        if (!question || question.hasFile || question.kind === "unsupported") return;
        if (!pagesMap[question.page]) pagesMap[question.page] = [];
        pagesMap[question.page].push({
          key: question.key,
          page: question.page,
          kind: question.kind,
          controlNames: question.controlNames,
          values: assignment.resolution.values,
          selectedIndices: assignment.resolution.selectedIndices
        });
        selectedCount++;
      });

      if (!selectedCount) return;

      const currentPage = String(currentQuestionPage(form) || "");
      const job = {
        quizKey: currentQuizKey(form),
        mode: isMultiPage && mode === "auto" ? "auto" : "manual",
        pages: pagesMap,
        completedPages: [],
        appliedCount: 0,
        createdAt: Date.now()
      };

      dialog.close();
      if (job.mode === "auto") {
        saveJob(job);
        runAutoStep(form);
        return;
      }

      if (pagesMap[currentPage]) {
        const applied = applyItemsToForm(form, currentPage, pagesMap[currentPage]);
        job.appliedCount = applied;
        job.completedPages = [currentPage];
      }
      const remaining = remainingJobPages(job);
      if (remaining.length) {
        saveJob(job);
        handleJobOnCurrentPage(form);
      } else {
        clearJob();
        renderBanner({
          text: `${job.appliedCount}問を入力しました。`,
          buttons: [{ label: "閉じる", onClick: hideBanner }]
        });
      }
    });

    query("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      dialog.remove();
      if (active?.dialog === dialog) active.dialog = null;
      if (button.isConnected) button.focus();
    });

    document.body.append(dialog);
    active.dialog = dialog;
    syncStepUi();
    dialog.showModal();
  }

  function clear({ keepJob = false } = {}) {
    if (!keepJob) clearJob();
    if (banner) {
      banner.remove();
      banner = null;
    }
    if (!active) return;
    active.dialog?.remove();
    active.button?.remove();
    Export?.pruneToolbar?.(active.toolbar);
    active = null;
  }

  function install() {
    const form = document.querySelector("#form-answers");
    const hasQuestions = Boolean(form && readEditableQuestions(form).length);

    if (!hasQuestions) {
      // クイズの結果画面や回答欄が無い画面に移ったら進行中のジョブは安全に閉じる。
      const job = readJob();
      if (job && /\/quiz\/result\//.test(location.pathname)) clearJob();
      if (active) clear({ keepJob: Boolean(job && !/\/quiz\/result\//.test(location.pathname)) });
      return;
    }

    const toolbar = Export?.ensureToolbar ? Export.ensureToolbar(form) : document.getElementById("studylog-quiz-export-toolbar");
    if (!toolbar) return;

    if (active?.form === form && active.button.isConnected && active.toolbar === toolbar) {
      handleJobOnCurrentPage(form);
      return;
    }

    if (active) {
      active.dialog?.remove();
      active.button?.remove();
      Export?.pruneToolbar?.(active.toolbar);
      active = null;
    }

    const button = document.createElement("button");
    button.id = "studylog-quiz-import-button";
    button.type = "button";
    button.textContent = "CSV・Excel読込";
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => openImportDialog(form, button));
    const exportButton = toolbar.querySelector("#studylog-quiz-export-button");
    if (exportButton) exportButton.before(button);
    else toolbar.append(button);
    active = { form, toolbar, button, dialog: null };

    handleJobOnCurrentPage(form);
  }

  globalThis.StudylogQuizImport = { install, clear, readEditableQuestions, applyItemsToForm };
})();
