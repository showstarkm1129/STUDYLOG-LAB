@echo off
rem Windows: エクスプローラーでダブルクリックすると、配布用の zip を作り、保存先を開く。
chcp 65001 >nul
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js が見つかりません。https://nodejs.org/ からインストールしてください。
  pause
  exit /b 1
)

node scripts\build-dist.cjs
if errorlevel 1 (
  echo.
  echo 失敗しました。上のメッセージを確認してください。
) else (
  start "" dist
  echo.
  echo 完了しました。
)
pause
