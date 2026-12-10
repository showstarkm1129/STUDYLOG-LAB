(() => {
  "use strict";

  const ICONS = Object.freeze([
    { id: "home", glyph: "⌂", label: "ホーム" },
    { id: "tasks", glyph: "✓", label: "チェック" },
    { id: "attendance", glyph: "◔", label: "出席" },
    { id: "courses", glyph: "□", label: "科目" },
    { id: "dashboard", glyph: "◇", label: "ダッシュボード" },
    { id: "brief", glyph: "✦", label: "ブリーフ" },
    { id: "clock", glyph: "◷", label: "時計" },
    { id: "calendar", glyph: "▣", label: "カレンダー" },
    { id: "progress", glyph: "◒", label: "進捗" },
    { id: "priority", glyph: "!", label: "優先" },
    { id: "inbox", glyph: "⇩", label: "受信箱" },
    { id: "book", glyph: "▱", label: "教科書" },
    { id: "books", glyph: "▤", label: "本" },
    { id: "note", glyph: "≡", label: "ノート" },
    { id: "pencil", glyph: "✎", label: "鉛筆" },
    { id: "target", glyph: "◎", label: "目標" },
    { id: "chart", glyph: "▥", label: "グラフ" },
    { id: "trophy", glyph: "♛", label: "トロフィー" },
    { id: "bell", glyph: "∩", label: "通知" },
    { id: "flag", glyph: "⚑︎", label: "旗" },
    { id: "folder", glyph: "▰", label: "フォルダー" },
    { id: "file", glyph: "▯", label: "ファイル" },
    { id: "calculator", glyph: "#", label: "計算" },
    { id: "idea", glyph: "◉", label: "アイデア" },
    { id: "fire", glyph: "△", label: "集中" },
    { id: "favorite", glyph: "♡", label: "お気に入り" },
    { id: "shield", glyph: "⬡", label: "安全" },
    { id: "search", glyph: "⌕", label: "検索" },
    { id: "list", glyph: "☷", label: "リスト" },
    { id: "grid", glyph: "▦", label: "グリッド" },
    { id: "pin", glyph: "⌖", label: "ピン" },
    { id: "rocket", glyph: "⇧", label: "開始" },
    { id: "lab", glyph: "⚗︎", label: "実験" },
    { id: "code", glyph: "‹›", label: "コード" },
    { id: "database", glyph: "≣", label: "データベース" },
    { id: "network", glyph: "⌘", label: "ネットワーク" },
    { id: "palette", glyph: "◐", label: "デザイン" },
    { id: "music", glyph: "♫", label: "音楽" },
    { id: "coffee", glyph: "∪", label: "休憩" },
    { id: "moon", glyph: "◑", label: "夜" },
    { id: "sun", glyph: "☼", label: "昼" },
    { id: "settings", glyph: "⚙︎", label: "設定" },
    { id: "star", glyph: "☆", label: "スター" }
  ].map(Object.freeze));

  const byId = new Map(ICONS.map((icon) => [icon.id, icon]));
  const byGlyph = new Map(ICONS.map((icon) => [icon.glyph, icon]));
  const legacyGlyphs = new Map(Object.entries({
    "⚑": "priority", "📘": "book", "📚": "books", "📝": "note", "📊": "chart",
    "🏆": "trophy", "🔔": "bell", "🚩": "flag", "📁": "folder", "📄": "file",
    "🧮": "calculator", "💡": "idea", "🔥": "fire", "❤️": "favorite", "🛡️": "shield",
    "📌": "pin", "🚀": "rocket", "⚗": "lab", "🗄️": "database", "🌐": "network",
    "🎨": "palette", "☕": "coffee", "☾": "moon", "☀": "sun", "⚙": "settings",
    "★": "star"
  }).map(([glyph, id]) => [glyph, byId.get(id)]));
  const fallback = byId.get("dashboard");

  function resolve(value) {
    const key = String(value || "");
    return byId.get(key) || byGlyph.get(key) || legacyGlyphs.get(key) || fallback;
  }

  // メニューの縦帯で使う線画アイコン。記号の文字はフォントで形が変わるため、固定の入口はこちらで描く。
  const DOT = (cx) => `<circle cx="${cx}" cy="12" r="1.4" fill="currentColor" stroke="none"/>`;
  const RAIL_PATHS = Object.freeze({
    home: '<path d="M4 11.5 12 4.5l8 7"/><path d="M6.5 10v9.5h4V15h3v4.5h4V10"/>',
    tasks: '<path d="M4 6.5 5.5 8l3-3"/><path d="M4 12.5 5.5 14l3-3"/><path d="M4 18.5 5.5 20l3-3"/><path d="M12 6.5h8M12 12.5h8M12 18.5h8"/>',
    attendance: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/><path d="m9 15 2 2 4-4"/>',
    courses: '<path d="M12 6.5C10.3 5.2 7.8 4.5 4.5 4.5V18c3.3 0 5.8.7 7.5 2 1.7-1.3 4.2-2 7.5-2V4.5c-3.3 0-5.8.7-7.5 2Z"/><path d="M12 6.5V20"/>',
    bell: '<path d="M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5L19 18H5Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    settings: '<path d="M10.3 4.3c.4-1.8 3-1.8 3.4 0a1.7 1.7 0 0 0 2.6 1c1.5-.9 3.3.8 2.4 2.4a1.7 1.7 0 0 0 1 2.6c1.8.4 1.8 3 0 3.4a1.7 1.7 0 0 0-1 2.6c.9 1.5-.8 3.3-2.4 2.4a1.7 1.7 0 0 0-2.6 1c-.4 1.8-3 1.8-3.4 0a1.7 1.7 0 0 0-2.6-1c-1.5.9-3.3-.8-2.4-2.4a1.7 1.7 0 0 0-1-2.6c-1.8-.4-1.8-3 0-3.4a1.7 1.7 0 0 0 1-2.6c-.9-1.5.8-3.3 2.4-2.4a1.7 1.7 0 0 0 2.6-1Z"/><circle cx="12" cy="12" r="3"/>',
    more: DOT(6) + DOT(12) + DOT(18),
    layout: '<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    palette: '<path d="M12 20.5a8.5 8.5 0 1 1 8.5-8.5c0 2.3-1.9 3.5-3.7 3.5h-1.6a1.8 1.8 0 0 0-1.3 3.1 1.1 1.1 0 0 1-.8 1.9Z"/><circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="11" cy="7.8" r="1" fill="currentColor" stroke="none"/><circle cx="15.5" cy="8.8" r="1" fill="currentColor" stroke="none"/>',
    radar: '<path d="m12 12 5.5-5.5"/><path d="M20 12a8 8 0 1 1-8-8"/><path d="M16 12a4 4 0 1 1-4-4"/>',
    plug: '<path d="M9 3.5v4M15 3.5v4"/><path d="M7 7.5h10v3a5 5 0 0 1-10 0Z"/><path d="M12 15.5v5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    database: '<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6"/><path d="M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>'
  });

  function railSvg(name) {
    const paths = RAIL_PATHS[name];
    if (!paths) return "";
    return `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
  }

  const api = Object.freeze({ ICONS, resolve, railSvg, hasRailSvg: (name) => Object.hasOwn(RAIL_PATHS, name) });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  globalThis.StudylogDashboardIcons = api;
})();
