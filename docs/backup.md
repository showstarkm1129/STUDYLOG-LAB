# バックアップと復元

ブラウザや端末を変えるときに、拡張機能のデータを1つのJSONファイルに書き出し、移った先で読み込む機能。ダッシュボードの左メニュー下の歯車（設定）→「データ管理」にある。

## 書き出し

- 保存先は「Chromeのダウンロード」（開くたびの既定）と「保存先を指定」から選ぶ。以前の「学習データだけのJSON」の書き出しも同じ。
- `chrome.storage.local` のうち `studylog` で始まるキーを分類ごとにまとめて書き出す。
- 分類はチェックボックスで選ぶ。データがない分類は選べない。
- 「Slack・Discord の連携情報」（Webhook URL と Slack のアクセストークン）は既定で外す。選ぶと、ファイルの扱いについての警告が出る。
- 連携情報を外したときは、設定の中の送り先も空にし、Slack・Discord への通知はオフにして書き出す。Slack の Client ID は秘密ではないので残す。
- 取得の途中経過や見張りのセッションなど、一時的なキーは書き出さない（`TRANSIENT_KEYS`）。

| 分類 | 内容 |
| --- | --- |
| 学習データ | `studylogBridgeSnapshotV1`, `studylogCourseSectionsV1` |
| ダッシュボードの設定 | `studylogDashboardPreferencesV1`（連携情報を除く） |
| クイックメモ | `studylogQuickMemoV1:*` |
| 先生からの返信 | `studylogReportFeedbackV1`, `studylogReportFeedbackReadV1` |
| 出席確認の見張りの記録 | `studylogAttendanceWatchStateV1` |
| その他の機能の設定 | `studylogDownloadSettingsV1`, `studylogMsSigninV1` |
| 分類外のデータ | 上に当てはまらない `studylog*` キー（新しい機能のデータを取りこぼさないため） |
| Slack・Discord の連携情報 | 設定の `attendanceWatch` の送り先と、通知のオン・オフ |

## ファイル形式

```json
{
  "format": "studylog-backup",
  "formatVersion": 1,
  "exportedAt": "2026-11-17T00:00:00.000Z",
  "extensionVersion": "1.7.2",
  "includesSecrets": false,
  "categories": ["learning", "dashboard"],
  "data": { "learning": { "studylogBridgeSnapshotV1": {} }, "dashboard": {} }
}
```

- 自分より新しい `formatVersion` のファイルは読まない。
- 分類と合わないキーや、`studylog` で始まらないキーは読み込み時に捨てる。
- 「ダッシュボードの設定」の中に送り先が入っていても、連携情報としては扱わずに空にする。

## 復元

- ファイルを選ぶと、中に入っている分類と書き出した日時が表示される。戻す分類を選んで「置き換えて復元する」を押す。
- 選んだ分類は、今あるデータと**置き換える**（ファイルにないキーは消す）。選ばなかった分類には触れない。
- 「ダッシュボードの設定」だけを戻したときは、今のブラウザの連携情報を残す。「連携情報」だけを戻したときは、今の設定に送り先を重ねる。
- 学習データを戻したときは、取得の途中経過（`studylogBridgeAutoCollectV1`）を消す。
- 連携情報を戻すときは、ボタンを押した時点で Slack・Discord への送信権限をブラウザに求める。許可されなければ送り先だけ残して通知をオフにし、サービス連携の画面から有効にし直してもらう。
- 以前の「学習データだけのJSON」を選んだ場合は、これまでの読み込みに回す。

ルールは `rules/backup-rules.js`、画面は `dashboard.js` の「バックアップと復元」。テストは `tests/backup-rules-smoke.cjs` と `tests/backup-dashboard-smoke.cjs`。
