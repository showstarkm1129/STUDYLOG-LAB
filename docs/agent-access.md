# AIのAgentから読む

STUDYLOG-LAB が取得したデータ（課題・先生からの返信・時間割・科目・授業回・メモなど）を、Claude Code などのAIのAgentに読ませる仕組みです。読むだけで、Agentからスタログや拡張機能を操作することはできません。

## しくみ

1. 拡張機能が、ダッシュボードの「保存の設定」で指定したフォルダーに `studylog-lab-agent-data.json` を書き出します。
   - 書き出すのは、スタログを開いて取得したあとと、手動完了・対応不要・既読・メモなどを変えたとき（数秒まとめてから1回）です。フォルダーを指定・許可した直後にも書き出します。
   - フォルダーを指定していないとき、許可が切れているときは、何も聞かずに書き出しをやめます。
   - 同じファイルを毎回書き直します（連番のファイルは増えません）。
2. `studylog-lab` コマンドがそのファイルを読み、AIに渡します。コマンドはファイルを書き換えず、どこにも送信しません。

## 入れ方

ターミナルに貼り付けて実行し、質問に答えます。

```bash
npm install -g --install-links github:showstarkm1129/STUDYLOG-LAB && studylog-lab setup
```

`--install-links` は外さないでください。npm 11 では、これが無いと消える一時フォルダーへのリンクとして入り、コマンドが動きません。

`studylog-lab setup` は次の順に進みます。

1. **AIが読みに行くフォルダー**：拡張機能の「保存の設定」で指定したフォルダーの場所を入れる（ドラッグ＆ドロップ可）。拡張機能からはフォルダーの場所を自動で伝えられないため、ここでAI側に教えます。2回目からは前回の場所を使うか聞く。まだ書き出しが無ければ、できるまで待つ（Enter で待たずに進む）。
2. **連携するAI**：Claude Code・Codex CLI・Antigravity CLI・Gemini CLI のうち、入っているものが「見つかりました」と出る。番号で選ぶと、そのAI自身の登録コマンド（例: `claude mcp add --scope user …`）を実行する。同じ名前の古い登録は置き換える。0 なら登録しない。
3. **確認**：書き出しを読めるかを確かめ、課題の件数と最後に取得した日時を出す。

AIの設定ファイルを直接書き換えることはありません。人が答えていない（標準入力が無い）ときは、どのAIにも登録しません。

設定は `~/.studylog-lab/config.json` に入ります。環境変数 `STUDYLOG_LAB_FILE` でファイルを直接指定することもできます。

対話しないで行うときは、次のようにします。

```bash
studylog-lab setup --folder <フォルダー> --ai claude,codex --no-wait
```

`--ai` に使える名前は `claude`・`codex`・`antigravity`・`gemini` です。

外すときは、AIの側で登録を消し（例: `claude mcp remove --scope user studylog-lab`）、コマンドを消します。

```bash
npm uninstall -g studylog-lab
```

## コマンド

| コマンド | 内容 |
|---|---|
| `studylog-lab` / `studylog-lab json` | 書き出したJSONをそのまま出す |
| `studylog-lab index` | 目次（インデックス）と読み方の注意だけを出す |
| `studylog-lab path` | 読んでいるファイルの場所を出す |
| `studylog-lab setup` | 対話で、読み取るフォルダーの記録とAIへの登録を行う |
| `studylog-lab mcp` | 読み取り専用の MCP サーバー（stdio） |

MCP の道具は2つです。

- `read_index`: 目次を読む。データごとの場所（path）・件数・取得日時・取得範囲・状態が分かる。
- `read_data`: path を指定して読む。配列は `where`（例 `{"taskState": "pending"}`）で絞り込み、`offset`・`limit` で区切れる。

## 書き出すもの

`chrome.storage.local` の STUDYLOG-LAB のデータを、そのままの形で入れます。次のものは入れません。

- Slack・Discord の送り先（Webhook URL）とアクセストークン
- 取得の途中経過など、一時的な状態

生データに加えて、次を付けます。

- `index.datasets`: データごとの path・件数・`status`・取得日時（`collectedAt`）・取得範囲（`coverage`）
  - `status` は `collected`（取得済み）・`empty`（取得したが0件）・`not-collected`（まだ取得していない）。
  - `not-collected` や取得範囲の外のことは、「無い」のではなく「分からない」です。
- 授業回ページの本文（`studylogLessonPagesV1`）: 教材一覧・お知らせ・授業内容の文字を、授業回ごとに保存したもの。保存リンク（配布物のファイル名）と拡張機能の表示は入りません。スタログで開いた授業回だけが入り、開き直すと新しくなります。
- 課題（`reports`）の各要素の `taskState`: ダッシュボードと同じ判定の状態（`pending` が未対応）と、返信とつなぐための `reportKey`

## 気をつけること

- Agentが読んだ部分は、そのAIの提供元に送られます。成績・先生のコメントも含まれます。
- データは最後にスタログを開いたときのものです。古さは `exportedAt` と各データの `collectedAt` で分かります。
- 指定したフォルダーを同期サービス（iCloud・OneDrive など）に置いている場合、このファイルも同期されます。
