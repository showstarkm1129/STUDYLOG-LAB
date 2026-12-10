# AIのAgentから読む

STUDYLOG-LAB が取得したデータ（課題・先生からの返信・時間割・科目・授業回・メモなど）を、Claude Code などのAIのAgentに読ませる仕組みです。読むだけで、Agentからスタログや拡張機能を操作することはできません。

## しくみ

1. 拡張機能が、ダッシュボードの「保存の設定」で指定したフォルダーに `studylog-lab-agent-data.json` を書き出します。
   - 書き出すのは、スタログを開いて取得したあとと、手動完了・対応不要・既読・メモなどを変えたとき（数秒まとめてから1回）です。フォルダーを指定・許可した直後にも書き出します。
   - フォルダーを指定していないとき、許可が切れているときは、何も聞かずに書き出しをやめます。
   - 同じファイルを毎回書き直します（連番のファイルは増えません）。
2. `studylog-lab` コマンドがそのファイルを読み、AIに渡します。コマンドはファイルを書き換えず、どこにも送信しません。

## 入れ方

```bash
npm install -g github:showstarkm1129/STUDYLOG-LAB
```

```bash
studylog-lab setup <「保存の設定」で指定したフォルダー>
```

設定は `~/.studylog-lab/config.json` に入ります。環境変数 `STUDYLOG_LAB_FILE` でファイルを直接指定することもできます。

AIへの登録コマンドは [README](../README.md#aiのagentから読む) にあります。登録はそれぞれのAIのコマンドで行い、STUDYLOG-LAB がAIの設定ファイルを書き換えることはありません。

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
- 課題（`reports`）の各要素の `taskState`: ダッシュボードと同じ判定の状態（`pending` が未対応）と、返信とつなぐための `reportKey`

## 気をつけること

- Agentが読んだ部分は、そのAIの提供元に送られます。成績・先生のコメントも含まれます。
- データは最後にスタログを開いたときのものです。古さは `exportedAt` と各データの `collectedAt` で分かります。
- 指定したフォルダーを同期サービス（iCloud・OneDrive など）に置いている場合、このファイルも同期されます。
