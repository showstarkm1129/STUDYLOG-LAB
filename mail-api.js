(() => {
  "use strict";
  const BASE = "https://portal.iwasaki.ac.jp/lms/";
  const id = (value) => /^\d{1,12}$/.test(String(value)) ? String(value) : null;
  function safeUrl(value) {
    if (!value || value.startsWith("#")) return null;
    try {
      const url = new URL(value, BASE);
      return ["https:", "http:"].includes(url.protocol) ? url.href : null;
    } catch { return null; }
  }
  async function request(params, method = "POST") {
    const query = new URLSearchParams(params);
    const response = await fetch(BASE + (method === "GET" ? `?${query}` : ""), {
      method, ...(method === "POST" ? { body: query } : {}), credentials: "include",
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error("メールとの通信に失敗しました。時間をおいて再取得してください。");
    const text = await response.text();
    let html = text;
    if (text.trim().startsWith("{")) {
      let data;
      try { data = JSON.parse(text); } catch { throw new Error("メールの応答形式を確認できません。"); }
      if (!data.success || typeof data.html !== "string") throw new Error("メールを取得できません。スタログにログインしてから再取得してください。");
      html = data.html;
    }
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script, style, iframe, object, embed").forEach((node) => node.remove());
    return doc;
  }
  async function listPages(unread) {
    const mails = new Map();
    let page = 1;
    while (page) {
      const doc = await request({ action: "glexa_ajax_mail_receive_list", p: String(page), unread: unread ? "1" : "", mode: "99" });
      const table = doc.querySelector("#form-mails tbody");
      if (!table) throw new Error("メール一覧の形式を確認できません。スタログにログインしてから再取得してください。");
      const links = table.querySelectorAll(".a-mail-view[mail_id]");
      for (const link of links) {
        const mailId = id(link.getAttribute("mail_id"));
        const row = link.closest("tr");
        if (!mailId || !row.querySelector(".td-thumbnail") || !row.querySelector(".date") || mails.has(mailId)) {
          throw new Error("メール一覧の形式が変わったため、未読状態を確認できません。");
        }
        mails.set(mailId, { id: mailId, title: link.textContent.trim(), body: "", attachments: [],
          category: row.querySelector(".td-thumbnail").textContent.trim(), author: "",
          date: row.querySelector(".date").textContent.trim(), unread });
      }
      if (!links.length && !table.textContent.includes("受信メールはありません")) throw new Error("メール一覧の内容を確認できません。");
      const pages = [...doc.querySelectorAll(".a-exec-pager[page], .select-exec-pager option")]
        .map((node) => Number(node.getAttribute("page") || node.value)).filter((value) => Number.isSafeInteger(value) && value > page);
      page = pages.length ? Math.min(...pages) : 0;
    }
    return [...mails.values()];
  }
  async function list() {
    const all = await listPages(false);
    // 未読用の一覧で照合する。見た目や未知のアイコン名から既読状態を推測しない。
    const unread = await listPages(true);
    const unreadIds = new Set(unread.map((mail) => mail.id));
    const allIds = new Set(all.map((mail) => mail.id));
    return [...unread.filter((mail) => !allIds.has(mail.id)), ...all.map((mail) => ({ ...mail, unread: unreadIds.has(mail.id) }))];
  }
  function plainText(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeName === "BR") return "\n";
    const text = [...node.childNodes].map(plainText).join("");
    const url = node.nodeName === "A" && safeUrl(node.getAttribute("href"));
    if (url) return text.trim() === url ? ` ${url} ` : `${text}\n${url}\n`;
    return text + (/^(P|DIV|LI|TR|H[1-6])$/.test(node.nodeName) ? "\n" : "");
  }
  async function detail(mailId) {
    if (!id(mailId)) throw new Error("メールIDが不正です。");
    // 本文の表示は本体と同じAPIで既読になる。パネル・一覧の表示では呼ばない。
    const doc = await request({ action: "glexa_modal_mail_view", mail_id: String(mailId), unread: "0", sendmail: "0" }, "GET");
    const body = doc.querySelector(".modal-body");
    const title = doc.querySelector(".modal-title");
    const content = body?.querySelector(":scope > .margin-top-lg:not(.td-thumbnail)");
    if (!title || !content) throw new Error("メール本文の形式を確認できません。通常のメール画面で確認してください。");
    const attachments = [...body.querySelectorAll("a[href]")].filter((link) => !content.contains(link) && !link.closest(".td-thumbnail"))
      .map((link) => ({ name: link.textContent.trim(), url: safeUrl(link.getAttribute("href")) })).filter((file) => file.name && file.url);
    return { title: title.textContent.trim(), body: plainText(content).trim(),
      author: body.querySelector(".td-thumbnail b")?.textContent.trim() || "", attachments };
  }
  async function markRead(mailId) {
    if (!id(mailId)) throw new Error("メールIDが不正です。");
    const mails = await list();
    const mail = mails.find((item) => item.id === String(mailId));
    if (!mail || mail.unread) throw new Error("既読への反映を確認できませんでした。再取得して確認してください。");
    return mails;
  }
  globalThis.StudylogMail = { list, detail, markRead };
})();
