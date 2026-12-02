// 1行の欄を折り返して表示する仕組み（quiz-assist.js）が、実際の拡張機能として安定して動くかを確かめる。
// 本物の Chromium に拡張機能を読み込み（content script は隔離された環境で動く）、GLEXA と同じ形のクイズ画面で、
//   - 入力・IME・Enter・貼り付けが元の欄（送信される欄）に正しく写るか
//   - GLEXA のイベント（解答時刻の change、英単語数の keyup、Enter の抑止）が動くか
//   - 自動保存（content.js → page-hook.js）の送信内容に入力が入り、余計な欄が入らないか
//   - 問題の再読み込み・外からの値の変更・フォーカスに追従するか
// を確認する。STUDYLOG_EXTENSION_ROOT を指定すると、配布用フォルダで同じ確認を行う。
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(process.env.STUDYLOG_EXTENSION_ROOT || path.resolve(__dirname, ".."));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-quiz-assist-"));

const questions = (suffix = "") => `<form id="form-answers" method="post" action="/lms/plugin/quiz/view/1">
  <input type="hidden" name="quiz_id" value="10"><input type="hidden" name="content_id" value="20">
  <input type="hidden" name="page_number" value="1"><input type="hidden" name="prev_page_number" value="1">
  <div class="qtype-2"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>1</strong></td>
  <td class="do_table question_1" question_instance_id="11">
    <div class="div-instructions margin-bottom-md"><pre>使っていたSNSを挙げてください${suffix}</pre></div>
    <div><input type="text" class="form-control x-answer text-middle" name="answers[11]" size="50" autocomplete="off" value="Discord">
    <script>textWordCount('[name="answers[11]"]', '#div-text-length-11');</script><div id="div-text-length-11"></div></div>
    <input type="hidden" class="input-answer-times" name="answer_times[11]" value="">
    <input type="hidden" name="question_ids[11]" value="111">
  </td></tr></table></div>
  <div class="qtype-2"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>2</strong></td>
  <td class="do_table question_2" question_instance_id="12">
    <div class="div-instructions margin-bottom-md">IPアドレスを答えてください</div>
    <div><input type="text" class="form-control x-answer text-small" name="answers[12]" size="20" autocomplete="off" value=""></div>
    <input type="hidden" name="question_ids[12]" value="112">
  </td></tr></table></div>
  <div class="qtype-2"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>3</strong></td>
  <td class="do_table question_3" question_instance_id="13">
    <div class="div-instructions margin-bottom-md">理由を書いてください</div>
    <div><input type="text" class="form-control x-answer text-large" name="answers[13]" size="80" autocomplete="off" value=""></div>
    <input type="hidden" name="question_ids[13]" value="113">
  </td></tr></table></div>
</form>`;

// HTML の中の </script> で外側の script が閉じないようにする。
const embed = html => JSON.stringify(html).replace(/<\//g, "<\\/");

const page = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>確認クイズ (1 / 1) | Quiz - 岩崎学園スタログ</title>
<style>
  body{font:14px sans-serif;margin:0;padding:20px}
  .form-control{display:block;width:100%;height:34px;padding:6px 12px;font-size:14px;border:1px solid #ccc;box-sizing:border-box}
  input.form-control{width:auto;height:34px;padding:2px 6px}
  .table-quiz{width:900px}
  @media (max-width: 2000px){.quiz-do .table-quiz input[type="text"]{max-width:13em}}
</style></head><body class="quiz-do">
<div id="div-questions"></div>
<script>
  // GLEXA の受験画面と同じ動き（jQuery の代わりに素の DOM で書いたもの）。
  window.__log = [];
  function textWordCount(target, element) {
    setTimeout(() => {
      const input = document.querySelector(target);
      const update = () => { const words = input.value.match(/\\S+/g); document.querySelector(element).textContent = "Word count: " + (words ? words.length : 0) + " word(s)"; };
      input.addEventListener("keyup", update); input.addEventListener("change", update); update();
    });
  }
  // glexa.enterKeySubmitInvalid(): input の Enter を止める（委譲）。
  document.addEventListener("keydown", e => { if (e.target.matches("input") && e.keyCode === 13) { e.preventDefault(); window.__log.push("enter-blocked"); } });
  function loadQuestions(html) {
    document.getElementById("div-questions").innerHTML = html;
    document.querySelectorAll("#div-questions script").forEach(old => { const s = document.createElement("script"); s.textContent = old.textContent; old.replaceWith(s); });
    // $('.x-answer').on('change', ...) で解答時刻を記録する。
    document.querySelectorAll(".x-answer").forEach(el => el.addEventListener("change", function () {
      window.__log.push("change:" + this.name);
      const time = this.closest(".do_table").querySelector(".input-answer-times");
      if (time) time.value = "T" + Date.now();
    }));
    document.getElementById("form-answers").addEventListener("submit", e => { e.preventDefault(); window.__log.push("submit"); });
  }
  loadQuestions(${embed(questions())});
  window.__reload = () => loadQuestions(${embed(questions("（再読み込み）"))});
</script>
</body></html>`;

(async () => {
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium", headless: true, viewport: { width: 1280, height: 900 },
    args: [`--disable-extensions-except=${root}`, `--load-extension=${root}`]
  });
  const saves = [];
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: "https://portal.iwasaki.ac.jp" });
    await context.route("https://portal.iwasaki.ac.jp/**", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "POST" && url.pathname === "/lms/") {
        saves.push(new URLSearchParams(request.postData() || ""));
        return route.fulfill({ contentType: "application/json", body: "{}" });
      }
      if (request.method() === "POST") return route.fulfill({ contentType: "text/html", body: "<p>ok</p>" });
      if (url.pathname.startsWith("/lms/plugin/quiz/view/")) return route.fulfill({ contentType: "text/html", body: page });
      return route.fulfill({ status: 404, body: "" });
    });
    const tab = await context.newPage();
    const errors = [];
    tab.on("pageerror", error => errors.push(error.message));
    await tab.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/1");



    await tab.waitForSelector(".studylog-quiz-mirror");

    const real = name => tab.locator(`[name="answers[${name}]"]`);
    const mirrorOf = name => tab.locator(`[name="answers[${name}]"] ~ .studylog-quiz-mirror`);
    const valueOf = name => real(name).evaluate(el => el.value);

    // 中・大は折り返す欄に置き換わり、小はそのまま。
    assert.equal(await tab.locator(".studylog-quiz-mirror").count(), 2);
    assert.equal(await mirrorOf(12).count(), 0, "text-small は1行のまま");
    assert.equal(await real(12).isVisible(), true);
    assert.equal(await mirrorOf(11).inputValue(), "Discord", "既存の解答を表示する");
    const hidden = await real(11).evaluate(el => ({ width: el.getBoundingClientRect().width, opacity: getComputedStyle(el).opacity, tab: el.tabIndex, inForm: !!el.closest("form") }));
    assert(hidden.width <= 1 && hidden.opacity === "0" && hidden.tab === -1 && hidden.inForm, "元の欄は見えないままフォームに残る");
    assert(await mirrorOf(11).evaluate(el => el.getBoundingClientRect().width) > 400, "狭い画面向けの 13em 制限を受けない");

    // 長い入力は折り返して全文が見え、元の欄にそのまま写る。
    await mirrorOf(11).click();
    await tab.keyboard.press("End");
    const oneLine = await mirrorOf(11).evaluate(el => el.getBoundingClientRect().height);
    const long = "、LINE、Instagram、X（旧Twitter）、TikTok、YouTube、Zoom、Microsoft Teams、Google Meet、Slack、Discord、Facebook、Skype";
    await tab.keyboard.type(long);
    assert.equal(await valueOf(11), `Discord${long}`);
    const wrapped = await mirrorOf(11).evaluate(el => ({ height: el.getBoundingClientRect().height, scrollLeft: el.scrollLeft, overflowY: el.scrollHeight > el.clientHeight + 1 }));
    assert(wrapped.height > oneLine * 1.5, `折り返して高さが伸びる: ${oneLine} → ${wrapped.height}`);
    assert.equal(wrapped.scrollLeft, 0, "横にスクロールしない");
    assert.equal(wrapped.overflowY, false, "全文が見える");
    assert.equal(await tab.locator(".studylog-quiz-field--mirror .studylog-quiz-count").first().textContent(), `${[...`Discord${long}`].length}字`);
    assert.match(await tab.locator("#div-text-length-11").textContent(), /Word count: 3\b/, "GLEXA の keyup 処理が元の欄で動く（Microsoft Teams・Google Meet の空白で3語）");

    // Enter は改行も送信もしない。
    const before = await valueOf(11);
    await tab.keyboard.press("Enter");
    assert.equal(await mirrorOf(11).inputValue(), before, "Enter で改行しない");
    assert.equal(await valueOf(11), before);
    assert(!(await tab.evaluate(() => window.__log)).includes("submit"), "Enter で送信しない");

    // IME（変換中の文字 → 確定）。変換中の Enter は止めない。
    const cdp = await context.newCDPSession(tab);
    await cdp.send("Input.imeSetComposition", { text: "にほんご", selectionStart: 4, selectionEnd: 4 });
    const composingDefault = await mirrorOf(11).evaluate(el => {
      const event = new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: true, bubbles: true, cancelable: true });
      el.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(composingDefault, false, "変換確定の Enter は止めない");
    await cdp.send("Input.insertText", { text: "日本語" });
    assert.equal(await valueOf(11), `${before}日本語`, "確定した文字が元の欄に入る");
    assert.equal(await mirrorOf(11).inputValue(), `${before}日本語`);

    // 改行を含む貼り付けは空白にする。
    await tab.evaluate(() => navigator.clipboard.writeText("一行目\n二行目\r\n三行目"));
    await tab.keyboard.press(process.platform === "darwin" ? "Meta+V" : "Control+V");
    assert.equal(await valueOf(11), `${before}日本語一行目 二行目 三行目`);
    assert(!(await mirrorOf(11).inputValue()).includes("\n"));

    // 欄を離れると、元の欄に change が届き、解答時刻と自動保存が動く。
    await tab.keyboard.press("Tab");
    await tab.waitForFunction(() => window.__log.includes("change:answers[11]"));
    assert.match(await tab.locator('[name="answer_times[11]"]').inputValue(), /^T\d+/, "解答時刻が記録される");

    for (let i = 0; i < 40 && !saves.some(body => body.get("action") === "plugin_quiz_student_page_view_accept"); i++) await tab.waitForTimeout(100);
    const save = saves.find(body => body.get("action") === "plugin_quiz_student_page_view_accept");
    assert(save, "自動保存が送られる");
    assert.equal(save.get("answers[11]"), `${before}日本語一行目 二行目 三行目`, "自動保存に入力が入る");
    assert.deepEqual([...save.keys()].filter(key => key.startsWith("answers[")).sort(), ["answers[11]", "answers[12]", "answers[13]"], "折り返す欄は送信されない");
    // Tab で次の欄（text-small）に移る。元の欄は飛ばす。
    assert.equal(await tab.evaluate(() => document.activeElement.name), "answers[12]");

    // 外から元の欄が変わったときは表示も変わる。元の欄にフォーカスが来たら表示側へ渡す。
    await real(13).evaluate(el => { el.value = "外から入れた値"; el.dispatchEvent(new Event("change", { bubbles: true })); });
    assert.equal(await mirrorOf(13).inputValue(), "外から入れた値");
    await real(13).evaluate(el => { el.value = "イベントなしで変更"; });
    await real(13).evaluate(el => el.focus());
    assert.equal(await tab.evaluate(() => document.activeElement.classList.contains("studylog-quiz-mirror")), true);
    assert.equal(await mirrorOf(13).inputValue(), "イベントなしで変更", "フォーカス時に元の欄から読み直す");

    // 問題の再読み込み（ページ切り替え）で作り直し、重複しない。
    await tab.evaluate(() => window.__reload());
    await tab.waitForFunction(() => document.querySelectorAll(".studylog-quiz-mirror").length === 2 && document.querySelector("pre").textContent.includes("再読み込み"));
    assert.equal(await tab.locator(".studylog-quiz-field").count(), 3);
    assert.equal(await mirrorOf(11).inputValue(), "Discord");

    assert.deepEqual(errors, []);
    console.log("quiz-assist extension smoke: ok");
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
