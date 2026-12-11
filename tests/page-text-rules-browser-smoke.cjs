const fs = require("node:fs");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

// 授業回ページの本文の取り出しを、実際のブラウザの DOM で確かめる。
// 教材一覧の形は、スタログの授業回ページ（太字の見出し・改行・ファイルのリンク・課題の行・外部リンク）に合わせる。
const contents = `
  <div class="panel studylog-course-panel" data-collapsed="true"><div class="panel-heading"><i class="mark"></i>第14回 - 教材一覧<button class="studylog-course-section-toggle">▾ 折りたたむ</button><button class="studylog-memo-button studylog-memo-lesson"><svg></svg></button></div>
  <div class="panel-body" id="studylog-div-class-contents-body" style="">
    <button class="studylog-download-button" type="button">この回の配布物を一括保存</button>
    <table class="table"><tbody>
      <tr><td><img src="/img/pen.png" alt="お知らせ"></td><td>
        <b>★学生用★</b><br><br>マイナビ課題解決プロジェクト出題テーマ<br>
        <a href="https://job.mynavi.jp/start/project/theme_2026-2-2/" target="_blank">https://job.mynavi.jp/start/project/theme_2026-2-2/</a><br>
        <a href="/lms/file/101/"><img src="/img/pdf.png">課題解決プロジェクト_セコム編_第14回.pdf.</a>
      </td></tr>
      <tr><td><img src="/img/pen.png"></td><td>
        <b>★企画書ひな形＆企画書AI見本★</b><br>企画書ひな形の使用は自由です。<br>PowerPoint、Googleスライド、Canva等チームに合わせて作成を進めてください。<br><br>
        見本はAIが作成した架空の企画書です。<br>審査項目に対するアプローチ方法、企画書のイメージ等は参考にして構いませんが、丸写しすることのないようにしてください。<br>
        <a href="/lms/file/102/" download="ひな形.pptx">課題解決プロジェクト_セコム編_企画書ひな形_A4.pptx</a><br>
        <a href="/lms/file/103/">課題解決プロジェクト_セコム編_企画書見本_A4.pdf</a>
      </td></tr>
      <tr><td><img src="/img/report.png"></td><td><a href="/lms/plugin/report/view/5/">課題解決プロジェクト_課題14</a>
        <div><span class="label">完了</span></div></td><td><div class="progress">100%</div></td></tr>
      <tr><td></td><td>【IT系】<br>&lt;セコム（株）&gt;<br>◆現場社員と話せる！<a href="https://job.mynavi.jp/28/pc/x?optNo=g67tY">開発コース座談会</a>（１日）
        <div style="display:none">隠れた文</div><span class="studylog-memo-button">メモ</span></td></tr>
    </tbody></table>
    <pre>  1行目
  2行目</pre>
  </div></div>`;
const html = `<!doctype html><meta charset="utf-8"><body>
  <div id="div-class-news"><div class="panel studylog-course-panel"><div class="panel-heading">お知らせ</div><div class="panel-body" id="studylog-div-class-news-body">12/17 は休講です。<br>課題の締切は 1/7 です。</div></div></div>
  <div id="div-class-syllabuses"><div class="panel"><div class="panel-heading">第14回 - 授業内容</div><div class="panel-body"></div></div></div>
  <div id="div-class-contents" directory_id="153362">${contents}</div>
  <aside id="studylog-course-room-banner">101教室</aside>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route("http://portal.test/**", (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://portal.test/lms/class/10/153362/");
    await page.addScriptTag({ content: fs.readFileSync("rules/page-text-rules.js", "utf8") });
    const sections = await page.evaluate(() => StudylogPageTextRules.readSections(document, { origin: location.origin }));
    const byId = Object.fromEntries(sections.map((section) => [section.id, section]));
    assert.deepEqual(sections.map((section) => section.id), ["contents", "news", "syllabus"]);

    const text = byId.contents.text;
    assert.equal(byId.contents.heading, "第14回 - 教材一覧", "the heading has no extension toggle");
    assert.ok(text.includes([
      "★企画書ひな形＆企画書AI見本★",
      "企画書ひな形の使用は自由です。",
      "PowerPoint、Googleスライド、Canva等チームに合わせて作成を進めてください。",
      "",
      "見本はAIが作成した架空の企画書です。",
      "審査項目に対するアプローチ方法、企画書のイメージ等は参考にして構いませんが、丸写しすることのないようにしてください。"
    ].join("\n")), `the pasted example appears as it is:\n${text}`);
    assert.ok(text.startsWith("★学生用★\n\nマイナビ課題解決プロジェクト出題テーマ\nhttps://job.mynavi.jp/start/project/theme_2026-2-2/"), text);
    for (const saveLink of ["第14回.pdf", "企画書ひな形_A4.pptx", "企画書見本_A4.pdf"]) assert.ok(!text.includes(saveLink), `save link ${saveLink} is left out`);
    for (const own of ["一括保存", "折りたたむ", "メモ", "101教室"]) assert.ok(!text.includes(own), `extension text ${own} is left out`);
    assert.ok(text.includes("課題解決プロジェクト_課題14"), "links that are not downloads stay");
    assert.ok(text.includes("完了") && text.includes("100%"));
    assert.ok(text.includes("◆現場社員と話せる！開発コース座談会 (https://job.mynavi.jp/28/pc/x?optNo=g67tY)（１日）"), "an external link keeps its address");
    assert.ok(!text.includes("隠れた文"), "hidden text is left out");
    assert.ok(!text.includes("お知らせ"), "image alt text is left out");
    assert.ok(text.endsWith("  1行目\n  2行目".trim()) || text.includes("1行目\n2行目"), "pre keeps its lines");
    assert.ok(!/\n\n\n/.test(text), "no more than one blank line");

    assert.equal(byId.news.text, "12/17 は休講です。\n課題の締切は 1/7 です。");
    assert.equal(byId.syllabus.heading, "第14回 - 授業内容");
    assert.equal(byId.syllabus.text, "", "an empty section is kept with empty text");

    // 長すぎる本文は切る。
    const long = await page.evaluate(() => {
      const div = document.createElement("div");
      div.textContent = "あ".repeat(StudylogPageTextRules.MAX_TEXT_LENGTH + 10);
      return StudylogPageTextRules.extractText(div);
    });
    assert.ok(long.endsWith("…（長いため以降を省きました）"));
    // 授業回ごとの保存：初回・同じ本文（1時間以内）・本文の変更・1時間後・上限。
    const merged = await page.evaluate(() => {
      const R = StudylogPageTextRules;
      const t0 = Date.parse("2026-12-11T00:00:00Z");
      const entry = (text, directoryId = "1") => ({ academicYear: 2026, classId: "10", directoryId, url: "/lms/class/10/1/", sections: [{ id: "contents", label: "教材一覧", heading: "第1回", text }] });
      const first = R.mergeLessonPage(undefined, entry("A"), { now: t0 });
      const same = R.mergeLessonPage(first, entry("A"), { now: t0 + 60000 });
      const changed = R.mergeLessonPage(first, entry("B"), { now: t0 + 120000 });
      const later = R.mergeLessonPage(changed, entry("B"), { now: t0 + 120000 + R.RECHECK_MS });
      let capped = undefined;
      for (let i = 0; i < 5; i++) capped = R.mergeLessonPage(capped, entry("x", String(i)), { now: t0 + i, maxPages: 3 });
      return { first, same, changed, later, capped, noIds: R.mergeLessonPage(undefined, { sections: [] }) };
    });
    assert.equal(merged.first.pages["2026:10:1"].sections[0].text, "A");
    assert.equal(merged.same, null, "same text within an hour is not rewritten");
    assert.equal(merged.changed.pages["2026:10:1"].changedAt, "2026-12-11T00:02:00.000Z");
    assert.equal(merged.later.pages["2026:10:1"].changedAt, "2026-12-11T00:02:00.000Z", "a recheck keeps changedAt");
    assert.notEqual(merged.later.pages["2026:10:1"].capturedAt, merged.changed.pages["2026:10:1"].capturedAt);
    assert.deepEqual(Object.keys(merged.capped.pages).sort(), ["2026:10:2", "2026:10:3", "2026:10:4"], "the oldest pages go first");
    assert.equal(merged.noIds, null);
    // 拡張機能が印を付けたスタログの要素は残し、拡張機能が足した要素だけを外す。
    const marks = await page.evaluate(() => {
      const make = (html) => { const div = document.createElement("div"); div.innerHTML = html; return StudylogPageTextRules.isExtensionElement(div.firstElementChild); };
      return {
        decoratedPanel: make('<div class="panel studylog-course-panel"></div>'),
        decoratedBody: make('<div class="panel-body" id="studylog-div-class-contents-body"></div>'),
        addedButton: make('<button class="studylog-download-button studylog-download-directory"></button>'),
        addedBanner: make('<aside id="studylog-course-room-banner"></aside>'),
        plain: make('<div></div>')
      };
    });
    assert.deepEqual(marks, { decoratedPanel: false, decoratedBody: false, addedButton: true, addedBanner: true, plain: false });
    console.log("page text rules browser smoke test: ok");
  } finally {
    await browser.close();
  }
})().catch((error) => { console.error(error); process.exit(1); });
