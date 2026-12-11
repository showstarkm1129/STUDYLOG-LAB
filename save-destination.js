(() => {
  "use strict";

  // ファイルを保存する画面で共通の「保存先」の2択。配布物・クイズ・バックアップの保存で使う。
  //   Chromeのダウンロード（開くたびの既定）… 各画面が今まで通り Chrome に保存させる。
  //   保存先を指定 … ダッシュボードの「保存の設定」と共通のフォルダーへ書き込む（save-folder.js）。
  // スタログの画面にはフォルダーを持たせない。選択と許可は拡張機能の画面で行い、書き込みは background.js に頼む。
  const Folder = globalThis.StudylogSaveFolder;
  const REMOTE = location.hostname === "portal.iwasaki.ac.jp";
  // 以前の版がスタログのサイトの保存領域に残したフォルダーは消す。
  if (REMOTE) {
    try { indexedDB.deleteDatabase("studylog-save-folder"); } catch { /* 消せなくても保存には影響しない。 */ }
  }

  const DENIED = REMOTE ? "保存の許可がないため、保存していません。もう一度保存を押すと、許可用のウィンドウが開きます。"
    : "フォルダーへの書き込みが許可されなかったため、保存していません。もう一度保存を押すか、フォルダーを選び直してください。";

  const send = message => chrome.runtime.sendMessage(message);

  // 指定したフォルダーへ1件保存する。スタログの画面では background.js が書き込む。
  async function write(folder, item, signal = new AbortController().signal) {
    if (!folder.remote) return Folder.write(folder, item, signal);
    signal.throwIfAborted();
    const requestId = crypto.randomUUID();
    const binary = item.content instanceof Uint8Array;
    let base64;
    if (binary) {
      let text = "";
      for (let index = 0; index < item.content.length; index += 0x8000) text += String.fromCharCode(...item.content.subarray(index, index + 0x8000));
      base64 = btoa(text);
    }
    const cancel = () => send({ type: "studylog-bridge:folder-cancel", requestId }).catch(() => {});
    signal.addEventListener("abort", cancel);
    try {
      const result = await send({ type: "studylog-bridge:folder-write", requestId, item: binary ? { ...item, content: undefined } : item, base64 });
      if (!result) throw new Error("拡張機能が応答しません。ページを再読み込みしてください。");
      if (result.ok) return result.filename;
      if (result.canceled) signal.throwIfAborted();
      throw result.folderError ? new Folder.FolderError(result.error) : new Error(result.error);
    } finally { signal.removeEventListener("abort", cancel); }
  }

  const ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const instances = new Set();
  let count = 0;
  let watching = false;

  // 別のタブの「保存の設定」で指定や許可をして戻ってきたときに、表示を合わせる。
  function refreshAll() {
    for (const instance of instances) {
      if (instance.element.isConnected) instance.sync().catch(() => {});
      else instances.delete(instance);
    }
  }

  // 保存先の欄を作る。element を画面に置いて使う。onChange は表示が変わるたび、onPick はフォルダーを選んだ後に呼ぶ。
  function create({ onChange = () => {}, onPick = () => {}, onError = () => {} } = {}) {
    const canPick = REMOTE || typeof window.showDirectoryPicker === "function";
    const name = `studylog-destination-${++count}`;
    const element = document.createElement("div");
    element.className = "studylog-destination";
    element.setAttribute("role", "radiogroup");
    element.setAttribute("aria-label", "保存先");
    element.innerHTML = `
      <div class="studylog-destination-row"><label class="studylog-destination-option"><input type="radio" name="${name}" value="downloads" checked>${ICON}<span>Chromeのダウンロード</span></label><button type="button" data-open-settings title="Chromeの設定で、ダウンロードの保存先を変更します">変更</button></div>
      <div class="studylog-destination-row"><label class="studylog-destination-option" title="指定したフォルダーに保存したファイルは、Chromeのダウンロード一覧に残りません。"><input type="radio" name="${name}" value="folder">${ICON}<span data-folder-label></span></label><button type="button" data-pick-folder></button></div>
      <small data-destination-note></small>`;
    const query = selector => element.querySelector(selector);
    // folder は拡張機能の画面ではハンドル、スタログの画面では名前だけを持つ { remote: true, name }。
    let folder = null;
    let granted = false;
    let disabled = false;

    const toFolder = () => query('[value="folder"]').checked;
    // スタログの画面では、指定や許可が足りなくても保存を押せる。許可用のウィンドウが開く（allow）。
    const missing = () => toFolder() && !REMOTE && !folder;
    const missingMessage = () => "「フォルダーを選ぶ」で保存先を選んでください。";
    const refresh = () => {
      query("[data-folder-label]").textContent = folder ? `保存先を指定：${folder.name}` : "保存先を指定";
      query("[data-folder-label]").title = folder?.name || "";
      query('[value="downloads"]').disabled = query("[data-open-settings]").disabled = disabled;
      query('[value="folder"]').disabled = query("[data-pick-folder]").disabled = disabled || !canPick;
      query("[data-pick-folder]").textContent = folder ? "選び直す" : "フォルダーを選ぶ";
      // 指定や許可が足りないときの案内は、置き先の画面が missingMessage で出す。
      query("[data-destination-note]").textContent = canPick ? "" : "このブラウザーはフォルダーの選択に対応していません。";
    };
    const changed = () => { refresh(); onChange(); };

    // スタログの画面では、background に聞いた名前と許可の有無だけを持つ。聞いた結果を返す。
    async function status() {
      const result = await send({ type: "studylog-bridge:folder-status" }).catch(() => null);
      const name = result?.name || "";
      if (name !== (folder?.name || "") || Boolean(result?.granted) !== granted) {
        folder = name ? { remote: true, name } : null;
        granted = Boolean(result?.granted);
        changed();
      }
      return result;
    }

    async function sync() {
      if (REMOTE) await status();
      else { folder = await Folder.load() || folder; changed(); }
    }

    // 許可用の小さなウィンドウを、「フォルダーを選ぶ」ボタンのすぐ下（入らなければ上）に開く。開けたら true。
    async function openWindow() {
      const { width, height } = { width: 420, height: 320 };
      const rect = query("[data-pick-folder]").getBoundingClientRect();
      const top = window.screenY + Math.max(0, window.outerHeight - window.innerHeight);
      const minLeft = screen.availLeft ?? 0;
      const minTop = screen.availTop ?? 0;
      const clamp = (value, min, size, room) => Math.round(Math.min(Math.max(value, min), min + Math.max(0, room - size)));
      const below = top + rect.bottom + 6;
      const place = {
        left: clamp(window.screenX + rect.right - width, minLeft, width, screen.availWidth),
        top: clamp(below + height <= minTop + screen.availHeight ? below : top + rect.top - height - 6, minTop, height, screen.availHeight)
      };
      return Boolean((await send({ type: "studylog-bridge:save-settings", ...place }).catch(() => null))?.ok);
    }

    // ウィンドウが開いている間、指定と許可を確かめ続ける。許可が出れば true。閉じられたか、中止されたら false。
    async function waitForWindow(signal) {
      while (!signal?.aborted && element.isConnected) {
        await new Promise(resolve => setTimeout(resolve, 600));
        const result = await status();
        if (folder && granted) return true;
        if (!result?.pending) return false;
      }
      return false;
    }

    // 「保存先を指定」を選んだとき・「フォルダーを選ぶ」を押したときに、足りなければ先にウィンドウを出す。
    async function prepare({ force = false } = {}) {
      await status();
      if ((folder && granted && !force) || !toFolder()) return;
      if (await openWindow()) await waitForWindow();
    }

    // 保存を押したときにまだ足りなければ、ウィンドウを開き直して待つ。
    // 許可が出れば true。ウィンドウが閉じられたか、signal が中止されたら false。
    async function askPermission(signal, onWait) {
      await status();
      if (folder && granted) return true;
      if (!await openWindow()) return false;
      onWait?.();
      return waitForWindow(signal);
    }

    const pick = async () => {
      if (REMOTE) {
        query('[value="folder"]').checked = true;
        changed();
        return prepare({ force: true });
      }
      let handle;
      try { handle = await window.showDirectoryPicker({ id: "studylog-save", mode: "readwrite", startIn: "documents" }); }
      catch (error) {
        if (error.name !== "AbortError") onError(`フォルダーを選べませんでした。${error.message}`);
        return;
      }
      await Folder.remember(handle);
      query('[value="folder"]').checked = true;
      folder = handle;
      changed();
      refreshAll();
      onPick();
    };

    element.addEventListener("change", () => {
      changed();
      if (REMOTE && toFolder()) prepare().catch(() => {});
    });
    element.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button || button.disabled) return;
      if (button.hasAttribute("data-pick-folder")) pick().catch(error => onError(`フォルダーを選べませんでした。${error.message}`));
      else send({ type: "studylog-bridge:download-settings" })?.catch(() => {});
    });
    instances.add({ element, sync });
    if (!watching) {
      watching = true;
      window.addEventListener("focus", refreshAll);
    }
    refresh();
    const ready = (canPick ? sync() : Promise.resolve()).catch(() => {});

    return Object.freeze({
      element,
      ready,
      toFolder,
      folder: () => toFolder() ? folder : null,
      folderName: () => folder?.name || "",
      // 「保存先を指定」なのに保存できない。この間は保存ボタンを押せなくする。
      missing,
      missingMessage,
      setDisabled(value) { disabled = Boolean(value); refresh(); },
      // 画面を開き直したときに、既定の「Chromeのダウンロード」へ戻す。指定したフォルダーは覚えたままにする。
      reset() { query('[value="downloads"]').checked = true; changed(); sync().catch(() => {}); },
      // 保存ボタンを押した直後に呼ぶ。Chromeのダウンロードならそのまま true。
      // スタログの画面では、許可が足りなければ許可用のウィンドウを開いて待つ（onWait は開いた直後に呼ぶ）。
      async allow(signal, onWait) {
        if (!toFolder()) return true;
        if (REMOTE) return askPermission(signal, onWait);
        return Boolean(folder) && Folder.request(folder);
      },
      // 保存の画面を閉じるときに呼ぶ。開いたままの許可用のウィンドウを閉じる。
      release() { if (REMOTE) send({ type: "studylog-bridge:folder-release" })?.catch(() => {}); }
    });
  }

  globalThis.StudylogSaveDestination = Object.freeze({ create, write, refreshAll, FolderError: Folder.FolderError, DENIED });
})();
