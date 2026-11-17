(() => {
  "use strict";

  // chrome.downloads で保存するときの、保存先の相対パスとファイル名の規則。
  // 保存先は Chrome の既定のダウンロードフォルダーの下だけ（絶対パス・".." は使えない）。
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
    SETTINGS_KEY, DEFAULT_FOLDER, HTML_ERROR, safeName, limitName, withPrefix, joinPath, folderOf, chooseName, isUnexpectedHtml, errorMessage, dataUrl
  });
})();
