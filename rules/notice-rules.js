(() => {
  "use strict";

  // お知らせ（リポジトリの notices.json）の読み取り・既読管理の規則。
  // background.js（取得）と notices.js（ポップアップ・一覧）の両方から使う。
  // notices.json は作者が手で書くので、書き間違いがあっても例外を出さず、読める項目だけを使う。

  const SOURCE_URL = "https://raw.githubusercontent.com/showstarkm1129/STUDYLOG-LAB/main/notices.json";
  const CACHE_KEY = "studylogNoticesCacheV1";
  const STATE_KEY = "studylogNoticesStateV1";
  const FETCH_INTERVAL_MS = 6 * 60 * 60 * 1000;
  const RETRY_INTERVAL_MS = 30 * 60 * 1000;
  const MANUAL_INTERVAL_MS = 60 * 1000;
  const MAX_NOTICES = 50;
  const MAX_TITLE = 80;
  const MAX_BODY = 2000;
  const MAX_IDS = 200;
  const VERSION_PREFIX = "version:";

  const text = (value, limit) => (typeof value === "string" || typeof value === "number" ? String(value) : "")
    .replace(/\r\n?/g, "\n").trim().slice(0, limit);

  function httpsUrl(value) {
    try {
      const url = new URL(String(value || "").trim());
      return url.protocol === "https:" ? url.href : "";
    } catch {
      return "";
    }
  }

  function isoDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ""));
    return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
  }

  function versionParts(value) {
    const match = /^\s*v?(\d+(?:\.\d+)*)\s*$/i.exec(String(value || ""));
    return match ? match[1].split(".").map(Number) : null;
  }

  function compareVersions(a, b) {
    const left = versionParts(a) || [];
    const right = versionParts(b) || [];
    for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
      const diff = (left[index] || 0) - (right[index] || 0);
      if (diff) return Math.sign(diff);
    }
    return 0;
  }

  function parseNotice(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const id = text(raw.id, 64);
    const title = text(raw.title, MAX_TITLE);
    if (!id || !title || id.startsWith(VERSION_PREFIX)) return null;
    return {
      id,
      kind: "notice",
      title,
      body: text(raw.body, MAX_BODY),
      date: isoDate(raw.date) || isoDate(id),
      important: raw.important === true,
      url: httpsUrl(raw.url),
      urlLabel: text(raw.urlLabel, 24)
    };
  }

  // notices.json の中身を、表示に使う形に整える。形が違うときは null。
  function parse(raw) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const seen = new Set();
    const notices = (Array.isArray(raw.notices) ? raw.notices : [])
      .map(parseNotice)
      .filter((notice) => notice && !seen.has(notice.id) && seen.add(notice.id))
      .slice(0, MAX_NOTICES);
    return {
      latestVersion: versionParts(raw.latestVersion) ? text(raw.latestVersion, 20).replace(/^v/i, "") : "",
      downloadUrl: httpsUrl(raw.downloadUrl),
      notices
    };
  }

  // 使っているバージョンより新しいものがあれば、そのお知らせを作る。
  function versionNotice(data, currentVersion) {
    if (!data?.latestVersion || !versionParts(currentVersion) || compareVersions(data.latestVersion, currentVersion) <= 0) return null;
    return {
      id: `${VERSION_PREFIX}${data.latestVersion}`,
      kind: "version",
      title: `新しいバージョン ${data.latestVersion} があります`,
      body: `今お使いのバージョンは ${currentVersion} です。ダウンロードページから新しい zip を入れ直してください。`,
      date: "",
      important: false,
      url: data.downloadUrl,
      urlLabel: "ダウンロードページを開く"
    };
  }

  function allNotices(data, currentVersion) {
    const version = versionNotice(data, currentVersion);
    return [...(version ? [version] : []), ...(data?.notices || [])];
  }

  const idList = (value) => [...new Set((Array.isArray(value) ? value : []).filter((id) => typeof id === "string" && id))].slice(-MAX_IDS);

  function normalizeState(raw) {
    return {
      baselined: raw?.baselined === true,
      notified: idList(raw?.notified),
      read: idList(raw?.read)
    };
  }

  // 取得のたびに、今の notices.json に無い ID を忘れる。初めての取得では、その時点の
  // お知らせを通知済み・既読にする（入れた直後に古いお知らせがまとめて出ないように）。
  function reconcileState(rawState, data) {
    const state = normalizeState(rawState);
    const ids = (data?.notices || []).map((notice) => notice.id);
    const keep = (id) => id.startsWith(VERSION_PREFIX) || ids.includes(id);
    if (!state.baselined) {
      return { baselined: true, notified: idList([...state.notified.filter(keep), ...ids]), read: idList([...state.read.filter(keep), ...ids]) };
    }
    return { baselined: true, notified: state.notified.filter(keep), read: state.read.filter(keep) };
  }

  // ポップアップに出すもの: まだ通知していないもの、または閉じていない重要なもの。
  function pendingForToast(notices, rawState) {
    const state = normalizeState(rawState);
    if (!state.baselined) return [];
    return notices.filter((notice) => !state.notified.includes(notice.id) || (notice.important && !state.read.includes(notice.id)));
  }

  function unread(notices, rawState) {
    const state = normalizeState(rawState);
    if (!state.baselined) return [];
    return notices.filter((notice) => !state.read.includes(notice.id));
  }

  function markNotified(rawState, ids) {
    const state = normalizeState(rawState);
    return { ...state, notified: idList([...state.notified, ...ids]) };
  }

  function markRead(rawState, ids) {
    const state = normalizeState(rawState);
    return { ...state, notified: idList([...state.notified, ...ids]), read: idList([...state.read, ...ids]) };
  }

  // 次に取りに行ってよいか。失敗した後は短い間隔で、手動のときはさらに短い間隔で試す。
  function shouldFetch(cache, now = Date.now(), { manual = false } = {}) {
    const last = Number(cache?.lastAttemptAt) || 0;
    if (now < last) return true;
    const interval = manual ? MANUAL_INTERVAL_MS : cache?.error ? RETRY_INTERVAL_MS : FETCH_INTERVAL_MS;
    return now - last >= interval;
  }

  function formatDate(value) {
    const date = isoDate(value);
    if (!date) return "";
    const [year, month, day] = date.split("-").map(Number);
    return `${year}年${month}月${day}日`;
  }

  globalThis.StudylogNoticeRules = Object.freeze({
    SOURCE_URL, CACHE_KEY, STATE_KEY, FETCH_INTERVAL_MS, RETRY_INTERVAL_MS, MANUAL_INTERVAL_MS, VERSION_PREFIX,
    parse, compareVersions, versionNotice, allNotices, normalizeState, reconcileState, pendingForToast, unread,
    markNotified, markRead, shouldFetch, formatDate
  });
})();
