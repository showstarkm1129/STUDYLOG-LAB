#!/bin/zsh
# macOS: Finder でダブルクリックすると、配布用の zip を作り、保存先を Finder で開く。
cd "$(dirname "$0")/.." || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org/ からインストールしてください。"
  read -k 1 "?何かキーを押すと閉じます…"
  exit 1
fi

if node scripts/build-dist.cjs; then
  open dist
  echo ""
  echo "完了しました。"
else
  echo ""
  echo "失敗しました。上のメッセージを確認してください。"
fi
read -k 1 "?何かキーを押すと閉じます…"
