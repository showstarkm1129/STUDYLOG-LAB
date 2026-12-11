(() => {
  "use strict";

  // ダッシュボードの「保存の設定」。「保存先を指定」で使うフォルダーを決め、書き込みの許可を出す。
  // 許可の確認を出せるのは拡張機能の画面だけで、ここで出した許可はスタログの画面の保存にも使われる。
  const Folder = globalThis.StudylogSaveFolder;
  const dialog = document.querySelector("#save-settings-dialog");
  const query = selector => dialog.querySelector(selector);
  const canPick = typeof window.showDirectoryPicker === "function";
  let handle = null;
  let message = "";

  async function render() {
    const granted = handle ? await Folder.permitted(handle) : false;
    query("[data-save-folder]").textContent = handle?.name || "未指定";
    query("[data-save-folder]").title = handle?.name || "";
    query("[data-save-permission]").textContent = granted ? "許可済み" : "未許可";
    query("[data-save-pick]").textContent = handle ? "選び直す" : "フォルダーを選ぶ";
    query("[data-save-pick]").disabled = !canPick;
    query("[data-save-allow]").disabled = !handle || granted;
    query("[data-save-next]").textContent = message || (!canPick ? "このブラウザーはフォルダーの選択に対応していません。"
      : !handle ? "まず「フォルダーを選ぶ」を押してください。"
      : granted ? "今は保存できます。次に開いたとき「未許可」なら、手順の3を行ってください。"
      : "「保存を許可する」を押し、「アクセスのたびに許可する」を選んでください。");
  }

  // 覚えているフォルダーを読み直す。許可を出すときは、ここで読んだハンドルをそのまま使う
  // （保存してあったハンドルへの確認でないと、Chrome は「アクセスのたびに許可する」を出さない）。
  async function reload() {
    handle = await Folder.load();
    await render();
  }

  async function open() {
    message = "";
    await reload();
    if (!dialog.open) dialog.showModal();
  }

  async function pick() {
    let picked;
    try { picked = await window.showDirectoryPicker({ id: "studylog-save", mode: "readwrite", startIn: "documents" }); }
    catch (error) {
      if (error.name !== "AbortError") message = `フォルダーを選べませんでした。${error.message}`;
      return render();
    }
    await Folder.remember(picked);
    handle = picked;
    message = "";
    globalThis.StudylogSaveDestination.refreshAll();
    await render();
  }

  async function allow() {
    message = await Folder.request(handle) ? "" : "許可されませんでした。もう一度「保存を許可する」を押してください。";
    globalThis.StudylogSaveDestination.refreshAll();
    await render();
  }

  const failed = error => { message = `操作できませんでした。${error.message}`; render().catch(() => {}); };
  document.querySelector("#open-save-settings-dialog").addEventListener("click", () => open().catch(failed));
  query("[data-save-pick]").addEventListener("click", () => pick().catch(failed));
  query("[data-save-allow]").addEventListener("click", () => allow().catch(failed));
  window.addEventListener("focus", () => { if (dialog.open) reload().catch(failed); });
  // 以前の版の background.js は、許可のために dashboard.html?settings=save を開く。
  // 拡張機能を読み込み直すまでは古い background.js が動き続けるため、その場合も「保存の設定」を開く。
  if (new URLSearchParams(location.search).get("settings") === "save") open().catch(failed);
})();
