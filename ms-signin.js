(() => {
  "use strict";

  // Microsoft のサインイン中に差し込まれる「アカウントをセキュリティ保護しましょう」を、
  // Microsoft 自身が用意した「今はスキップ」リンクを押して閉じる。
  // 認証情報には一切触れず、押すのは判定済みのスキップ操作だけに限る。
  // スタログから始まったサインインだと確かめられたタブでだけ動く。確かめられなければ何もしない。

  const rules = globalThis.StudylogMsSigninRules;
  if (!rules) return;

  const SETTINGS_KEY = "studylogMsSigninV1";
  // 以前の版が全タブ共通で残していた印。今は使わないので消す。
  const LEGACY_MARK_KEY = "studylogMsSigninSeenV1";
  // サインイン側（login.microsoftonline.com など）でタブごとに持つ「スタログから来た」印。
  const ENTRY_KEY = "studylogMsSigninEntryV1";
  // スタログから入ってから中断画面が出るまでの猶予。パスワード入力などに十分な長さにする。
  const ENTRY_TTL_MS = 15 * 60 * 1000;
  const MARK_MESSAGE = "studylog-bridge:ms-signin-mark";
  const DEFAULTS = Object.freeze({ skipSecurityInfo: true, advanceProofUp: true, keepSignedIn: false });
  const LOG = "[studylog:ms-signin]";
  const SELECTOR = 'a, button, input[type="button"], input[type="submit"], [role="button"], [role="link"]';
  const WATCH_MS = 30 * 1000;
  const EXTEND_MS = 10 * 1000;
  const COOLDOWN_MS = 1200;
  const MAX_CLICKS = 3;

  let settings = { ...DEFAULTS };
  let clicks = 0;
  let lastClickAt = 0;
  let deadline = Date.now() + WATCH_MS;
  let observer = null;
  let timer = 0;
  let studylog = false;
  let marked = false;

  function visible(element) {
    if (element.closest('[aria-hidden="true"], [hidden]')) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function labelOf(element) {
    return element.getAttribute("aria-label")
      || (element.tagName === "INPUT" ? element.value : "")
      || element.textContent
      || "";
  }

  function candidates() {
    return [...document.querySelectorAll(SELECTOR)].map((element) => ({
      element,
      id: element.id || "",
      label: labelOf(element),
      disabled: element.disabled === true || element.getAttribute("aria-disabled") === "true",
      visible: visible(element)
    }));
  }

  function sendMark(action) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: MARK_MESSAGE, action }, (response) => {
          void chrome.runtime.lastError;
          resolve(response?.marked === true);
        });
      } catch {
        resolve(false);
      }
    });
  }

  // 同じタブの登録画面に「スタログのサインインから飛ばされてきた」ことを伝える。
  function markInterrupt() {
    if (marked) return;
    marked = true;
    sendMark("set");
  }

  function clearInterruptMark() {
    sendMark("clear");
  }

  function base64ToBytes(value) {
    const binary = atob(String(value).replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }

  // Redirect binding の SAMLRequest は deflate してから base64 にしてある。要求元を取り出す。
  async function issuerFromUrl(url) {
    const encoded = rules.samlRequestOf(url);
    if (!encoded) return null;
    try {
      const bytes = base64ToBytes(encoded);
      let xml = "";
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        xml = await new Response(stream).text();
      } catch {
        // POST binding で来た値は圧縮されていない。
        xml = new TextDecoder().decode(bytes);
      }
      return rules.samlIssuer(xml) || null;
    } catch {
      return null;
    }
  }

  function readEntry() {
    try {
      const at = Number(JSON.parse(sessionStorage.getItem(ENTRY_KEY) || "null")?.at) || 0;
      return at > 0 && Date.now() - at < ENTRY_TTL_MS;
    } catch {
      return false;
    }
  }

  function writeEntry(signal) {
    try {
      if (signal === "studylog") sessionStorage.setItem(ENTRY_KEY, JSON.stringify({ at: Date.now() }));
      else if (signal === "other") sessionStorage.removeItem(ENTRY_KEY);
    } catch {
      // 印が残せなければ、この先の画面では何もしないだけ。
    }
  }

  // このタブのサインインがスタログから始まったかどうかを決める。
  async function resolveStudylog() {
    const kind = rules.hostKind(location.hostname.toLowerCase());
    if (kind === "interrupt") {
      const signal = rules.entrySignal({ url: location.href, referrer: document.referrer, issuer: await issuerFromUrl(location.href) });
      writeEntry(signal);
      return readEntry();
    }
    if (kind === "registration") return sendMark("check");
    return false;
  }

  function remember(entry) {
    try {
      chrome.storage.local.set({ [SETTINGS_KEY]: { ...settings, lastAction: { ...entry, at: new Date().toISOString() } } });
    } catch {
      // ストレージが使えない場合でも動作そのものは止めない。
    }
  }

  function press(candidate, screen) {
    clicks += 1;
    lastClickAt = Date.now();
    deadline = Math.max(deadline, lastClickAt + EXTEND_MS);
    console.info(LOG, `${screen}: 「${rules.normalize(candidate.label)}」を押しました`);
    remember({ screen, label: rules.normalize(candidate.label), url: location.href });
    candidate.element.click();
  }

  function tick() {
    if (Date.now() > deadline || clicks >= MAX_CLICKS) return stop();
    if (Date.now() - lastClickAt < COOLDOWN_MS) return;
    if (!document.body) return;

    const state = rules.assess({
      url: location.href,
      text: document.body.innerText || document.body.textContent || "",
      studylog
    });

    if (state.screen === "security-info" && settings.skipSecurityInfo) {
      if (state.hostKind === "interrupt") markInterrupt();
      const list = candidates();
      const skip = rules.chooseSkip(list);
      if (skip) {
        if (state.hostKind === "registration") clearInterruptMark();
        return press(skip, "security-info");
      }
      // 「アカウントをセキュリティ保護しましょう」にはスキップが無いので、
      // Microsoft 自身が用意した次へで、スキップできる登録画面まで進める。
      if (settings.advanceProofUp && state.hostKind === "interrupt") {
        const advance = rules.chooseProofUpAdvance(list);
        if (advance) return press(advance, "proof-up");
      }
      console.debug(LOG, "スキップできる操作が見つかりません", list.filter((item) => item.visible && !item.disabled).map((item) => rules.normalize(item.label)).filter(Boolean));
      return;
    }

    if (state.screen === "stay-signed-in" && settings.keepSignedIn) {
      const checkbox = document.querySelector("#KmsiCheckboxField");
      if (checkbox && !checkbox.checked) checkbox.click();
      const yes = rules.chooseKeepSignedIn(candidates());
      if (yes) press(yes, "stay-signed-in");
    }
  }

  function stop() {
    observer?.disconnect();
    observer = null;
    if (timer) clearInterval(timer);
    timer = 0;
  }

  function start() {
    tick();
    observer = new MutationObserver(() => tick());
    observer.observe(document.documentElement, { childList: true, subtree: true });
    // 画面が静かなまま描画が終わる場合に備えて、監視期間だけは定期的にも見る。
    timer = setInterval(tick, 500);
  }

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.local.get([SETTINGS_KEY], (stored) => resolve({ ...DEFAULTS, ...(stored?.[SETTINGS_KEY] || {}) }));
      } catch {
        resolve({ ...DEFAULTS });
      }
    });
  }

  async function boot() {
    try {
      chrome.storage.local.remove(LEGACY_MARK_KEY);
    } catch {
      // 古い印が残っていても、今は読まないので影響はない。
    }
    // 入口の判断は設定に関係なく毎回行い、スタログ以外のサインインでは印を消しておく。
    const [loaded, fromStudylog] = await Promise.all([loadSettings(), resolveStudylog()]);
    settings = loaded;
    studylog = fromStudylog;
    if (!studylog) return;
    if (!settings.skipSecurityInfo && !settings.keepSignedIn) return;
    // 待っている間に読み込みが進んでいても、見張り期間は判断が付いた時点から数える。
    deadline = Date.now() + WATCH_MS;
    start();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
