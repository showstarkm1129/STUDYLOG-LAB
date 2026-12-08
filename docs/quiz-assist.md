# クイズの入力補助

クイズの受験画面で、記述欄を入力しやすくし、添付したファイルを確認できるようにします。設定は不要です。

## 記述欄

- 1行の欄・テキストエリアを、問題の幅に合わせて広げます（PC表示を優先）。
  - 1行の欄: `text-small` は最大20字幅のまま1行。`text-middle`（40字幅）・`text-large`（60字幅）は折り返して表示し、長い答えも全文が見えます（下の「1行の欄の折り返し」）。
  - テキストエリア: 幅は最大60字幅。高さは入力に合わせて伸び（画面の75%まで）、右下のつまみで縦に広げられます。
- 穴埋め（`question_fill`）は文中に置いたまま、入力に合わせて幅が広がります。
- 欄の右下（小さい1行の欄は右端）に、改行を除いた文字数を「12字」のように薄い灰色で表示します。問題文の字数の指定は読みません。

## 1行の欄の折り返し

`<input type="text">` は折り返せないため、元の欄を見えないままフォームに残し、その位置に折り返す欄（`textarea.studylog-quiz-mirror`、`name` なし）を置きます。

- 入力のたびに元の欄へ値を写し、元の欄に `input` を送ります。キーを離すと `keyup`、欄を離れると `change` を元の欄に送ります。送信・自動保存・GLEXA の処理（解答時刻・英単語数）は、これまでどおり元の欄を使います。
- 1行の解答なので Enter では改行しません（IME の変換確定の Enter は止めません）。貼り付けなどで入った改行は空白にします。
- 元の欄は Tab で止まらず、元の欄にフォーカスが来たら折り返す欄に渡します。元の欄の値がほかの処理で変わったときは、`input`/`change` を受けたとき、または折り返す欄にフォーカスが来たときに読み直します。

## 添付ファイルのプレビュー

ファイル回答の欄でファイルを添付すると、ファイルのタイルの下に「プレビュー」が出ます。ボタンかタイルの画像部分を押すと開きます。

| 形式 | 表示 |
| --- | --- |
| 画像（png・jpg・gif・webp・svg など） | 画像 |
| PDF | Chrome の PDF 表示 |
| Excel（xlsx・xlsm） | シートごとの表（300行・60列まで。書式・数式・図形はなし） |
| Word（docx） | 本文の文字 |
| PowerPoint（pptx） | スライドごとの文字 |
| CSV・TSV | 表 |
| テキスト・ソースコード | そのままの文字（UTF-8、読めなければ Shift_JIS） |
| 動画・音声 | 再生 |

古い Office 形式（xls・doc・ppt）や、その他の形式はプレビューできないと表示します。

プレビューできるのは、その画面で選んだ・ドロップしたファイルだけです。ページを開き直したあとに表示される、すでにアップロード済みのファイルは対象外です（サーバーからファイルを取得しないため）。

## 仕組み

- 実装は `quiz-assist.js` と `quiz-assist.css`。`#form-answers` の中だけを対象にします。
- 記述欄は `span.studylog-quiz-field` で包みます。要素を移すだけなので、GLEXA のイベント・`name`・自動保存（`docs/quiz-autosave.md`）はそのまま動きます。
- GLEXA は問題ごとに `.area-middle { width:500px; height:6em }` を埋め込み、狭い画面では `quiz.css` が `.quiz-do .table-quiz input[type="text"] { max-width:13em }` を指定します。これらより強くするため、幅は `!important` で上書きします。
- 添付は Dropzone 4（`glexa.uploader`）です。Dropzone は隠しファイル欄 `input.dz-hidden-input` の `change` でファイルを読み、その欄を作り直すため、`document` のキャプチャで先にファイルを受け取り、`.dz-preview` の `[data-dz-name]` のファイル名で結び付けます。
- Office ファイルは zip を自前で読み（`DecompressionStream("deflate-raw")`）、XML から文字だけを取り出します。ファイルの中身は `textContent` でのみ表示し、HTML として挿入しません。
- 解答の送信・保存・ページ移動はしません。ファイルは拡張機能の保存領域に残しません。

## 調査（2026-12-02）

在籍科目のクイズ 429件のうち 223件の問題HTMLを読んで、入力欄の種類を数えました。

- `textarea.area-middle` が最多。ほかに `area-large`・`area-small`・クラスなしの textarea。
- `input[type=text]` は `text-small`（size 20）・`text-middle`（size 50）・`text-large`（size 80）・クラスなし。
- 穴埋めは `input.question_fill.form-control-fill`。
- `maxlength` の付いた欄はなく、字数の指定は問題文にだけ書かれています。`#div-text-length-{ID}` は、GLEXA の英単語数の表示（`textWordCount`、`keyup`/`change` で更新）を使う問題でだけ埋まります。
- 受験画面の一時保存タイマー（`setTemporarilyTimer`）は間隔が空（`parseInt()`）で動いていません。GLEXA が記述式の値を書き換える処理（`.val(...)`）もありません。

検証: `npm run test:quiz-assist`

- `tests/quiz-assist-browser-smoke.cjs`: 欄の大きさ・文字数・プレビュー。
- `tests/quiz-assist-extension-smoke.cjs`: 本物の Chromium に拡張機能を読み込み、折り返す欄の入力・IME・Enter・貼り付け・Tab、GLEXA のイベント、自動保存の送信内容、問題の再読み込みを確認します。`STUDYLOG_EXTENSION_ROOT=dist/studylog-bridge` で配布用フォルダも確認できます。
