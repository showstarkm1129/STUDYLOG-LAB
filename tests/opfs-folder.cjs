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

module.exports = { stubFolderPicker, readFolder };
