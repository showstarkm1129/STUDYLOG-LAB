const assert = require("node:assert/strict");
require("../rules/sheet-rules.js");
const { readXlsx, fromDataUrl } = require("./xlsx-read.cjs");

// 表をクリップボード用（TSV・HTMLの表）と Excel 形式（.xlsx）にする処理。
const Sheet = globalThis.StudylogSheetRules;

(async () => {
  // TSV: タブ・改行・引用符を含むセルだけ引用符で囲む。
  assert.equal(Sheet.tsvText([["a", "b\tc"], ['say "hi"', "1\n2"]]), 'a\t"b\tc"\r\n"say ""hi"""\t"1\n2"\r\n');

  // HTMLの表: 文字を逃がし、改行は <br>。数字以外は文字列として貼り付ける。
  const html = Sheet.htmlTable([["見出し", "数"], ["<b>&</b>\n次", "10"], ["1-2", ""]]);
  assert.match(html, /<th style="mso-number-format:'\\@'">見出し<\/th>/);
  assert.match(html, /<td style="mso-number-format:'\\@'">&lt;b&gt;&amp;&lt;\/b&gt;<br>次<\/td><td>10<\/td>/);
  assert.match(html, /<td style="mso-number-format:'\\@'">1-2<\/td>/, "1-2 stays text instead of a date");

  // シート名: 使えない文字を置き換え、31文字に切り、重複には番号を付ける。
  assert.deepEqual(Sheet.sheetNames(["第1回_クイズ[1]/A", "", "'x'", "Sheet", "sheet", "あ".repeat(40), "あ".repeat(40)]),
    ["第1回_クイズ_1__A", "Sheet", "x", "Sheet (2)", "sheet (3)", "あ".repeat(31), `${"あ".repeat(27)} (2)`]);
  assert.equal(Sheet.columnName(0), "A");
  assert.equal(Sheet.columnName(25), "Z");
  assert.equal(Sheet.columnName(26), "AA");
  assert.equal(Sheet.columnName(701), "ZZ");
  assert.equal(Sheet.crc32(new TextEncoder().encode("123456789")), 0xcbf43926);

  // .xlsx: 開き直すと同じ表に戻る。数字だけのセルは数値、それ以外は文字列。
  const first = [
    ["ページ", "問題", "得点", "授業日"],
    ["1", 'SQLの "SELECT" & <tag>\n2行目', "10", "2026-04-07"],
    ["2", "制御文字\u0001を除く", "", "01"],
    ["3", "😀 絵文字", "0.5", ""]
  ];
  const bytes = await Sheet.xlsx([{ name: "解答", rows: first }, { name: "解答", rows: [["a"], ["b"]] }]);
  const url = Sheet.xlsxDataUrl(bytes);
  assert.ok(url.startsWith(`data:${Sheet.XLSX_MIME};base64,`));
  const book = readXlsx(fromDataUrl(url));
  assert.deepEqual(book.names, ["解答", "解答 (2)"]);
  assert.deepEqual(book.sheets[0], first.map((row) => row.map((cell) => cell.replace("\u0001", ""))));
  assert.deepEqual(book.sheets[1], [["a"], ["b"]]);
  const xml = book.files["xl/worksheets/sheet1.xml"];
  assert.match(xml, /<c r="C2" s="1"><v>10<\/v><\/c>/, "numbers are stored as numbers");
  assert.match(xml, /<c r="D2" s="1" t="inlineStr">/, "dates stay text");
  assert.match(xml, /<c r="D3" s="1" t="inlineStr"><is><t xml:space="preserve">01<\/t>/, "leading zeros stay text");
  assert.match(xml, /<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"\/>/, "header row is frozen");
  assert.match(xml, /<autoFilter ref="A1:D4"\/>/);
  assert.match(xml, /<col min="2" max="2" width="\d+" customWidth="1"\/>/);
  assert.match(book.files["xl/workbook.xml"], /<definedName name="_xlnm._FilterDatabase" localSheetId="1" hidden="1">'解答 \(2\)'!\$A\$1:\$A\$2<\/definedName>/);

  // 長い文は列幅を60で止め、1セルの上限（32767文字）で切る。
  const long = await Sheet.xlsx([{ name: "長文", rows: [["本文"], ["あ".repeat(40000)]] }]);
  const longBook = readXlsx(Buffer.from(long));
  assert.equal(longBook.sheets[0][1][0].length, 32767);
  assert.match(longBook.files["xl/worksheets/sheet1.xml"], /width="60"/);

  // 空の表でも開けるファイルにする。
  assert.deepEqual(readXlsx(Buffer.from(await Sheet.xlsx([]))).names, ["Sheet1"]);

  console.log("sheet rules smoke: ok");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
