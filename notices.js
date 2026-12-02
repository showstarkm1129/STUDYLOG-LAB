(() => {
  "use strict";

  // お知らせのポップアップ。スタログ（content script）とダッシュボードの両方で使う。
  // 取得は background に頼むだけで、表示は storage に置かれた内容から作る（ページを移るたびに通信しない）。
  // 1つのお知らせは1回だけ出す。重要なものだけは閉じるまで出し続ける。

  const Rules = globalThis.StudylogNoticeRules;
  const ROOT_ID = "studylog-notice-root";
  const AUTO_HIDE_MS = 8000;
  const LIST_LIMIT = 3;

  function extensionAlive() {
    try {
      return Boolean(globalThis.chrome?.runtime?.id && chrome.storage?.local && chrome.storage.onChanged);
    } catch {
      return false;
    }
  }

  function currentVersion() {
    try {
      return chrome.runtime.getManifest().version || "";
    } catch {
      return "";
    }
  }

  // 受験中の画面では出さない（content.js の isQuizScreen と同じ判定）。
  function isQuizScreen() {
    return /\/quiz(?:\/|\.php(?:\/|$)|$)/i.test(location.pathname)
      || /quiz/i.test(location.search)
      || Boolean(document.querySelector('form[action*="/quiz/"][method="post"], #div-quiz-question, [data-page-type="quiz"]'));
  }

  async function load() {
    const stored = await chrome.storage.local.get([Rules.CACHE_KEY, Rules.STATE_KEY]);
    const cache = stored[Rules.CACHE_KEY] || {};
    return { cache, state: Rules.normalizeState(stored[Rules.STATE_KEY]), notices: Rules.allNotices(cache.data, currentVersion()) };
  }

  async function updateState(change) {
    const stored = await chrome.storage.local.get(Rules.STATE_KEY);
    await chrome.storage.local.set({ [Rules.STATE_KEY]: change(stored[Rules.STATE_KEY]) });
  }

  const markNotified = (ids) => updateState((state) => Rules.markNotified(state, ids));
  const markRead = (ids) => updateState((state) => Rules.markRead(state, ids));

  function requestRefresh({ manual = false } = {}) {
    return chrome.runtime.sendMessage({ type: "studylog-bridge:notices-refresh", manual }).catch(() => ({ ok: false }));
  }

  function element(tag, className, textContent) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (textContent) node.textContent = textContent;
    return node;
  }

  function labelOf(items) {
    if (items.some((item) => item.important)) return "重要なお知らせ";
    if (items.length === 1 && items[0].kind === "version") return "アップデート";
    return "お知らせ";
  }

  function mount({ surface = "portal", openList } = {}) {
    if (!Rules || !extensionAlive() || window.top !== window) return null;
    let toast = null;
    let shownIds = [];

    function hide() {
      toast?.remove();
      toast = null;
      shownIds = [];
    }

    function rootElement() {
      let root = document.getElementById(ROOT_ID);
      if (!root) {
        root = element("div", `sl-notice-root sl-notice-root--${surface}`);
        root.id = ROOT_ID;
        document.documentElement.append(root);
      }
      return root;
    }

    function close(ids) {
      hide();
      markRead(ids).catch(() => {});
    }

    function show(items) {
      hide();
      const ids = items.map((item) => item.id);
      const important = items.some((item) => item.important);
      const single = items.length === 1 ? items[0] : null;
      const card = element("section", `sl-notice-toast${important ? " is-important" : ""}${single?.kind === "version" ? " is-version" : ""}${important ? "" : " is-timed"}`);
      card.setAttribute("role", "status");
      card.setAttribute("aria-label", labelOf(items));

      const head = element("div", "sl-notice-head");
      head.append(element("span", "sl-notice-label", labelOf(items)));
      if (single?.date) head.append(element("span", "sl-notice-date", Rules.formatDate(single.date)));
      const closeButton = element("button", "sl-notice-close", "×");
      closeButton.type = "button";
      closeButton.title = "閉じる";
      closeButton.setAttribute("aria-label", "お知らせを閉じる");
      closeButton.addEventListener("click", () => close(ids));
      head.append(closeButton);
      card.append(head);

      if (single) {
        card.append(element("strong", "sl-notice-title", single.title));
        if (single.body) card.append(element("p", "sl-notice-body", single.body));
      } else {
        card.append(element("strong", "sl-notice-title", `新しいお知らせが${items.length}件あります`));
        const list = element("ul", "sl-notice-list");
        for (const item of items.slice(0, LIST_LIMIT)) {
          const row = element("li", item.important ? "is-important" : "");
          row.textContent = item.title;
          list.append(row);
        }
        if (items.length > LIST_LIMIT) list.append(element("li", "sl-notice-more", `ほか${items.length - LIST_LIMIT}件`));
        card.append(list);
      }

      const actions = element("div", "sl-notice-actions");
      if (single?.url) {
        const link = element("a", "sl-notice-button sl-notice-button--primary", single.urlLabel || "リンクを開く");
        link.href = single.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.addEventListener("click", () => close(ids));
        actions.append(link);
      }
      const listButton = element("button", `sl-notice-button${single?.url ? "" : " sl-notice-button--primary"}`, single ? "お知らせ一覧" : "一覧で読む");
      listButton.type = "button";
      listButton.addEventListener("click", () => {
        hide();
        if (openList) openList();
        else chrome.runtime.sendMessage({ type: "studylog-bridge:open-dashboard", notices: true }).catch(() => {});
      });
      actions.append(listButton);
      card.append(actions);

      // 重要でないものは、残り時間の線が伸びきったら消える。カーソルを乗せている間は止まる。
      if (!important) {
        const timer = element("div", "sl-notice-timer");
        const bar = element("span");
        bar.style.animationDuration = `${AUTO_HIDE_MS}ms`;
        bar.addEventListener("animationend", () => { if (toast === card) hide(); });
        timer.append(bar);
        card.append(timer);
      }

      rootElement().append(card);
      toast = card;
      shownIds = ids;
    }

    let checking = Promise.resolve();
    function check() {
      checking = checking.then(async () => {
        if (!extensionAlive()) return;
        const { notices, state } = await load();
        // 別のタブで閉じたり一覧を開いたりしたら、ここのポップアップも消す。
        if (toast && shownIds.every((id) => state.read.includes(id))) hide();
        // 裏にあるタブでは出さない（見ていないタブで通知済みにならないように）。前に出たときに出す。
        if (isQuizScreen() || document.visibilityState === "hidden") return;
        const pending = Rules.pendingForToast(notices, state);
        if (!pending.length) return;
        if (toast && pending.every((item) => shownIds.includes(item.id))) return;
        const merged = [...pending, ...notices.filter((item) => shownIds.includes(item.id) && !pending.includes(item))];
        show(merged);
        await markNotified(merged.map((item) => item.id));
      }).catch(() => {});
      return checking;
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && (changes[Rules.CACHE_KEY] || changes[Rules.STATE_KEY]) && extensionAlive()) check();
    });

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && extensionAlive()) check();
    });

    const start = () => {
      check();
      requestRefresh();
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
    else start();

    return { check, hide, requestRefresh };
  }

  globalThis.StudylogNotices = Object.freeze({ mount, load, markRead, requestRefresh, currentVersion });

  if (location.origin === "https://portal.iwasaki.ac.jp") mount({ surface: "portal" });
})();
