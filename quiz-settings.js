(() => {
  "use strict";

  const Rules = globalThis.StudylogQuizSettingsRules;
  let features = { ...Rules.DEFAULT_QUIZ_FEATURES };
  let loaded = false;
  let loadPromise = null;
  let lastIsQuiz = false;
  let active = null; // { button, toolbar, target, dialog }

  async function load() {
    if (loaded) return features;
    if (!loadPromise) {
      loadPromise = (async () => {
        if (globalThis.chrome?.storage?.local) {
          try {
            const stored = await chrome.storage.local.get(Rules.PREFS_KEY);
            features = Rules.readQuizFeaturesFromPrefs(stored?.[Rules.PREFS_KEY]);
          } catch {
            features = { ...Rules.DEFAULT_QUIZ_FEATURES };
          }
        }
        loaded = true;
        return features;
      })();
    }
    return loadPromise;
  }

  async function save(nextFeatures) {
    features = Rules.normalizeQuizFeatures(nextFeatures);
    loaded = true;
    if (globalThis.chrome?.storage?.local) {
      try {
        const stored = await chrome.storage.local.get(Rules.PREFS_KEY);
        const currentPrefs = stored?.[Rules.PREFS_KEY] && typeof stored[Rules.PREFS_KEY] === "object"
          ? stored[Rules.PREFS_KEY]
          : {};
        await chrome.storage.local.set({
          [Rules.PREFS_KEY]: { ...currentPrefs, quizFeatures: features }
        });
      } catch {
        // storage 書き込み失敗時も現在画面の状態だけは反映する。
      }
    }
    sync(lastIsQuiz);
  }

  function clearButtonOnly() {
    if (!active) return;
    active.button?.remove();
    globalThis.StudylogQuizExport?.pruneToolbar?.(active.toolbar);
    active.button = null;
    active.toolbar = null;
    active.target = null;
  }

  function clear() {
    if (active?.dialog?.open) active.dialog.close();
    active?.dialog?.remove();
    clearButtonOnly();
    active = null;
  }

  function openDialog(triggerButton) {
    if (active?.dialog?.open) return;
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-quiz-settings-dialog";
    dialog.setAttribute("aria-labelledby", "studylog-quiz-settings-title");
    dialog.innerHTML = `
      <header>
        <h2 id="studylog-quiz-settings-title">クイズ画面の機能</h2>
        <button type="button" data-close aria-label="閉じる">×</button>
      </header>
      <label class="studylog-quiz-settings-all">
        <input type="checkbox" data-all>
        <span>すべて選択</span>
      </label>
      <div class="studylog-quiz-settings-list" data-items></div>
      <hr class="studylog-quiz-settings-divider">
      <label class="studylog-quiz-settings-item">
        <input type="checkbox" data-hide-controls>
        <span>
          <strong>クイズ画面上の「表示設定」ボタンも隠す（試験用）</strong>
          <small>隠したあとは、ダッシュボードの「設定」→「表示設定」から元に戻せます。</small>
        </span>
      </label>
      <footer>
        <button type="button" class="studylog-quiz-settings-exam" data-exam-off>すべて無効にして隠す</button>
        <button type="button" class="studylog-quiz-settings-done" data-close>閉じる</button>
      </footer>`;

    const list = dialog.querySelector("[data-items]");
    for (const item of Rules.QUIZ_FEATURE_ITEMS) {
      const label = document.createElement("label");
      label.className = "studylog-quiz-settings-item";
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.dataset.featureId = item.id;
      const textWrap = document.createElement("span");
      const strong = document.createElement("strong");
      strong.textContent = item.label;
      const small = document.createElement("small");
      small.textContent = item.description;
      textWrap.append(strong, small);
      label.append(checkbox, textWrap);
      list.append(label);
    }

    const syncChecks = () => {
      const allBox = dialog.querySelector("[data-all]");
      const count = Rules.enabledCount(features);
      allBox.checked = count === Rules.QUIZ_FEATURE_IDS.length;
      allBox.indeterminate = count > 0 && count < Rules.QUIZ_FEATURE_IDS.length;
      dialog.querySelectorAll("[data-feature-id]").forEach((input) => {
        input.checked = Boolean(features[input.dataset.featureId]);
      });
      dialog.querySelector("[data-hide-controls]").checked = Boolean(features.hideControls);
    };

    dialog.addEventListener("change", (event) => {
      const target = event.target;
      if (target.matches("[data-all]")) {
        save(Rules.setAllFeatures(features, target.checked)).then(syncChecks);
      } else if (target.matches("[data-feature-id]")) {
        save({ ...features, [target.dataset.featureId]: target.checked }).then(syncChecks);
      } else if (target.matches("[data-hide-controls]")) {
        save({ ...features, hideControls: target.checked }).then(syncChecks);
      }
    });

    dialog.querySelector("[data-exam-off]").addEventListener("click", () => {
      dialog.close();
      save(Rules.examDisableAll());
    });

    dialog.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => dialog.close());
    });

    dialog.addEventListener("close", () => {
      dialog.remove();
      if (active) active.dialog = null;
      sync(lastIsQuiz);
      if (triggerButton?.isConnected) triggerButton.focus();
    });

    document.body.append(dialog);
    if (!active) active = { button: triggerButton || null, toolbar: null, target: null, dialog: null };
    active.dialog = dialog;
    syncChecks();
    dialog.showModal();
  }

  function sync(isQuiz) {
    lastIsQuiz = Boolean(isQuiz);
    if (!loaded) return;

    if (!lastIsQuiz) {
      globalThis.StudylogQuizExport?.clear?.();
      globalThis.StudylogQuizImport?.clear?.();
      globalThis.StudylogQuizReview?.clear?.({ keepCache: false });
      clear();
      return;
    }

    globalThis.StudylogQuizAssist?.setEnabled?.(features.assist);
    globalThis.StudylogQuizAutoSave?.setEnabled?.(features.autosave);
    globalThis.StudylogQuizReview?.setEnabled?.(features.review);

    if (features.export) globalThis.StudylogQuizExport?.install?.();
    else globalThis.StudylogQuizExport?.clear?.();

    if (features.import) globalThis.StudylogQuizImport?.install?.();
    else globalThis.StudylogQuizImport?.clear?.();

    if (features.review) globalThis.StudylogQuizReview?.sync?.();
    else globalThis.StudylogQuizReview?.clear?.({ keepCache: false });

    const Export = globalThis.StudylogQuizExport;
    const Review = globalThis.StudylogQuizReview;
    const target = Export?.findQuizTarget?.() || null;
    const submitTarget = !target ? Review?.findSubmitTarget?.() || null : null;
    const toolbarAnchor = target?.table
      || (submitTarget ? (submitTarget.container.querySelector("#studylog-quiz-review") || submitTarget.formQuiz) : null);

    if (!toolbarAnchor || features.hideControls) {
      if (active?.dialog?.open) return;
      clearButtonOnly();
      return;
    }

    const toolbar = Export.ensureToolbar(toolbarAnchor);
    if (active?.button?.isConnected && active.toolbar === toolbar && active.target === toolbarAnchor) {
      if (toolbar.firstElementChild !== active.button) toolbar.prepend(active.button);
      return;
    }

    clearButtonOnly();
    const button = document.createElement("button");
    button.id = "studylog-quiz-settings-button";
    button.type = "button";
    button.textContent = "表示設定";
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => openDialog(button));
    toolbar.prepend(button);
    active = {
      button,
      toolbar,
      target: toolbarAnchor,
      dialog: active?.dialog || null
    };
  }

  globalThis.chrome?.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !changes[Rules.PREFS_KEY]) return;
    features = Rules.readQuizFeaturesFromPrefs(changes[Rules.PREFS_KEY].newValue);
    loaded = true;
    sync(lastIsQuiz);
  });

  globalThis.StudylogQuizSettings = {
    load,
    sync,
    clear,
    openDialog,
    getFeatures: () => ({ ...features })
  };
})();
