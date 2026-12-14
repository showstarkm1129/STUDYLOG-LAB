const assert = require("node:assert/strict");
require("../rules/quiz-import-rules.js");
const R = globalThis.StudylogQuizImportRules;

// 1. デコード（UTF-8 BOM と Shift_JIS）
assert.equal(R.decodeText(Buffer.from("\ufeffページ,番号\n1,テスト", "utf8")), "ページ,番号\n1,テスト");
// Shift_JIS「解答」= 0x89 0xf0 0x93 0x9a
assert.equal(R.decodeText(Uint8Array.from([0x89, 0xf0, 0x93, 0x9a])), "解答");

// 2. パース（CSV / TSV / Markdown表 / 1列）
const csv = 'ページ,番号,問題文,回答群,記述した解答\n1,1,"Q2. 今日の目標は？\n補足",記述式,"達成した\n""次回""も進める"\n';
const parsedCsv = R.parseDelimited(csv, ",");
assert.equal(parsedCsv.length, 2);
assert.equal(parsedCsv[1][2], "Q2. 今日の目標は？\n補足");
assert.equal(parsedCsv[1][4], '達成した\n"次回"も進める');

const tsv = "番号\t答え\n1\t東京\n2\t大阪\n";
assert.deepEqual(R.parsePastedText(tsv), { format: "tsv", rows: [["番号", "答え"], ["1", "東京"], ["2", "大阪"]] });

const md = "| 問題 | 解答 |\n| --- | --- |\n| Q1 | 1行目<br>2行目 |\n| Q2 | B |\n";
assert.deepEqual(R.parsePastedText(md), { format: "markdown", rows: [["問題", "解答"], ["Q1", "1行目\n2行目"], ["Q2", "B"]] });

const lines = "Hello, world\nSecond line\n";
assert.deepEqual(R.parsePastedText(lines), { format: "lines", rows: [["Hello, world"], ["Second line"]] });

// 3. 表の構造分析と自動推測
const exportTable = R.analyzeTable([
  ["ページ", "番号", "問題文", "回答群", "記述した解答"],
  ["1", "1", "Q2. 目標は？", "記述式", "達成した"],
  ["2", "1", "選択問題", "A. Alpha\nB. Beta", "B"]
]);
assert.equal(exportTable.hasHeader, true);
assert.equal(exportTable.pageCol, 0);
assert.equal(exportTable.numberCol, 1);
assert.equal(exportTable.questionCol, 2);
assert.equal(exportTable.answerCol, 4);

const twoColNoHeader = R.analyzeTable([
  ["1", "答えA"],
  ["2", "答えB"]
]);
assert.equal(twoColNoHeader.hasHeader, false);
assert.equal(twoColNoHeader.numberCol, 0);
assert.equal(twoColNoHeader.answerCol, 1);

const oneCol = R.analyzeTable([["答え1"], ["答え2"]]);
assert.equal(oneCol.hasHeader, false);
assert.equal(oneCol.answerCol, 0);

// 4. 問題マッチング（問題文・番号・順番）
const questions = [
  {
    key: "1::q1",
    page: "1",
    number: "1",
    instruction: "Q2. 【振り返り】今日の目標は達成できた？",
    fullText: "共通説明\n\nQ2. 【振り返り】今日の目標は達成できた？",
    kind: "written",
    controlTypes: ["textarea"],
    hasFile: false,
    hasExisting: false
  },
  {
    key: "1::q2",
    page: "1",
    number: "2",
    instruction: "Q3. 使っていたSNSを挙げてください",
    fullText: "Q3. 使っていたSNSを挙げてください",
    kind: "written",
    controlTypes: ["text"],
    hasFile: false,
    hasExisting: true
  },
  {
    key: "1::q3",
    page: "1",
    number: "3",
    instruction: "割合は？",
    fullText: "割合は？",
    kind: "written",
    controlTypes: ["fill", "fill"],
    hasFile: false,
    hasExisting: false
  },
  {
    key: "2::q1",
    page: "2",
    number: "1",
    instruction: "好きな色を選んでください",
    fullText: "好きな色を選んでください",
    kind: "choice",
    multiple: false,
    choices: [
      { index: 0, value: "v1", label: "A. 赤" },
      { index: 1, value: "v2", label: "B. 青" }
    ],
    hasFile: false,
    hasExisting: false
  },
  {
    key: "2::q2",
    page: "2",
    number: "2",
    instruction: "複数選んでください",
    fullText: "複数選んでください",
    kind: "choice",
    multiple: true,
    choices: [
      { index: 0, value: "c1", label: "1. Linux" },
      { index: 1, value: "c2", label: "2. Windows" },
      { index: 2, value: "c3", label: "3. macOS" }
    ],
    hasFile: false,
    hasExisting: false
  },
  {
    key: "2::q3",
    page: "2",
    number: "3",
    instruction: "都道府県を選んでください",
    fullText: "都道府県を選んでください",
    kind: "select",
    selectGroups: [[
      { index: 0, value: "13", label: "東京都" },
      { index: 1, value: "27", label: "大阪府" }
    ]],
    hasFile: false,
    hasExisting: false
  },
  {
    key: "2::q4",
    page: "2",
    number: "4",
    instruction: "ファイルを提出してください",
    fullText: "ファイルを提出してください",
    kind: "file",
    hasFile: true,
    hasExisting: false
  }
];

const altFileTable = R.analyzeTable([
  ["問題", "回答"],
  ["今日の目標は達成できた？", "1行目\n2行目"],
  ["使っていたSNSを挙げてください", "Slack\nDiscord"],
  ["割合は？", "50\n50"],
  ["好きな色を選んでください", "B"],
  ["複数選んでください", "Linux\n3"],
  ["都道府県を選んでください", "2"],
  ["存在しない問題", "余り答え"]
]);
const matched = R.matchQuestions(questions, altFileTable);
assert.equal(matched.resolvedMode, "question");
assert.deepEqual(matched.assignments[0].resolution.values, ["1行目\n2行目"]);
assert.deepEqual(matched.assignments[1].resolution.values, ["Slack Discord"], "1行欄では改行がスペースに整う");
assert.deepEqual(matched.assignments[2].resolution.values, ["50", "50"]);
assert.deepEqual(matched.assignments[3].resolution.selectedIndices, [1], "B で B. 青 に一致");
assert.deepEqual(matched.assignments[4].resolution.selectedIndices, [0, 2], "本文と番号の混在でも複数一致");
assert.deepEqual(matched.assignments[5].resolution.selectedIndices, [1], "番号 2 で 大阪府 に一致");
assert.equal(matched.assignments[6].resolution.status, "unsupported-file");
assert.equal(matched.unmatchedRows.length, 1);
assert.equal(matched.unmatchedRows[0].answerPreview, "余り答え");

// 既存入力を残すオプション
const keepExisting = R.matchQuestions(questions, altFileTable, { overwriteExisting: false });
assert.equal(keepExisting.assignments[1].checked, false);
assert.equal(keepExisting.assignments[1].resolution.status, "kept-existing");

// Q番号が先頭にある場合でも番号照合が動くこと
const numberTable = R.analyzeTable([
  ["ページ", "番号", "答え"],
  ["1", "Q2", "目標達成"],
  ["1", "Q3", "Teams"],
  ["2", "1", "赤"]
]);
const matchedByNum = R.matchQuestions(questions, numberTable);
assert.equal(matchedByNum.resolvedMode, "number");
assert.deepEqual(matchedByNum.assignments[0].resolution.values, ["目標達成"]);
assert.deepEqual(matchedByNum.assignments[1].resolution.values, ["Teams"]);
assert.deepEqual(matchedByNum.assignments[3].resolution.selectedIndices, [0]);

// 不一致の選択肢
const badChoice = R.resolveAnswer(questions[3], "黄色");
assert.equal(badChoice.status, "unmatched-choice");

console.log("quiz import rules smoke test: ok");
