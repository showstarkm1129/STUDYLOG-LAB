(() => {
  "use strict";
  const sources = [
    { selector: "#toportal", noun: "記事", title: "iPORTALの記事", api: () => StudylogIPortal, count: null, target: null },
    { selector: 'a[href="/lms/mails/"], a[href="https://portal.iwasaki.ac.jp/lms/mails/"]', noun: "メール", title: "受信メール", api: () => StudylogMail, count: null, target: null }
  ];
  const installed = new WeakSet();
  function updateNotification(source) {
    const target = document.querySelector(source.selector);
    if (!target || source.count === null) return;
    const badges = target.querySelectorAll(".badge");
    if (!source.count) {
      if (source.noun === "メール") {
        badges.forEach((badge) => { badge.textContent = "0"; badge.style.display = "none"; });
      } else badges.forEach((badge) => badge.remove());
      return;
    }
    let badge = badges[0];
    if (!badge) {
      badge = document.createElement("span");
      badge.className = source.noun === "メール" ? "badge badge-danger span-mail-count" : "badge";
      badge.style.backgroundColor = "red";
      target.append(badge);
    }
    badge.style.display = "";
    if (badge.textContent !== String(source.count)) badge.textContent = String(source.count);
    for (const duplicate of [...badges].slice(1)) duplicate.remove();
  }
  function openPanel(target, source, restoreFocus = false) {
    if (!target.isConnected || document.querySelector("#studylog-iportal-panel") || document.querySelector("dialog[open]")) return;
    const noun = source.noun;
    const dialog = document.createElement("dialog");
    dialog.id = "studylog-iportal-panel";
    dialog.setAttribute("aria-labelledby", "studylog-iportal-title");
    dialog.innerHTML = `<div class="studylog-iportal-header"><div><h2 id="studylog-iportal-title">${source.title}</h2><p>${noun}を開くと既読になります。</p></div><button type="button" data-close aria-label="${noun}パネルを閉じる">×</button></div>
      <div class="portal-toolbar"><button data-iportal="refresh" type="button">再取得</button><label><input data-iportal="unread-only" type="checkbox" checked> 未読のみ</label><input data-iportal="search" type="search" aria-label="${noun}を検索" placeholder="${noun === "メール" ? "件名・送信者を検索" : "タイトル・本文を検索"}" maxlength="200"></div>
      <p data-iportal="status" role="status" aria-live="polite">${noun}を取得しています…</p>
      <div class="portal-columns"><section aria-label="${noun}一覧"><div data-iportal="articles"></div></section><article class="portal-detail" data-iportal="detail" aria-label="${noun}本文" tabindex="-1"><p>一覧から${noun}を選んでください。</p></article></div>`;
    dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    dialog.addEventListener("close", () => {
      dialog.remove();
      target.setAttribute("aria-expanded", "false");
      const returnTarget = target.isConnected ? target : document.querySelector(source.selector);
      if (restoreFocus) returnTarget?.focus();
      else returnTarget?.blur();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    target.setAttribute("aria-expanded", "true");
    StudylogIPortalReader.mount(dialog, { api: source.api(), noun, onArticlesChanged(articles) {
      source.count = articles.filter((article) => article.unread).length;
      updateNotification(source);
    } });
  }
  function install() {
    for (const source of sources) {
      const target = document.querySelector(source.selector);
      if (source.target !== target) {
        source.target = target;
        updateNotification(source);
      }
      if (!target || installed.has(target)) continue;
      installed.add(target);
      target.removeAttribute("title");
      target.dataset.studylogUnreadHint = `右クリックで未読${source.noun}を表示`;
      target.setAttribute("aria-description", `${target.dataset.studylogUnreadHint}（キーボードはAlt+↓）`);
      target.setAttribute("aria-haspopup", "dialog");
      target.setAttribute("aria-expanded", "false");
      target.setAttribute("aria-controls", "studylog-iportal-panel");
      target.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        openPanel(target, source);
      });
      target.addEventListener("keydown", (event) => {
        if ((event.altKey && event.key === "ArrowDown") || (event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
          event.preventDefault();
          openPanel(target, source, true);
        }
      });
    }
  }
  // ヘッダーの遅延表示・再描画でも、同じリンクに操作を重複登録しない。
  new MutationObserver(install).observe(document, { childList: true, subtree: true });
  install();
})();
