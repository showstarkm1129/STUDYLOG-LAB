(() => {
  "use strict";

  // ファイルを保存する画面で共通の「保存先」の2択。配布物・クイズ・バックアップの保存で使う。
  //   Chromeのダウンロード（開くたびの既定）… 各画面が今まで通り Chrome に保存させる。
  //   保存先を指定 … 利用者が選んだフォルダーへ、この画面が File System Access API で直接書き込む。
  const Rules = globalThis.StudylogDownloadRules;

  // 選んだフォルダーの記憶。ハンドルは chrome.storage に入れられないため IndexedDB に置く。
  // 用途（key）ごとに覚える。スタログの画面と拡張機能の画面はオリジンが違うので、それぞれで記憶する。
  const FOLDER_STORE = "folder";
  const PICKER_IDS = { materials: "studylog-handouts", quiz: "studylog-quiz", backup: "studylog-backup" };

  async function folderStore(mode, run) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("studylog-save-folder", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(FOLDER_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(FOLDER_STORE, mode);
        const request = run(transaction.objectStore(FOLDER_STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  }
  const loadFolder = key => folderStore("readonly", store => store.get(key)).catch(() => null);
  const storeFolder = (key, handle) => folderStore("readwrite", store => store.put(handle, key)).catch(() => {});

  // 保存ボタンを押した直後（利用者の操作が有効なうち）に呼ぶ。許可が切れていれば Chrome が確認を出す。
  async function allowFolder(handle) {
    const options = { mode: "readwrite" };
    return await handle.queryPermission(options) === "granted" || await handle.requestPermission(options) === "granted";
  }

  // 選んだフォルダー自体が使えないときのエラー。残りの項目も保存できないので、そこで中断する。
  class FolderError extends Error {}

  const DENIED = "フォルダーへの書き込みが許可されなかったため、保存していません。もう一度保存を押すか、フォルダーを選び直してください。";

  async function fetchFile({ url, prefix, fallbackName }, signal) {
    let response;
    try { response = await fetch(url, { credentials: "include", signal }); }
    catch (error) {
      if (signal.aborted) throw error;
      throw new Error("ファイルを取得できませんでした。通信を確認するか、保存先を「Chromeのダウンロード」にして再実行してください。");
    }
    if (!response.ok) throw new Error(Rules.errorMessage([401, 403].includes(response.status) ? "SERVER_FORBIDDEN" : "SERVER_FAILED"));
    const mime = response.headers.get("Content-Type") || "";
    if (Rules.isUnexpectedHtml({ mime, fallback: fallbackName })) {
      await response.body?.cancel();
      throw new Error(Rules.HTML_ERROR);
    }
    const suggested = Rules.dispositionName(response.headers.get("Content-Disposition")) || `download${Rules.extensionForMime(mime)}`;
    const name = Rules.withPrefix(prefix, Rules.chooseName({ suggested, url: response.url || url, fallback: fallbackName }));
    return { name, body: response.body || new Blob([]).stream() };
  }

  async function nameTaken(folder, name) {
    try { await folder.getFileHandle(name); return true; }
    catch (error) {
      if (error.name === "NotFoundError") return false;
      if (error.name === "TypeMismatchError") return true; // 同じ名前のフォルダーがある。
      // .url や .lnk など、Chrome がフォルダーへの直接の書き込みを認めない名前。
      if (error.name === "TypeError") throw new Error("Chromeはこの種類のファイルをフォルダーに直接書き込めません。保存先を「Chromeのダウンロード」にしてください。");
      throw error;
    }
  }

  // 選んだフォルダーへ1件保存し、付けた名前を返す。既存のファイルは上書きせず連番にする。
  // request は { directory, filename, content }（画面で作った内容）か { directory, url, prefix, fallbackName }（取得して保存）。
  async function write(root, request, signal = new AbortController().signal) {
    const file = request.filename
      ? { name: request.filename, body: new Blob([request.content]).stream() }
      : await fetchFile(request, signal);
    try {
      let folder = root;
      for (const segment of Rules.joinPath(request.directory).split("/").filter(Boolean)) folder = await folder.getDirectoryHandle(Rules.fileSystemName(segment), { create: true });
      let name = Rules.fileSystemName(file.name);
      for (let index = 1; await nameTaken(folder, name); index++) name = Rules.fileSystemName(file.name, index);
      signal.throwIfAborted();
      const handle = await folder.getFileHandle(name, { create: true });
      try {
        await file.body.pipeTo(await handle.createWritable(), { signal });
      } catch (error) {
        // 途中で失敗・中止したときは、作りかけの空ファイルを残さない。
        await folder.removeEntry(name).catch(() => {});
        throw error;
      }
      return name;
    } catch (error) {
      file.body.cancel().catch(() => {});
      if (signal.aborted) throw error;
      if (error.name === "NotFoundError") throw new FolderError("選んだフォルダーが見つかりません。保存先を選び直してください。");
      if (error.name === "NotAllowedError" || error.name === "SecurityError") throw new FolderError("選んだフォルダーへの書き込みが許可されていません。");
      if (error.name === "QuotaExceededError") throw new FolderError("保存先の空き容量が足りません。");
      throw new Error(`保存できませんでした。${error.message}`);
    }
  }

  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const instances = new Set();
  let count = 0;

  // 保存先の欄を作る。element を画面に置いて使う。onChange は表示が変わるたび、onPick はフォルダーを選んだ後に呼ぶ。
  function create({ key, onChange = () => {}, onPick = () => {}, onError = () => {} }) {
    const canPick = typeof window.showDirectoryPicker === "function";
    const name = `studylog-destination-${key}-${++count}`;
    const element = document.createElement("div");
    element.className = "studylog-destination";
    element.setAttribute("role", "radiogroup");
    element.setAttribute("aria-label", "保存先");
    element.innerHTML = `
      <div class="studylog-destination-row"><label class="studylog-destination-option"><input type="radio" name="${name}" value="downloads" checked>${ICON}<span>Chromeのダウンロード</span></label><button type="button" data-open-settings title="Chromeの設定で、ダウンロードの保存先を変更します">変更</button></div>
      <div class="studylog-destination-row"><label class="studylog-destination-option" title="Chromeが書き込みの許可を確認することがあります。Chromeのダウンロード一覧には残りません。"><input type="radio" name="${name}" value="folder">${ICON}<span data-folder-label></span></label><button type="button" data-pick-folder></button></div>
      <small data-destination-note></small>`;
    const query = selector => element.querySelector(selector);
    let folder = null;
    let disabled = false;

    const toFolder = () => query('[value="folder"]').checked;
    const refresh = () => {
      query("[data-folder-label]").textContent = folder ? `保存先を指定：${folder.name}` : "保存先を指定";
      query("[data-folder-label]").title = folder?.name || "";
      query('[value="downloads"]').disabled = query("[data-open-settings]").disabled = disabled;
      query('[value="folder"]').disabled = query("[data-pick-folder]").disabled = disabled || !canPick;
      query("[data-pick-folder]").textContent = folder ? "選び直す" : "フォルダーを選ぶ";
      query("[data-destination-note]").textContent = canPick ? "" : "このブラウザーはフォルダーの選択に対応していません。";
    };
    const changed = () => { refresh(); onChange(); };
    const instance = {
      key,
      element,
      remember(handle) { folder = handle; changed(); }
    };

    const pick = async () => {
      let handle;
      try { handle = await window.showDirectoryPicker({ id: PICKER_IDS[key], mode: "readwrite", startIn: "documents" }); }
      catch (error) {
        if (error.name !== "AbortError") onError(`フォルダーを選べませんでした。${error.message}`);
        return;
      }
      await storeFolder(key, handle);
      query('[value="folder"]').checked = true;
      // 同じ用途の欄がほかにあれば、そちらの表示もそろえる。
      for (const other of instances) {
        if (other !== instance && !other.element.isConnected) instances.delete(other);
        else if (other.key === key) other.remember(handle);
      }
      onPick();
    };

    element.addEventListener("change", changed);
    element.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.hasAttribute("data-pick-folder")) pick().catch(error => onError(`フォルダーを選べませんでした。${error.message}`));
      else chrome.runtime.sendMessage({ type: "studylog-bridge:download-settings" })?.catch(() => {});
    });
    instances.add(instance);
    refresh();
    const ready = (canPick ? loadFolder(key) : Promise.resolve(null)).then(handle => {
      if (!folder && handle) folder = handle;
      changed();
    });

    return Object.freeze({
      element,
      ready,
      toFolder,
      folder: () => toFolder() ? folder : null,
      folderName: () => folder?.name || "",
      // 「保存先を指定」なのにフォルダーが無い。この間は保存できない。
      missing: () => toFolder() && !folder,
      setDisabled(value) { disabled = Boolean(value); refresh(); },
      // 画面を開き直したときに、既定の「Chromeのダウンロード」へ戻す。選んだフォルダーは覚えたままにする。
      reset() { query('[value="downloads"]').checked = true; changed(); },
      // 保存ボタンを押した直後に呼ぶ。Chromeのダウンロードならそのまま true。
      allow: async () => !toFolder() || (Boolean(folder) && await allowFolder(folder).catch(() => false))
    });
  }

  globalThis.StudylogSaveDestination = Object.freeze({ create, write, FolderError, DENIED });
})();
