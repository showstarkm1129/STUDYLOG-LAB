// 「保存先を指定」の確認で使う道具。ネイティブの選択画面は操作できないため、
// ブラウザー内の仮想フォルダー（OPFS）の「指定先」を、利用者が選んだフォルダーとして渡す。

// page.addInitScript か page.evaluate に渡す。
function stubFolderPicker() {
  window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("指定先", { create: true });
}

// 仮想フォルダーの中身を「相対パス → 内容」で返す。バイナリは base64 の data URL にする。
function readFolder(page) {
  return page.evaluate(async () => {
    const result = {};
    const walk = async (folder, prefix) => {
      for await (const [name, handle] of folder.entries()) {
        if (handle.kind === "directory") { await walk(handle, `${prefix}${name}/`); continue; }
        const file = await handle.getFile();
        result[`${prefix}${name}`] = name.endsWith(".xlsx")
          ? await new Promise((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(file); })
          // text() は先頭のBOMを落とすので、BOMを残して読む。
          : new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.arrayBuffer());
      }
    };
    await walk(await navigator.storage.getDirectory(), "");
    return result;
  });
}

// スタログの画面の保存は background.js に頼むため、その代わりを同じ処理（save-folder.js）で作る。
// page.addInitScript に渡し、テストの chrome.runtime.sendMessage から window.__folderMessage を呼ぶ。
// 実際のメッセージと同じように、内容は JSON にして渡す。
// 許可用のウィンドウは、window.__popupOpen（開いている間 true）で代わりにする。テストが閉じたり、許可を出したりする。
function stubFolderBackground() {
  window.__openedSettings = 0;
  window.__released = 0;
  window.__popupOpen = false;
  window.__folderMessage = async (message) => {
    const copy = JSON.parse(JSON.stringify(message));
    if (copy.type === "studylog-bridge:folder-status") return { ...(await window.StudylogSaveFolder.status()), pending: window.__popupOpen };
    if (copy.type === "studylog-bridge:folder-write") return window.StudylogSaveFolder.handleWrite(copy);
    if (copy.type === "studylog-bridge:folder-cancel") return window.StudylogSaveFolder.cancel(copy.requestId);
    if (copy.type === "studylog-bridge:save-settings") { window.__openedSettings += 1; window.__popupOpen = true; return { ok: true }; }
    if (copy.type === "studylog-bridge:folder-release") { window.__released += 1; window.__popupOpen = false; }
    return undefined;
  };
}

// 「保存の設定」でフォルダーを指定して、元の画面に戻ってきた状態にする。
function chooseFolder(page) {
  return page.evaluate(async () => {
    await window.StudylogSaveFolder.remember(await (await navigator.storage.getDirectory()).getDirectoryHandle("指定先", { create: true }));
    window.StudylogSaveDestination.refreshAll();
  });
}

module.exports = { stubFolderPicker, readFolder, stubFolderBackground, chooseFolder };
