(() => {
  "use strict";

  // スタログの画面で「保存先を指定」を使うときに開く、保存の許可用の小さなウィンドウ。
  // 許可の確認を出せるのは拡張機能のページだけなので、ここで指定と許可を行う。
  // 許可は、この拡張機能のタブを閉じると取り消されることがある。保存の画面を閉じるまでは background.js が開いたままにする。
  const Folder = globalThis.StudylogSaveFolder;
  const query = selector => document.querySelector(selector);
  const canPick = typeof window.showDirectoryPicker === "function";
  let handle = null;
  let message = "";

  // 許可が出たら、スタログの画面へ戻す。このウィンドウは許可を保つため、閉じずに後ろへ回す。
  const back = () => globalThis.chrome?.runtime?.sendMessage({ type: "studylog-bridge:folder-granted" })?.catch(() => {});

  async function render() {
    const granted = handle ? await Folder.permitted(handle) : false;
    query("[data-folder]").textContent = handle?.name || "未指定";
    query("[data-folder]").title = handle?.name || "";
    query("[data-permission]").textContent = granted ? "許可済み" : "未許可";
    query("[data-pick]").textContent = handle ? "選び直す" : "フォルダーを選ぶ";
    query("[data-pick]").disabled = !canPick;
    query("[data-allow]").disabled = !handle || granted;
    query("[data-next]").textContent = message || (!canPick ? "このブラウザーはフォルダーの選択に対応していません。"
      : !handle ? "保存先のフォルダーを選んでください。"
      : granted ? "許可済みです。スタログの画面で保存できます。保存の画面を閉じると、このウィンドウも閉じます。"
      : "「保存を許可する」を押してください。Chromeの確認で「アクセスのたびに許可する」を選ぶと、次から確認が出にくくなります。");
  }

  // 許可を出すときは、保存してあったハンドルをそのまま使う
  // （そうでないと、Chrome は「アクセスのたびに許可する」を出さない）。
  async function reload() {
    handle = await Folder.load();
    await render();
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
    await render();
    if (await Folder.permitted(handle)) back();
  }

  async function allow() {
    const ok = await Folder.request(handle);
    message = ok ? "" : "許可されませんでした。もう一度「保存を許可する」を押してください。";
    await render();
    if (ok) back();
  }

  const failed = error => { message = `操作できませんでした。${error.message}`; render().catch(() => {}); };
  query("[data-pick]").addEventListener("click", () => pick().catch(failed));
  query("[data-allow]").addEventListener("click", () => allow().catch(failed));
  query("[data-close]").addEventListener("click", () => window.close());
  window.addEventListener("focus", () => reload().catch(failed));
  reload().catch(failed);
})();
