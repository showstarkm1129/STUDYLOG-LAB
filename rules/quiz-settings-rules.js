(() => {
  "use strict";

  const PREFS_KEY = "studylogDashboardPreferencesV1";

  const QUIZ_FEATURE_ITEMS = Object.freeze([
    Object.freeze({
      id: "assist",
      label: "記述欄の入力補助・添付プレビュー",
      description: "記述欄を問題の幅に広げて文字数を表示し、添付ファイルをプレビューします。"
    }),
    Object.freeze({
      id: "autosave",
      label: "クイズの自動保存",
      description: "選択や入力を変えるたびに、ページを移動せず自動で保存します。"
    }),
    Object.freeze({
      id: "export",
      label: "CSV・Excel保存",
      description: "問題や解答を保存する「CSV・Excel保存」ボタンを表示します。"
    }),
    Object.freeze({
      id: "import",
      label: "CSV・Excel読込",
      description: "CSV・Excel・表の貼り付けから一括入力する「CSV・Excel読込」ボタンを表示します。"
    }),
    Object.freeze({
      id: "review",
      label: "提出ページの回答振り返り表",
      description: "提出確認画面で、これまでの回答内容を表形式で一覧表示します。"
    })
  ]);

  const QUIZ_FEATURE_IDS = Object.freeze(QUIZ_FEATURE_ITEMS.map((item) => item.id));

  const DEFAULT_QUIZ_FEATURES = Object.freeze({
    assist: true,
    autosave: true,
    export: true,
    import: true,
    review: true,
    hideControls: false
  });

  function normalizeQuizFeatures(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    return {
      assist: source.assist !== false,
      autosave: source.autosave !== false,
      export: source.export !== false,
      import: source.import !== false,
      review: source.review !== false,
      hideControls: source.hideControls === true
    };
  }

  function readQuizFeaturesFromPrefs(prefs) {
    return normalizeQuizFeatures(prefs?.quizFeatures);
  }

  function enabledCount(features) {
    const normalized = normalizeQuizFeatures(features);
    return QUIZ_FEATURE_IDS.filter((id) => normalized[id]).length;
  }

  function allFeaturesEnabled(features) {
    return enabledCount(features) === QUIZ_FEATURE_IDS.length;
  }

  function anyFeatureEnabled(features) {
    return enabledCount(features) > 0;
  }

  function setAllFeatures(features, enabled) {
    const normalized = normalizeQuizFeatures(features);
    const next = { ...normalized };
    for (const id of QUIZ_FEATURE_IDS) next[id] = Boolean(enabled);
    return next;
  }

  function examDisableAll() {
    return {
      assist: false,
      autosave: false,
      export: false,
      import: false,
      review: false,
      hideControls: true
    };
  }

  globalThis.StudylogQuizSettingsRules = Object.freeze({
    PREFS_KEY,
    QUIZ_FEATURE_ITEMS,
    QUIZ_FEATURE_IDS,
    DEFAULT_QUIZ_FEATURES,
    normalizeQuizFeatures,
    readQuizFeaturesFromPrefs,
    enabledCount,
    allFeaturesEnabled,
    anyFeatureEnabled,
    setAllFeatures,
    examDisableAll
  });
})();
