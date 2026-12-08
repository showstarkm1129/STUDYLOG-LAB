(() => {
  "use strict";

  // 配布物などを保存するときの、保存先の相対パスとファイル名の規則。
  // chrome.downloads の保存先は Chrome の既定のダウンロードフォルダーの下だけ（絶対パス・".." は使えない）。
  // content script（一括保存・小テストのCSV保存）と background.js の両方から使う。

  const SETTINGS_KEY = "studylogDownloadSettingsV1";
  const DEFAULT_FOLDER = "";
  const NAME_LIMIT = 180;

  // Windows で使えない文字・末尾のドットや空白・予約名を避ける。
  function safeName(value, fallback = "配布物") {
    const name = String(value || fallback).normalize("NFC").replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, NAME_LIMIT);
    return !name || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? `_${name || fallback}` : name;
  }

  // 拡張子を残したまま長さをそろえる。
  function limitName(name) {
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 && name.length - dot <= 11 ? name.slice(dot) : "";
    return `${name.slice(0, ext ? dot : name.length).slice(0, NAME_LIMIT - ext.length)}${ext}`;
  }

  function withPrefix(prefix, filename) {
    return limitName(`${prefix ? `${prefix}_` : ""}${safeName(filename)}`);
  }

  // フォルダー名の区切りは "/"。空の要素は飛ばす（既定はダウンロードフォルダーの直下）。
  function joinPath(...segments) {
    return segments.flat().map(segment => String(segment ?? "").trim()).filter(Boolean).map(segment => safeName(segment, "_")).join("/");
  }

  function folderOf(settings) {
    return typeof settings?.folder === "string" ? settings.folder.trim() : DEFAULT_FOLDER;
  }

  const stemOf = name => name.replace(/\.[^.]+$/, "");
  const extOf = name => name.match(/\.[a-z\d]{1,10}$/i)?.[0] || "";

  // Chrome が決めた名前（Content-Disposition、なければURLの末尾）と、リンクから読んだ名前のどちらを使うか決める。
  // サーバーが名前を返した場合はそれを優先する。URLの末尾（不透明なID）しかない場合はリンクの名前を使う。
  function chooseName({ suggested, url, fallback }) {
    const base = String(suggested || "").split(/[\\/]/).pop() || "";
    let segment = "";
    try { segment = decodeURIComponent(new URL(url).pathname.split("/").filter(Boolean).pop() || ""); } catch { /* URLでなければ比較しない。 */ }
    // サーバーが名前を返さないと、Chrome は URL の末尾か「download」「ダウンロード」（表示言語による）を付ける。
    // 拡張子のない名前も、サーバーが付けた名前とはみなさない。
    const fromUrl = !base || !extOf(base) || /^(?:download|ダウンロード)$/i.test(stemOf(base)) || (segment && stemOf(base) === stemOf(segment));
    if (!fromUrl) return base;
    const name = fallback || base || "配布物";
    return extOf(name) || !extOf(base) ? name : `${name}${extOf(base)}`;
  }

  // 以下は、利用者が選んだフォルダーへ自分で書き込むときの規則（chrome.downloads では Chrome が行う）。

  // fetch のヘッダーは1バイトを1文字として返すので、日本語はバイト列に戻してから読む。
  function decodeBytes(binary, charsets) {
    const bytes = Uint8Array.from(binary, c => c.charCodeAt(0) & 0xff);
    for (const charset of charsets) {
      try { return new TextDecoder(charset, { fatal: true }).decode(bytes); } catch { /* 次の文字コードで試す。 */ }
    }
    return binary;
  }

  const percentBytes = value => value.replace(/%([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

  // Content-Disposition のファイル名。filename*（RFC 5987）、=?UTF-8?B?…?=、%エンコード、生の UTF-8・Shift_JIS を読む。
  function dispositionName(header) {
    const text = String(header || "");
    let name = "";
    const extended = text.match(/(?:^|;)\s*filename\*\s*=\s*"?([\w-]+)'[^']*'([^;"]+)/i);
    const plain = text.match(/(?:^|;)\s*filename\s*=\s*(?:"((?:\\"|[^"])*)"|([^;]*))/i);
    if (extended) name = decodeBytes(percentBytes(extended[2].trim()), [extended[1], "utf-8", "shift_jis"]);
    else if (plain) {
      // Shift_JIS の2バイト目が "\" になる文字があるため、取り除くのは \" と \\ だけにする。
      const value = (plain[1] ?? plain[2]).trim().replace(/\\(["\\])/g, "$1");
      const word = /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi;
      name = word.test(value)
        ? value.replace(/\?=\s+=\?/g, "?==?").replace(word, (matched, charset, kind, data) => {
          try {
            const binary = kind.toLowerCase() === "b" ? atob(data) : data.replace(/_/g, " ").replace(/=([0-9a-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
            return decodeBytes(binary, [charset]);
          } catch { return matched; }
        })
        : decodeBytes(percentBytes(value), ["utf-8", "shift_jis"]);
    }
    return name.split(/[\\/]/).pop() || "";
  }

  const MIME_EXTENSIONS = Object.freeze({
    "application/pdf": ".pdf", "application/zip": ".zip", "application/x-zip-compressed": ".zip",
    "application/msword": ".doc", "application/vnd.ms-excel": ".xls", "application/vnd.ms-powerpoint": ".ppt",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ".xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx",
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "text/plain": ".txt", "text/csv": ".csv",
    "text/html": ".html", "video/mp4": ".mp4", "audio/mpeg": ".mp3"
  });

  function extensionForMime(mime) {
    return MIME_EXTENSIONS[String(mime || "").split(";")[0].trim().toLowerCase()] || "";
  }

  const FILE_NAME_BYTES = 230;
  const utf8Length = value => new TextEncoder().encode(value).length;

  // ファイルシステムに直接作る名前。Chrome が拒む文字を除き、UTF-8 のバイト数の上限に収める。
  // index が 1 以上のときは、同名のファイルを残すための連番を付ける（例: 資料 (1).pdf）。
  function fileSystemName(value, index = 0) {
    const visible = String(value || "").replace(/\p{Cf}/gu, "");
    // 拡張子は先に分ける。safeName は長い名前を末尾から切り落とす。
    const ext = visible.match(/(?<=.)\.[\p{L}\p{N}_-]{1,10}$/u)?.[0] || "";
    const suffix = `${index ? ` (${index})` : ""}${ext}`;
    const stem = [...safeName(visible.slice(0, visible.length - ext.length), "_").replace(/^~+|~+$/g, "_")];
    while (stem.length > 1 && utf8Length(stem.join("") + suffix) > FILE_NAME_BYTES) stem.pop();
    return `${stem.join("").replace(/[. ]+$/, "") || "_"}${suffix}`;
  }

  const HTML_ERROR = "ファイルではなくHTMLが返されました。ログイン状態とリンクを確認してください。";

  // ログイン画面などのHTMLが返ったかどうか。HTMLを保存する予定のものは除く。
  function isUnexpectedHtml({ mime, fallback }) {
    return /^(?:text\/html|application\/xhtml)/i.test(String(mime || "")) && !/\.x?html?$/i.test(String(fallback || ""));
  }

  const errorMessages = {
    USER_CANCELED: "中止しました。",
    SERVER_UNAUTHORIZED: "スタログに再ログインしてください。",
    SERVER_FORBIDDEN: "スタログに再ログインしてください。",
    SERVER_BAD_CONTENT: "サーバーがファイルを返しませんでした。",
    SERVER_FAILED: "サーバーがファイルを返しませんでした。",
    SERVER_NO_RANGE: "サーバーがファイルを返しませんでした。",
    SERVER_CERT_PROBLEM: "サーバーの証明書を確認できませんでした。",
    FILE_NO_SPACE: "ダウンロードフォルダーの空き容量が足りません。",
    FILE_ACCESS_DENIED: "ダウンロードフォルダーに書き込めません。Chromeの「ダウンロード」の保存先を確認してください。",
    FILE_NAME_TOO_LONG: "ファイル名またはフォルダー名が長すぎます。",
    FILE_TOO_LARGE: "ファイルが大きすぎます。",
    FILE_BLOCKED: "Chromeまたはパソコンの設定で保存が止められました。",
    FILE_VIRUS_INFECTED: "ウイルス対策ソフトが保存を止めました。",
    FILE_SECURITY_CHECK_FAILED: "Chromeの安全確認で保存が止められました。",
    NETWORK_FAILED: "通信に失敗しました。",
    NETWORK_TIMEOUT: "通信がタイムアウトしました。",
    NETWORK_DISCONNECTED: "インターネットに接続されていません。",
    CRASH: "Chromeのダウンロード処理が終了しました。"
  };

  function errorMessage(code) {
    if (!code) return "保存できませんでした。";
    if (code.startsWith("SERVER_")) return errorMessages[code] || "サーバーがファイルを返しませんでした。";
    return errorMessages[code] || `保存できませんでした（${code}）。`;
  }

  // 生成したテキスト（URL教材のHTML・CSV）を保存するためのURL。
  function dataUrl(text, mime) {
    return `data:${mime};charset=utf-8,${encodeURIComponent(text)}`;
  }

  globalThis.StudylogDownloadRules = Object.freeze({
    SETTINGS_KEY, DEFAULT_FOLDER, HTML_ERROR, safeName, limitName, withPrefix, joinPath, folderOf, chooseName, dispositionName, extensionForMime, fileSystemName, isUnexpectedHtml, errorMessage, dataUrl
  });
})();
