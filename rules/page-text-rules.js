(() => {
  "use strict";

  // 授業回ページ（教材一覧・お知らせ・授業内容）の本文を、文字だけで取り出す。
  // - 拡張機能が足した表示（id・class が studylog で始まるもの）は入れない。
  // - 保存リンク（/lms/file/ へのリンクと download 付きのリンク）の文字は入れない。
  // - 画面の表示状態（折りたたみなど）に左右されないよう、CSS ではなく DOM の構造で改行を決める。
  // DOM を受け取るので、拡張機能の画面（content script）で使う。

  const MAX_TEXT_LENGTH = 30000;
  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "IMG", "PICTURE", "VIDEO", "AUDIO", "CANVAS", "IFRAME", "INPUT", "SELECT", "TEXTAREA", "BUTTON", "OPTION"]);
  const BLOCK_TAGS = new Set(["ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DD", "DETAILS", "DIV", "DL", "DT", "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LEGEND", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "SUMMARY", "TABLE", "TBODY", "THEAD", "TFOOT", "TR", "UL", "CAPTION"]);
  const CELL_TAGS = new Set(["TD", "TH"]);

  const startsWithStudylog = (value) => /^studylog/i.test(String(value || ""));

  // 拡張機能が足した要素か。拡張機能はスタログの要素にも印を付ける（.panel に studylog-course-panel、
  // .panel-body に studylog-…-body の id など）ので、id・class がすべて studylog で始まるものだけを足したものとみなす。
  function isExtensionElement(element) {
    const names = [...(element.classList || [])];
    if (element.id) names.push(element.id);
    return names.length > 0 && names.every(startsWithStudylog);
  }

  // 保存リンク（ファイルのダウンロード）か。
  function isSaveLink(element) {
    if (element.tagName !== "A") return false;
    if (element.hasAttribute("download")) return true;
    return /\/lms\/file\//.test(element.getAttribute("href") || "");
  }

  function isHidden(element) {
    if (element.hidden || element.getAttribute("aria-hidden") === "true") return true;
    return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(element.getAttribute("style") || "");
  }

  // 外部のリンクで、表示の文字と行き先が違うときは行き先も残す（Agent が開けるように）。
  function externalHref(element, origin) {
    const href = element.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(href)) return "";
    try { if (origin && new URL(href).origin === origin) return ""; } catch { return ""; }
    return href;
  }

  function extractText(root, { origin = "" } = {}) {
    if (!root) return "";
    const parts = [];
    const newline = () => parts.push("\n");
    const walk = (node, inPre) => {
      if (node.nodeType === 3) {
        const value = inPre ? node.nodeValue : node.nodeValue.replace(/\s+/g, " ");
        if (value) parts.push(value);
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = node.tagName.toUpperCase();
      if (SKIP_TAGS.has(tag) || isExtensionElement(node) || isSaveLink(node) || isHidden(node)) return;
      if (tag === "BR") { newline(); return; }
      const block = BLOCK_TAGS.has(tag);
      if (block) newline();
      if (CELL_TAGS.has(tag)) parts.push(" ");
      const pre = inPre || tag === "PRE";
      for (const child of node.childNodes) walk(child, pre);
      if (tag === "A") {
        const href = externalHref(node, origin);
        const label = (node.textContent || "").replace(/\s+/g, " ").trim();
        if (href && label && label !== href && !label.includes(href)) parts.push(` (${href})`);
      }
      if (block) newline();
    };
    walk(root, false);
    // 行ごとに前後の空白を落とし、空行は2つ以上続けない。
    const lines = parts.join("").split("\n").map((line) => line.replace(/[ \t ]+/g, " ").trim());
    const kept = [];
    for (const line of lines) {
      if (!line && (!kept.length || !kept.at(-1))) continue;
      kept.push(line);
    }
    while (kept.length && !kept.at(-1)) kept.pop();
    const text = kept.join("\n");
    return text.length > MAX_TEXT_LENGTH ? `${text.slice(0, MAX_TEXT_LENGTH)}\n…（長いため以降を省きました）` : text;
  }

  // 授業回ページの各欄。見出し（第1回 - 教材一覧 など）と本文を分けて返す。ページに無い欄は返さない。
  const SECTIONS = Object.freeze([
    { id: "contents", elementId: "div-class-contents", label: "教材一覧" },
    { id: "news", elementId: "div-class-news", label: "お知らせ" },
    { id: "syllabus", elementId: "div-class-syllabuses", label: "授業内容" }
  ]);

  function readSections(doc, { origin = "" } = {}) {
    const result = [];
    for (const section of SECTIONS) {
      const element = doc.getElementById(section.elementId);
      if (!element) continue;
      const panel = element.querySelector(".panel") || element;
      const headingElement = panel.querySelector(":scope > .panel-heading");
      const body = panel.querySelector(":scope > .panel-body") || panel;
      const heading = headingElement ? extractText(headingElement, { origin }).replace(/\n+/g, " ") : "";
      const text = body === panel && headingElement
        ? extractText(panel, { origin }).replace(heading, "").trim()
        : extractText(body, { origin });
      result.push({ id: section.id, label: section.label, heading, text });
    }
    return result;
  }

  // 授業回ごとの保存（chrome.storage.local の studylogLessonPagesV1）。
  // pages のキーは「年度:classId:directoryId」。本文が変わったときと、前に読んでから1時間たったときだけ書き直す。
  const STORE_KEY = "studylogLessonPagesV1";
  const MAX_PAGES = 600;
  const RECHECK_MS = 60 * 60 * 1000;
  const pageKey = ({ academicYear, classId, directoryId }) => `${academicYear || ""}:${classId}:${directoryId}`;

  // 書き直しが要らなければ null を返す。
  function mergeLessonPage(store, { academicYear, classId, directoryId, url, sections }, { now = Date.now(), maxPages = MAX_PAGES } = {}) {
    if (!classId || !directoryId || !Array.isArray(sections)) return null;
    const pages = { ...(store?.version === 1 && store.pages && typeof store.pages === "object" ? store.pages : {}) };
    const key = pageKey({ academicYear, classId, directoryId });
    const previous = pages[key];
    const signature = JSON.stringify(sections);
    const changed = !previous || JSON.stringify(previous.sections) !== signature;
    const stale = !previous || now - (Date.parse(previous.capturedAt || "") || 0) >= RECHECK_MS;
    if (!changed && !stale) return null;
    const at = new Date(now).toISOString();
    pages[key] = {
      academicYear: Number(academicYear) || null,
      classId: String(classId),
      directoryId: String(directoryId),
      url: String(url || ""),
      capturedAt: at,
      changedAt: changed ? at : previous.changedAt || at,
      sections
    };
    // 多すぎるときは、読んだのが古いものから消す。
    const keys = Object.keys(pages);
    if (keys.length > maxPages) {
      keys.sort((a, b) => (Date.parse(pages[a].capturedAt || "") || 0) - (Date.parse(pages[b].capturedAt || "") || 0))
        .slice(0, keys.length - maxPages)
        .forEach((old) => { delete pages[old]; });
    }
    return { version: 1, pages };
  }

  globalThis.StudylogPageTextRules = Object.freeze({ MAX_TEXT_LENGTH, SECTIONS, STORE_KEY, MAX_PAGES, RECHECK_MS, isExtensionElement, isSaveLink, extractText, readSections, pageKey, mergeLessonPage });
})();
