// クイズ受験画面の入力補助（quiz-assist.js）の確認。
// 記述欄の大きさ・文字数表示と、添付ファイルの簡易プレビューを、本番に近いDOMとCSSで確かめる。
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
assert(manifest.content_scripts[0].js.includes("quiz-assist.js"));
assert(manifest.content_scripts[0].css.includes("quiz-assist.css"));

// 最小限の zip を作る（deflate と無圧縮の両方を使う）。
function zip(files) {
  const locals = [], centrals = [];
  let offset = 0;
  Object.entries(files).forEach(([name, text], index) => {
    const raw = Buffer.from(text, "utf8");
    const method = index % 2 ? 0 : 8;
    const data = method ? zlib.deflateRawSync(raw) : raw;
    const nameBytes = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(raw.length, 24); central.writeUInt16LE(nameBytes.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  });
  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  const count = Object.keys(files).length;
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(count, 8); end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBytes, end]);
}

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const xlsx = zip({
  "[Content_Types].xml": "<Types/>",
  "xl/workbook.xml": `<workbook ${NS}><sheets><sheet name="売上" sheetId="1" r:id="rId1"/><sheet name="メモ" sheetId="2" r:id="rId2"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  "xl/sharedStrings.xml": `<sst ${NS}><si><t>商品</t></si><si><t>数量</t></si><si><r><t>りん</t></r><r><t>ご</t></r><rPh><t>リンゴ</t></rPh></si></sst>`,
  "xl/worksheets/sheet1.xml": `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>12</v></c><c r="D3" t="inlineStr"><is><t>&lt;script&gt;x&lt;/script&gt;</t></is></c><c r="E3" t="b"><v>1</v></c></row></sheetData></worksheet>`,
  "xl/worksheets/sheet2.xml": `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>2枚目</t></is></c></row></sheetData></worksheet>`
});
const docx = zip({
  "word/document.xml": '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>はじめに</w:t></w:r></w:p><w:p><w:r><w:t>本文</w:t></w:r><w:r><w:t>の続き</w:t></w:r></w:p></w:body></w:document>'
});

const fixture = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>クイズ (1 / 1) | Quiz</title>
<link rel="stylesheet" href="/quiz-assist.css">
<style>
  /* 本番の Bootstrap / glexa.css / quiz.css に相当。拡張CSSより後に読み込まれる。 */
  body{font:14px sans-serif;margin:0;padding:20px}
  .form-control{display:block;width:100%;height:34px;padding:6px 12px;font-size:14px;border:1px solid #ccc;box-sizing:border-box}
  input.form-control,select.form-control{width:auto;height:34px;padding:2px 6px}
  textarea.form-control{height:auto}
  /* quiz.css の狭い画面向けの指定。拡張より強い詳細度を持つ。 */
  @media (max-width: 2000px){.quiz-do .table-quiz input[type="text"]{max-width:13em}}
  html body .form-control-fill{height:29px;margin-bottom:5px;display:inline-block;margin-left:2px}
  .table-quiz{width:900px}
  .dropzone{min-height:150px;border:2px dashed #ccc}
  .dz-preview{display:inline-block;width:160px;margin:8px;vertical-align:top}
</style></head><body class="quiz-do">
<div id="div-questions"><form id="form-answers" method="post" action="/lms/plugin/quiz/view/1">
  <div class="qtype-4"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>1</strong></td>
  <td class="do_table question_1" question_instance_id="11">
    <div class="div-instructions margin-bottom-md">以下のいずれかひとつを選び、150字程度（150字&plusmn;10%）で記してください。</div>
    <style>.area-small{width:200px}.area-middle{width:500px;height:6em}.area-large{width:800px}</style>
    <div><textarea class="form-control x-answer area-middle" name="answers[11]" rows="6">既存の解答</textarea><script></script><div id="div-text-length-11"></div><div class="text-right gray">( 16点 )</div></div>
  </td></tr></table></div>
  <div class="qtype-2"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>2</strong></td>
  <td class="do_table question_2" question_instance_id="12">
    <div class="div-instructions margin-bottom-md"><pre>使っていたSNSを30字以内で挙げてください</pre></div>
    <div><input type="text" class="form-control x-answer text-middle" name="answers[12]" size="50" autocomplete="off" value=""><div id="div-text-length-12"></div></div>
  </td></tr></table></div>
  <div class="qtype-2"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>3</strong></td>
  <td class="do_table question_3" question_instance_id="13">
    <div class="div-instructions margin-bottom-md">300字前後（+－20字程度）にまとめてください。</div>
    <div><textarea class="form-control x-answer area-large" name="answers[13]" rows="6"></textarea></div>
  </td></tr></table></div>
  <div class="qtype-5"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>4</strong></td>
  <td class="do_table question_4" question_instance_id="14">
    <div class="div-instructions margin-bottom-md">割合は？<br>対面<input class="question_fill form-control form-control-fill" name="answers[14][1]" value="" autocomplete="off">：オンライン<input class="question_fill form-control form-control-fill" name="answers[14][2]" value="" autocomplete="off"></div>
  </td></tr></table></div>
  <div class="qtype-10"><table class="table-quiz"><tr><td width="50" class="do_table"><strong>5</strong></td>
  <td class="do_table question_5" question_instance_id="15">
    <div class="div-instructions margin-bottom-md">作成したExcelファイルを提出しましょう</div>
    <div><div id="div-files-15" class="dropzone"></div><span class="margin-left-lg"></span><input type="hidden" class="x-answer" name="answers[15]" value="\\0"></div>
  </td></tr></table></div>
</form></div>
<script>
  // GLEXA の入力イベント（要素に直接付く）。移動後も動くことを確かめる。
  window.__changes = 0;
  document.querySelector('[name="answers[11]"]').addEventListener("change", () => window.__changes++);
  // Dropzone 4 の動きを再現する: 隠しファイル欄の change でプレビューを作り、欄を作り直す。
  function setupHiddenInput() {
    const input = document.createElement("input");
    input.type = "file"; input.className = "dz-hidden-input"; input.style.cssText = "visibility:hidden;position:absolute;top:0;left:0;height:0;width:0";
    document.body.append(input);
    input.addEventListener("change", () => {
      for (const file of input.files) {
        const preview = document.createElement("div");
        preview.className = "dz-preview dz-file-preview";
        preview.innerHTML = '<div class="dz-image"><img data-dz-thumbnail></div><div class="dz-details"><div class="dz-size"><span data-dz-size></span></div><div class="dz-filename"><span data-dz-name></span></div></div><a class="dz-remove" href="javascript:undefined;" data-dz-remove>x</a>';
        preview.querySelector("[data-dz-name]").textContent = file.name;
        preview.querySelector("[data-dz-size]").textContent = (file.size / 1024).toFixed(1) + " KB";
        document.getElementById("div-files-15").append(preview);
      }
      input.remove();
      setupHiddenInput();
    });
  }
  setupHiddenInput();
  window.__dropzoneClicks = 0;
  document.getElementById("div-files-15").addEventListener("click", () => window.__dropzoneClicks++);
</script>
<script src="/quiz-assist.js"></script>
</body></html>`;

(async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("https://portal.iwasaki.ac.jp/**", route => {
      const url = new URL(route.request().url());
      const file = path.join(root, url.pathname.slice(1));
      if (/\.(?:js|css)$/.test(url.pathname) && fs.existsSync(file)) return route.fulfill({ path: file });
      return route.fulfill({ contentType: "text/html", body: fixture });
    });
    await page.goto("https://portal.iwasaki.ac.jp/lms/plugin/quiz/view/1");
    await page.waitForSelector(".studylog-quiz-count");

    // 欄の大きさ（本番CSSの 500px / 182px 固定を上書きする）。
    const sizes = await page.evaluate(() => Object.fromEntries(["11", "12", "13"].map(id => {
      const box = document.querySelector(`[name="answers[${id}]"]`).getBoundingClientRect();
      return [id, { width: Math.round(box.width), height: Math.round(box.height) }];
    })));
    assert(sizes[11].width > 700, `textarea is wide: ${sizes[11].width}`);
    assert(sizes[11].height >= 120, `textarea is tall: ${sizes[11].height}`);
    assert(await page.locator('[name="answers[12]"] ~ .studylog-quiz-mirror').evaluate(el => el.getBoundingClientRect().width) > 400, "1行の欄（中）は広い");
    assert(sizes[13].height > sizes[11].height, "area-large is taller than area-middle");
    assert.equal(await page.locator('[name="answers[11]"]').evaluate(el => getComputedStyle(el).resize), "vertical");

    // 文字数（改行を除く）。字数の指定は読まず、色も付けない。
    const counter = id => page.locator(`[name="answers[${id}]"] ~ .studylog-quiz-count`);
    assert.equal(await counter(11).textContent(), "5字");
    await page.locator('[name="answers[11]"]').fill("あ\n".repeat(170));
    assert.equal(await counter(11).textContent(), "170字");
    assert.equal(await counter(11).getAttribute("data-state"), null);
    const grown = await page.locator('[name="answers[11]"]').evaluate(el => el.getBoundingClientRect().height);
    assert(grown > sizes[11].height, "textarea grows with its content");
    await page.locator('[name="answers[11]"]').blur();
    assert(await page.evaluate(() => window.__changes) > 0, "GLEXA の change イベントが動く");

    // 1行の欄（中）は折り返す欄で入力し、元の欄に写る。
    const mirror = page.locator('[name="answers[12]"] ~ .studylog-quiz-mirror');
    await mirror.fill("x".repeat(31));
    assert.equal(await page.locator('[name="answers[12]"]').inputValue(), "x".repeat(31));
    assert.equal(await counter(12).textContent(), "31字");
    const position = await page.evaluate(() => {
      const input = document.querySelector('[name="answers[12]"] ~ .studylog-quiz-mirror').getBoundingClientRect();
      const count = document.querySelector('[name="answers[12]"] ~ .studylog-quiz-count').getBoundingClientRect();
      return { inside: count.right <= input.right && count.left >= input.left && count.top >= input.top && count.bottom <= input.bottom, color: getComputedStyle(document.querySelector('[name="answers[13]"] ~ .studylog-quiz-count')).color };
    });
    assert(position.inside, "文字数は入力欄の中に表示する");
    assert.equal(position.color, "rgb(163, 170, 166)", "文字数は薄い灰色");

    // 穴埋めは文中のまま。文字数は出さない。
    assert.equal(await page.locator(".question_fill + .studylog-quiz-count").count(), 0);
    assert.equal(await page.locator('[name="answers[14][1]"]').evaluate(el => getComputedStyle(el).display), "inline-block");

    // 名前は送信される形のまま残る。
    assert.equal(await page.locator('form [name="answers[12]"]').count(), 1);

    // 添付ファイルのプレビュー: Excel。
    await page.locator("input.dz-hidden-input").setInputFiles({ name: "課題.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: xlsx });
    const previewButton = page.locator(".dz-preview .studylog-quiz-preview-button");
    await previewButton.waitFor();
    await previewButton.click();
    assert.equal(await page.evaluate(() => window.__dropzoneClicks), 0, "ファイル選択を開かない");
    const dialog = page.getByRole("dialog");
    await dialog.locator(".studylog-quiz-preview-table").waitFor();
    assert.equal(await dialog.locator(".studylog-quiz-preview-title").textContent(), "課題.xlsx");
    const cells = await dialog.locator("tbody tr").evaluateAll(rows => rows.map(row => [...row.cells].map(cell => cell.textContent)));
    assert.deepEqual(cells[0].slice(0, 3), ["1", "商品", "数量"]);
    assert.deepEqual(cells[1][0], "2");
    assert.deepEqual(cells[2].slice(0, 6), ["3", "りんご", "12", "", "<script>x</script>", "TRUE"], "ふりがなを除き、文字列は文字として表示する");
    assert.equal(await dialog.locator("script").count(), 0);
    await dialog.getByRole("tab", { name: "メモ" }).click();
    await dialog.locator("td", { hasText: "2枚目" }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await dialog.isVisible(), false);

    // Word と画像・テキスト。
    await page.locator("input.dz-hidden-input").setInputFiles({ name: "レポート.docx", mimeType: "application/octet-stream", buffer: docx });
    await page.locator(".dz-preview").nth(1).locator(".studylog-quiz-preview-button").click();
    await dialog.locator(".studylog-quiz-preview-doc p", { hasText: "本文の続き" }).waitFor();
    await dialog.getByRole("button", { name: "閉じる" }).click();

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await page.locator("input.dz-hidden-input").setInputFiles({ name: "図.png", mimeType: "image/png", buffer: png });
    await page.locator(".dz-preview").nth(2).locator(".dz-image").click();
    await dialog.locator("img.studylog-quiz-preview-image").waitFor();
    assert(await dialog.locator("img").evaluate(img => img.src.startsWith("blob:")));
    await page.keyboard.press("Escape");

    await page.locator("input.dz-hidden-input").setInputFiles({ name: "data.csv", mimeType: "text/csv", buffer: Buffer.from('a,"b,c"\n1,"改\n行"\n') });
    await page.locator(".dz-preview").nth(3).locator(".studylog-quiz-preview-button").click();
    await dialog.locator("td", { hasText: "b,c" }).waitFor();
    await page.keyboard.press("Escape");

    await page.locator("input.dz-hidden-input").setInputFiles({ name: "old.xls", mimeType: "application/vnd.ms-excel", buffer: Buffer.from("x") });
    await page.locator(".dz-preview").nth(4).locator(".studylog-quiz-preview-button").click();
    await dialog.locator(".studylog-quiz-preview-message", { hasText: "古い Office 形式" }).waitFor();
    await page.keyboard.press("Escape");

    assert.deepEqual(errors, []);
    console.log("quiz-assist browser smoke: ok");
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
