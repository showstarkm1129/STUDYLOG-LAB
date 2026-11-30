#!/usr/bin/env node
// 拡張機能の配布用フォルダ dist/studylog-bridge/ と zip を作る。
// manifest.json と拡張ページから参照をたどり、実際に使うファイルだけをコピーする。
// 参照先が存在しない場合は失敗する。
//
// 使い方:
//   npm run package                     … フォルダと zip を作る（node scripts/build-dist.cjs と同じ）
//   npm run build                       … フォルダだけ作る（--no-zip）
//   scripts/build-dist.command          … macOS でダブルクリックして zip を作る
//   scripts/build-dist.cmd              … Windows でダブルクリックして zip を作る
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "dist");
const OUT = path.join(OUT_DIR, "studylog-bridge");

// manifest から参照されないが、拡張ページとして直接開くページ。
const EXTRA_ENTRIES = ["iportal.html"];

function isLocalRef(ref) {
  return ref && !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref) && !ref.startsWith("data:");
}

function normalize(fromFile, ref) {
  const clean = ref.split(/[?#]/)[0];
  if (!clean) return null;
  const base = clean.startsWith("/") ? ROOT : path.dirname(path.join(ROOT, fromFile));
  return path.relative(ROOT, path.join(base, clean.replace(/^\//, ""))).split(path.sep).join("/");
}

function refsFromManifest(manifest) {
  const refs = new Set();
  const add = (v) => v && refs.add(v);
  const addIcons = (icons) => icons && Object.values(icons).forEach(add);
  addIcons(manifest.icons);
  addIcons(manifest.action?.default_icon);
  add(manifest.action?.default_popup);
  add(manifest.options_page);
  add(manifest.options_ui?.page);
  add(manifest.background?.service_worker);
  add(manifest.side_panel?.default_path);
  Object.values(manifest.chrome_url_overrides || {}).forEach(add);
  for (const cs of manifest.content_scripts || []) {
    (cs.js || []).forEach(add);
    (cs.css || []).forEach(add);
  }
  for (const war of manifest.web_accessible_resources || []) {
    (war.resources || []).forEach((r) => {
      if (/[*]/.test(r)) throw new Error(`web_accessible_resources のワイルドカードには未対応: ${r}`);
      add(r);
    });
  }
  return [...refs];
}

function refsFromFile(file) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const ext = path.extname(file).toLowerCase();
  const refs = [];
  const collect = (re) => {
    for (const m of text.matchAll(re)) refs.push(m[1]);
  };
  if (ext === ".html") {
    collect(/\b(?:src|href)\s*=\s*["']([^"']+)["']/gi);
  } else if (ext === ".js" || ext === ".mjs") {
    collect(/\bimport\s+(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']/g);
    collect(/\bimport\(\s*["']([^"']+)["']\s*\)/g);
    collect(/\bgetURL\(\s*["']([^"']+)["']\s*\)/g);
    collect(/\bimportScripts\(\s*["']([^"']+)["']\s*\)/g);
    // chrome.offscreen.createDocument({ url: "offscreen.html" }) など
    collect(/\burl\s*:\s*["']([^"':]+\.html)["']/g);
  } else if (ext === ".css") {
    // data: URI の中にある url(#id) などを拾わないよう、先に取り除く。
    const stripped = text.replace(/url\(\s*(["'])data:[\s\S]*?\1\s*\)/g, "");
    for (const m of stripped.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) refs.push(m[1]);
  }
  return refs
    .map((r) => safeDecode(r))
    .filter(isLocalRef)
    .map((r) => normalize(file, r))
    .filter(Boolean);
}

function safeDecode(ref) {
  try {
    return decodeURIComponent(ref);
  } catch {
    return ref;
  }
}

// JS 内の "offscreen.html" のような定数は呼び出し方に依存せず拾う。
// 推測による検出なので、存在するファイルだけを追加し、無くても失敗にはしない。
function optionalRefsFromJs(file) {
  if (!/\.m?js$/i.test(file)) return [];
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const refs = [];
  for (const m of text.matchAll(/["']([A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:html|js|css|png|svg|wav|mp3|ogg|json))["']/g)) {
    const rel = normalize(file, m[1]);
    if (rel && fs.existsSync(path.join(ROOT, rel))) refs.push(rel);
  }
  return refs;
}

function collectFiles() {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  const queue = ["manifest.json", ...refsFromManifest(manifest), ...EXTRA_ENTRIES];
  const files = new Set();
  const missing = [];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    if (!fs.existsSync(path.join(ROOT, file))) {
      missing.push(file);
      continue;
    }
    files.add(file);
    if (/\.(html|m?js|css)$/i.test(file)) queue.push(...refsFromFile(file), ...optionalRefsFromJs(file));
  }
  if (missing.length) {
    throw new Error(`参照先のファイルが見つかりません:\n  ${[...new Set(missing)].join("\n  ")}`);
  }
  return [...files].sort();
}

// コミットしていない変更も配布物に入るため、あれば知らせる（止めはしない）。
function warnUncommitted() {
  try {
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: ROOT, encoding: "utf8" }).trimEnd();
    if (status) console.warn(`注意: コミットしていない変更があります。この状態のまま配布物に入ります。\n${status.split("\n").map((l) => `  ${l}`).join("\n")}`);
  } catch {
    // git が無い環境では確認しない。
  }
}

function main() {
  warnUncommitted();
  const files = collectFiles();
  fs.rmSync(OUT, { recursive: true, force: true });
  for (const file of files) {
    const dest = path.join(OUT, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), dest);
  }
  const total = files.reduce((sum, f) => sum + fs.statSync(path.join(ROOT, f)).size, 0);
  console.log(`dist/studylog-bridge/ に ${files.length} ファイル (${(total / 1024).toFixed(0)} KB) をコピーしました。`);

  if (!process.argv.includes("--no-zip")) {
    const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
    const zip = path.join(OUT_DIR, `studylog-bridge-${version}.zip`);
    fs.rmSync(zip, { force: true });
    if (process.platform === "win32") {
      // Git Bash の GNU tar は zip を作れないので、Windows 付属の bsdtar を明示して使う。
      const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
      execFileSync(tar, ["-a", "-c", "-f", zip, "-C", OUT, "."], { stdio: "inherit" });
    } else {
      execFileSync("zip", ["-r", "-q", zip, "."], { cwd: OUT, stdio: "inherit" });
    }
    console.log(`${path.relative(ROOT, zip)} (${(fs.statSync(zip).size / 1024).toFixed(0)} KB) を作りました。`);
    console.log(`保存場所: ${zip}`);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = { collectFiles };
