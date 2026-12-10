(() => {
  "use strict";

  // 「保存先を指定」のフォルダーの記憶と書き込み。画面は持たない。
  // フォルダーと許可は拡張機能のオリジンにだけ置き、全画面の保存で1つを使う。
  // 拡張機能の画面はここを直接呼び、スタログの画面は background.js 経由で呼ぶ。
  const Rules = globalThis.StudylogDownloadRules;

  const STORE = "folder";
  const KEY = "shared";
  // 以前は用途ごとに覚えていた。指定し直さなくてよいように、残っていれば使う。
  const OLD_KEYS = ["materials", "backup", "quiz"];
  const MODE = { mode: "readwrite" };

  async function folderStore(mode, run) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("studylog-save-folder", 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const transaction = db.transaction(STORE, mode);
        const request = run(transaction.objectStore(STORE));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally { db.close(); }
  }

  async function load() {
    for (const key of [KEY, ...OLD_KEYS]) {
      const handle = await folderStore("readonly", store => store.get(key)).catch(() => null);
      if (handle) return handle;
    }
    return null;
  }
  // フォルダーを指定・許可したら、Agent向けの書き出しをすぐ行うよう background に知らせる。
  function folderReady() {
    try { globalThis.chrome?.runtime?.sendMessage?.({ type: "studylog-bridge:agent-export" })?.catch?.(() => {}); } catch {}
  }
  const remember = handle => folderStore("readwrite", store => store.put(handle, KEY)).then(folderReady, () => {});

  const permitted = handle => handle.queryPermission(MODE).then(state => state === "granted", () => false);
  // 拡張機能の画面で、ボタンを押した直後（利用者の操作が有効なうち）に呼ぶ。許可が切れていれば Chrome が確認を出す。
  async function request(handle) {
    if (await permitted(handle)) return true;
    const granted = await handle.requestPermission(MODE).then(state => state === "granted", () => false);
    if (granted) folderReady();
    return granted;
  }

  // 選んだフォルダー自体が使えないときのエラー。残りの項目も保存できないので、そこで中断する。
  class FolderError extends Error {}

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

  // 指定したフォルダーへ1件保存し、付けた名前を返す。既存のファイルは上書きせず連番にする。
  // item は { directory, filename, content }（画面で作った内容）か { directory, url, prefix, fallbackName }（取得して保存）。
  async function write(root, item, signal = new AbortController().signal) {
    const file = item.filename
      ? { name: item.filename, body: new Blob([item.content]).stream() }
      : await fetchFile(item, signal);
    try {
      let folder = root;
      for (const segment of Rules.joinPath(item.directory).split("/").filter(Boolean)) folder = await folder.getDirectoryHandle(Rules.fileSystemName(segment), { create: true });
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
      if (error.name === "NotFoundError") throw new FolderError("指定したフォルダーが見つかりません。保存先を選び直してください。");
      if (error.name === "NotAllowedError" || error.name === "SecurityError") throw new FolderError("指定したフォルダーへの書き込みが許可されていません。");
      if (error.name === "QuotaExceededError") throw new FolderError("保存先の空き容量が足りません。");
      throw new Error(`保存できませんでした。${error.message}`);
    }
  }

  // 決まった名前のファイルを丸ごと書き直す（Agent向けの書き出し用）。読む側が書きかけを見ないよう、閉じたときに入れ替わる。
  // 許可が無いときは確認を出さずに { ok: false } を返す。
  async function overwrite(name, content) {
    const handle = await load();
    if (!handle) return { ok: false, reason: "no-folder" };
    if (!await permitted(handle)) return { ok: false, reason: "no-permission" };
    try {
      const file = await handle.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      try { await writable.write(content); await writable.close(); }
      catch (error) { await writable.abort().catch(() => {}); throw error; }
      return { ok: true, folder: handle.name };
    } catch (error) {
      return { ok: false, reason: "write-failed", error: String(error?.message || error) };
    }
  }

  // ── スタログの画面からの依頼（background.js が受ける） ─────────
  async function status() {
    const handle = await load();
    return handle ? { name: handle.name, granted: await permitted(handle) } : { name: "", granted: false };
  }

  const running = new Map();

  // message は { requestId, item, base64? }。バイト列はメッセージで送れないため base64 で受け取る。
  async function handleWrite({ requestId, item, base64 }) {
    const controller = new AbortController();
    running.set(requestId, controller);
    try {
      const handle = await load();
      if (!handle) throw new FolderError("保存先のフォルダーが指定されていません。「設定を開く」で指定してください。");
      // ここでは許可の確認を出せない。出せるのは拡張機能の画面だけ。
      if (!await permitted(handle)) throw new FolderError("保存の許可がありません。「設定を開く」で許可してから、もう一度保存してください。");
      const content = base64 === undefined ? item.content : Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      return { ok: true, filename: await write(handle, { ...item, content }, controller.signal) };
    } catch (error) {
      return { ok: false, canceled: controller.signal.aborted, folderError: error instanceof FolderError, error: String(error?.message || error) };
    } finally { running.delete(requestId); }
  }

  const cancel = requestId => running.get(requestId)?.abort();

  globalThis.StudylogSaveFolder = Object.freeze({ load, remember, permitted, request, write, overwrite, status, handleWrite, cancel, FolderError });
})();
