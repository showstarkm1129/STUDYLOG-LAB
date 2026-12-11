(() => {
  "use strict";

  // ブラウザを移るときのための「完全なデータファイル」。
  // chrome.storage.local の中身を分類ごとに書き出し、選んだ分類だけを戻す。
  // 外部送信はしない。Slack・Discord の送り先（秘密の値）は、明示的に選んだときだけファイルに入れる。

  const FORMAT = "studylog-backup";
  const FORMAT_VERSION = 1;
  const KEY_PREFIX = "studylog";

  const SNAPSHOT_KEY = "studylogBridgeSnapshotV1";
  const PREFS_KEY = "studylogDashboardPreferencesV1";
  const AUTO_COLLECT_STATE_KEY = "studylogBridgeAutoCollectV1";
  const QUICK_MEMO_PREFIX = "studylogQuickMemoV1:";

  // 進行中の処理の目印や一時的な状態。別のブラウザへ持っていくと誤動作のもとになるので扱わない。
  const TRANSIENT_KEYS = Object.freeze([
    AUTO_COLLECT_STATE_KEY,
    "studylogBridgeAutoCollectionLeaseV1",
    "studylogAttendanceWatchSessionV1",
    "studylogMsSigninSeenV1",
    "studylogSavePermissionV1",
    "studylogBridgeStatusRefreshV1",
    "studylogQuizTraceV1",
    "studylogBridgeDebug",
    "studylogNoticesCacheV1"
  ]);

  const CATEGORIES = Object.freeze([
    { id: "learning", label: "学習データ", description: "科目・課題・出席・授業回・授業回ページの本文など、スタログから取得したデータ", keys: [SNAPSHOT_KEY, "studylogCourseSectionsV1", "studylogLessonPagesV1"], defaultSelected: true },
    { id: "dashboard", label: "ダッシュボードの設定", description: "手動完了・対応不要、ページとカードの配置、表示設定、見張りの設定", keys: [PREFS_KEY], defaultSelected: true },
    { id: "memos", label: "クイックメモ", description: "時間割・科目に付けたメモ", prefix: QUICK_MEMO_PREFIX, defaultSelected: true },
    { id: "feedback", label: "先生からの返信", description: "取得済みの返信と既読の記録", keys: ["studylogReportFeedbackV1", "studylogReportFeedbackReadV1"], defaultSelected: true },
    { id: "attendance", label: "出席確認の見張りの記録", description: "確認の履歴と、受付状態の基準", keys: ["studylogAttendanceWatchStateV1"], defaultSelected: true },
    { id: "tools", label: "その他の機能の設定", description: "一括ダウンロードの保存先、Microsoft サインインの自動スキップ", keys: ["studylogDownloadSettingsV1", "studylogMsSigninV1"], defaultSelected: true },
    { id: "other", label: "分類外のデータ", description: "上のどれにも当てはまらない STUDYLOG-LAB のデータ", defaultSelected: true },
    { id: "connections", label: "Slack・Discord の連携情報", description: "通知の送り先（Webhook URL）と Slack のアクセストークン", sensitive: true, defaultSelected: false }
  ]);
  const CATEGORY_IDS = CATEGORIES.map((category) => category.id);
  const byId = Object.fromEntries(CATEGORIES.map((category) => [category.id, category]));

  const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const clone = (value) => value === undefined ? undefined : JSON.parse(JSON.stringify(value));

  function isTransientKey(key) {
    return TRANSIENT_KEYS.includes(key);
  }

  // 連携情報は PREFS_KEY の中にあるので、キー単位では分類できない。キーの分類は dashboard 側になる。
  function categoryOfKey(key) {
    const name = String(key || "");
    if (!name.startsWith(KEY_PREFIX) || isTransientKey(name)) return "";
    for (const category of CATEGORIES) {
      if (category.keys?.includes(name)) return category.id;
      if (category.prefix && name.startsWith(category.prefix)) return category.id;
    }
    return "other";
  }

  // 設定から秘密の値を抜き出す。戻り値の prefs には秘密が残らない。
  function splitConnections(prefs) {
    if (!isPlainObject(prefs)) return { prefs, connections: null };
    const copy = clone(prefs);
    const watch = isPlainObject(copy.attendanceWatch) ? copy.attendanceWatch : null;
    if (!watch) return { prefs: copy, connections: null };
    const channels = isPlainObject(watch.channels) ? watch.channels : {};
    const connections = {
      slack: watch.slack ?? null,
      slackWebhookUrl: String(watch.slackWebhookUrl || ""),
      discord: watch.discord ?? null,
      discordWebhookUrl: String(watch.discordWebhookUrl || ""),
      channels: { slack: Boolean(channels.slack), discord: Boolean(channels.discord) }
    };
    watch.slack = null;
    watch.slackWebhookUrl = "";
    watch.discord = null;
    watch.discordWebhookUrl = "";
    watch.channels = { ...channels, slack: false, discord: false };
    const hasAny = Boolean(connections.slack || connections.slackWebhookUrl || connections.discord || connections.discordWebhookUrl);
    return { prefs: copy, connections: hasAny ? connections : null };
  }

  function applyConnections(prefs, connections) {
    const copy = isPlainObject(prefs) ? clone(prefs) : {};
    const watch = isPlainObject(copy.attendanceWatch) ? copy.attendanceWatch : {};
    const channels = isPlainObject(watch.channels) ? watch.channels : {};
    copy.attendanceWatch = {
      ...watch,
      slack: connections?.slack ?? null,
      slackWebhookUrl: String(connections?.slackWebhookUrl || ""),
      discord: connections?.discord ?? null,
      discordWebhookUrl: String(connections?.discordWebhookUrl || ""),
      channels: {
        ...channels,
        slack: Boolean(connections?.channels?.slack),
        discord: Boolean(connections?.channels?.discord)
      }
    };
    return copy;
  }

  function hasConnections(connections) {
    return Boolean(connections && (connections.slack || connections.slackWebhookUrl || connections.discord || connections.discordWebhookUrl));
  }

  // storage 全体を分類ごとに分ける。書き出し前の一覧表示と書き出しの両方で使う。
  function classify(all) {
    const groups = Object.fromEntries(CATEGORY_IDS.map((id) => [id, {}]));
    for (const [key, value] of Object.entries(isPlainObject(all) ? all : {})) {
      if (value === undefined || value === null) continue;
      const id = categoryOfKey(key);
      if (!id) continue;
      if (key === PREFS_KEY) {
        const split = splitConnections(value);
        groups.dashboard[key] = split.prefs;
        if (split.connections) groups.connections = split.connections;
        continue;
      }
      groups[id][key] = clone(value);
    }
    if (!Object.keys(groups.connections).length) groups.connections = null;
    return groups;
  }

  function byteLength(value) {
    const text = JSON.stringify(value ?? null);
    return typeof TextEncoder === "function" ? new TextEncoder().encode(text).length : text.length;
  }

  function summarizeGroups(groups) {
    return CATEGORIES.map((category) => {
      const content = groups?.[category.id];
      const count = category.id === "connections"
        ? [content?.slack || content?.slackWebhookUrl, content?.discord || content?.discordWebhookUrl].filter(Boolean).length
        : Object.keys(isPlainObject(content) ? content : {}).length;
      return { ...category, count, bytes: count ? byteLength(content) : 0, available: count > 0 };
    });
  }

  function summarizeStorage(all) {
    return summarizeGroups(classify(all));
  }

  function buildBackup(all, { categories = CATEGORY_IDS, now = Date.now(), extensionVersion = "" } = {}) {
    const groups = classify(all);
    const wanted = new Set(categories.filter((id) => CATEGORY_IDS.includes(id)));
    const data = {};
    for (const id of CATEGORY_IDS) {
      if (!wanted.has(id)) continue;
      const content = groups[id];
      if (id === "connections") {
        if (hasConnections(content)) data.connections = content;
        continue;
      }
      if (Object.keys(content).length) data[id] = content;
    }
    return {
      format: FORMAT,
      formatVersion: FORMAT_VERSION,
      exportedAt: new Date(now).toISOString(),
      extensionVersion: String(extensionVersion || ""),
      includesSecrets: Boolean(data.connections),
      categories: Object.keys(data),
      data
    };
  }

  function isBackup(value) {
    return isPlainObject(value) && value.format === FORMAT;
  }

  // 読み込んだファイルを検査し、知らないキーや一時的なキーを落とした形にする。
  function parseBackup(input) {
    let parsed = input;
    if (typeof input === "string") {
      try { parsed = JSON.parse(input); }
      catch { return { ok: false, message: "JSONとして読めません" }; }
    }
    if (!isBackup(parsed)) return { ok: false, message: "STUDYLOG-LAB のバックアップファイルではありません" };
    const version = Number(parsed.formatVersion);
    if (!Number.isInteger(version) || version < 1) return { ok: false, message: "バックアップの形式の版が読めません" };
    if (version > FORMAT_VERSION) return { ok: false, message: "新しい版の拡張機能で作られたファイルです。拡張機能を更新してから読み込んでください" };
    if (!isPlainObject(parsed.data)) return { ok: false, message: "バックアップの中身がありません" };

    const data = {};
    const dropped = [];
    for (const [id, content] of Object.entries(parsed.data)) {
      if (!CATEGORY_IDS.includes(id)) { dropped.push(id); continue; }
      if (id === "connections") {
        if (isPlainObject(content) && hasConnections(content)) data.connections = clone(content);
        continue;
      }
      if (!isPlainObject(content)) continue;
      const kept = {};
      for (const [key, value] of Object.entries(content)) {
        // 分類と食い違うキーは受け付けない（別の分類を上書きされないようにする）。
        if (categoryOfKey(key) !== id || value === null || value === undefined) { dropped.push(key); continue; }
        kept[key] = key === PREFS_KEY ? splitConnections(value).prefs : clone(value);
      }
      if (Object.keys(kept).length) data[id] = kept;
    }
    if (data.learning?.[SNAPSHOT_KEY]) {
      const snapshot = data.learning[SNAPSHOT_KEY];
      if (!isPlainObject(snapshot) || !Array.isArray(snapshot.courses) || !Array.isArray(snapshot.reports)) {
        return { ok: false, message: "学習データの形式が正しくありません" };
      }
    }
    if (!Object.keys(data).length) return { ok: false, message: "復元できるデータが入っていません" };
    return {
      ok: true,
      dropped,
      backup: {
        format: FORMAT,
        formatVersion: version,
        exportedAt: String(parsed.exportedAt || ""),
        extensionVersion: String(parsed.extensionVersion || ""),
        includesSecrets: Boolean(data.connections),
        categories: Object.keys(data),
        data
      }
    };
  }

  function summarizeBackup(backup) {
    return summarizeGroups(backup?.data || {});
  }

  // 選んだ分類を「置き換え」で戻すための書き込み内容を作る。
  // 選んだ分類の今あるキーは消し、ファイルの中身を書く。選ばなかった分類には触れない。
  function planRestore(current, backup, selected) {
    const chosen = new Set((selected || []).filter((id) => backup?.data?.[id]));
    const set = {};
    const remove = [];
    const now = isPlainObject(current) ? current : {};

    for (const id of chosen) {
      if (id === "connections" || id === "dashboard") continue;
      for (const key of Object.keys(now)) {
        if (categoryOfKey(key) === id && !Object.hasOwn(backup.data[id], key)) remove.push(key);
      }
      Object.assign(set, clone(backup.data[id]));
    }

    const restoreDashboard = chosen.has("dashboard") && backup.data.dashboard?.[PREFS_KEY];
    const restoreConnections = chosen.has("connections");
    if (restoreDashboard || restoreConnections) {
      const currentSplit = splitConnections(now[PREFS_KEY] || {});
      const basePrefs = restoreDashboard ? backup.data.dashboard[PREFS_KEY] : currentSplit.prefs;
      const connections = restoreConnections ? backup.data.connections : currentSplit.connections;
      set[PREFS_KEY] = applyConnections(basePrefs, connections);
    }

    // 学習データを差し替えたら、前のブラウザでの取得の途中経過は引き継がない。
    if (chosen.has("learning")) set[AUTO_COLLECT_STATE_KEY] = null;

    const connections = restoreConnections ? backup.data.connections : null;
    return {
      set,
      remove: [...new Set(remove)],
      categories: [...chosen],
      needs: {
        slack: Boolean(connections?.slack || connections?.slackWebhookUrl),
        discord: Boolean(connections?.discord || connections?.discordWebhookUrl)
      }
    };
  }

  function fileName(now = Date.now()) {
    const date = new Date(now);
    const pad = (value) => String(value).padStart(2, "0");
    return `studylog-lab-backup-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`;
  }

  globalThis.StudylogBackupRules = Object.freeze({
    FORMAT, FORMAT_VERSION, CATEGORIES, CATEGORY_IDS, TRANSIENT_KEYS, SNAPSHOT_KEY, PREFS_KEY, AUTO_COLLECT_STATE_KEY,
    categoryOfKey, isTransientKey, splitConnections, applyConnections, classify, summarizeStorage, summarizeBackup,
    buildBackup, isBackup, parseBackup, planRestore, fileName, byteLength,
    category: (id) => byId[id] || null
  });
})();
