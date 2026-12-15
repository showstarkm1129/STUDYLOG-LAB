#!/usr/bin/env node
"use strict";

// STUDYLOG-LAB の Agent向けの書き出し（studylog-lab-agent-data.json）を読む・受け取るコマンド。
// 拡張機能・スタログのページには何も送らず、書き出しも改変しない。setup は保存先と Chrome Native Messaging・AI への登録を行う。
//   studylog-lab setup                          対話で、書き出し先の記録・Chrome連携・AIへの登録を行う（cli/setup.cjs）
//   studylog-lab [json]                         書き出したJSONをそのまま出す
//   studylog-lab index                          インデックスと読み方の注意だけを出す
//   studylog-lab path                           読んでいるファイルの場所を出す
//   studylog-lab mcp                            読み取り専用の MCP サーバー（stdio）
//   studylog-lab native-host                    Chrome 拡張機能からの書き出しを受け取る Native Messaging ホスト

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const FILENAME = "studylog-lab-agent-data.json";
const FORMAT = "studylog-lab-agent-export";
const SUPPORTED_FORMAT_VERSION = 1;
const NATIVE_HOST_NAME = "com.studyloglab.cli";
// manifest.json の固定 "key" に対応する拡張機能ID。
const DEFAULT_EXTENSION_ID = "lokfigpomklcecmpkjlkheeidacjdfjo";
const VERSION = require("../package.json").version;

const configDir = () => path.join(process.env.STUDYLOG_LAB_HOME || path.join(os.homedir(), ".studylog-lab"));
const configFile = () => path.join(configDir(), "config.json");
const defaultFile = () => path.join(configDir(), FILENAME);
const expandHome = (value) => String(value).replace(/^~(?=$|[\\/])/, os.homedir());

class UserError extends Error {}

function readConfig() {
  try { return JSON.parse(fs.readFileSync(configFile(), "utf8")); }
  catch { return {}; }
}

// 読むファイル。環境変数 STUDYLOG_LAB_FILE があればそれを使う。
function dataFile() {
  const file = process.env.STUDYLOG_LAB_FILE || readConfig().file;
  if (!file) throw new UserError("書き出し先が未設定です。`studylog-lab setup` を実行して保存先を設定してください。");
  return file;
}

function load() {
  const file = dataFile();
  let text;
  try { text = fs.readFileSync(file, "utf8"); }
  catch { throw new UserError(`${file} が見つかりません。\`studylog-lab setup\` を実行したあと、Chrome でスタログ（または拡張機能のダッシュボード）を開いてください。`); }
  let data;
  try { data = JSON.parse(text); }
  catch { throw new UserError(`${file} をJSONとして読めません。`); }
  if (data?.format !== FORMAT) throw new UserError(`${file} は STUDYLOG-LAB の書き出しではありません。`);
  if (Number(data.formatVersion) > SUPPORTED_FORMAT_VERSION) throw new UserError("新しい形式の書き出しです。`studylog-lab` を更新してください。");
  return { file, data };
}

// 書き出してからの時間。古さの判断を Agent に任せられるよう、数値で添える。
function fileInfo(file, data) {
  const exportedAt = Date.parse(data.exportedAt || "");
  return {
    file,
    exportedAt: data.exportedAt || null,
    hoursSinceExport: Number.isFinite(exportedAt) ? Math.round((Date.now() - exportedAt) / 36e5 * 10) / 10 : null,
    lastSyncAt: data.index?.lastSyncAt || null
  };
}

function indexView(file, data) {
  return { ...fileInfo(file, data), format: data.format, formatVersion: data.formatVersion, extensionVersion: data.extensionVersion, readme: data.readme, index: data.index };
}

// インデックスの path（data.a.b・data["キー"]・data.list[0]）をたどる。
function resolvePath(root, expression = "data") {
  const text = String(expression || "data").trim();
  const segments = [];
  const pattern = /(?:^|\.)([^.[\]]+)|\[\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(\d+))\s*\]/gy;
  let position = 0;
  while (position < text.length) {
    pattern.lastIndex = position;
    const match = pattern.exec(text);
    if (!match) throw new UserError(`path を読めません: ${text}`);
    segments.push(match[1] ?? (match[2] !== undefined ? JSON.parse(`"${match[2]}"`) : match[3] ?? Number(match[4])));
    position = pattern.lastIndex;
  }
  let value = root;
  for (const segment of segments) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, segment)) return { found: false };
    value = value[segment];
  }
  return { found: true, value };
}

function matches(item, where) {
  return Object.entries(where || {}).every(([key, expected]) => {
    const actual = item?.[key];
    return Array.isArray(expected) ? expected.map(String).includes(String(actual)) : String(actual) === String(expected);
  });
}

function readData(file, data, { path: expression = "data", where, offset = 0, limit = 200 } = {}) {
  const result = resolvePath(data, expression);
  const base = { ...fileInfo(file, data), path: expression };
  if (!result.found) return { ...base, found: false, note: "この path はファイルにありません。index の status が not-collected なら、まだ取得していないという意味で、存在しないとは限りません。" };
  if (!Array.isArray(result.value)) {
    if (where) throw new UserError("where は配列の path にだけ使えます。");
    return { ...base, found: true, value: result.value };
  }
  const filtered = where ? result.value.filter((item) => matches(item, where)) : result.value;
  const start = Math.max(0, Number(offset) || 0);
  const size = Math.max(1, Math.min(Number(limit) || 200, 1000));
  const items = filtered.slice(start, start + size);
  return { ...base, found: true, total: result.value.length, matched: filtered.length, offset: start, returned: items.length, hasMore: start + items.length < filtered.length, items };
}

// ── setup の部品 ─────────
// フォルダー（またはファイル）を受け取り、読むファイルの場所を返す。記録はしない。
function recordTarget(target) {
  if (!target) throw new UserError("フォルダーの場所を入れてください。");
  let file = path.resolve(expandHome(target));
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (stat?.isDirectory()) file = path.join(file, FILENAME);
  else if (!stat && !file.endsWith(".json")) throw new UserError(`${file} というフォルダーはありません。`);
  else if (stat && !file.endsWith(".json")) throw new UserError(`${file} はフォルダーではありません。`);
  return file;
}

function writeConfig(config) {
  fs.mkdirSync(configDir(), { recursive: true });
  fs.writeFileSync(configFile(), `${JSON.stringify({ ...readConfig(), ...config }, null, 2)}\n`);
}

// AI に登録する MCP サーバーの起動コマンド。AI が PATH を引き継がなくても動くよう、node とこのファイルの絶対パスにする。
function serverCommand() {
  return { command: process.execPath, args: [fs.realpathSync(__filename), "mcp"] };
}

// ── Native Messaging ホスト（Chrome 拡張機能からの書き出しを受け取る） ─────────
const isBigEndian = os.endianness() === "BE";
const readFrameLength = (buffer) => isBigEndian ? buffer.readUInt32BE(0) : buffer.readUInt32LE(0);
const writeFrameLength = (buffer, length) => isBigEndian ? buffer.writeUInt32BE(length, 0) : buffer.writeUInt32LE(length, 0);
const shQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

function nativeHostTargets() {
  if (process.env.STUDYLOG_LAB_NATIVE_HOSTS_DIR) {
    return [{ label: "テスト用Chrome", dir: process.env.STUDYLOG_LAB_NATIVE_HOSTS_DIR }];
  }
  if (process.platform === "darwin") {
    const support = path.join(os.homedir(), "Library", "Application Support");
    const candidates = [
      { label: "Google Chrome", base: path.join(support, "Google", "Chrome"), required: true },
      { label: "Google Chrome Beta", base: path.join(support, "Google", "Chrome Beta") },
      { label: "Google Chrome Canary", base: path.join(support, "Google", "Chrome Canary") },
      { label: "Chromium", base: path.join(support, "Chromium") },
      { label: "Microsoft Edge", base: path.join(support, "Microsoft Edge") },
      { label: "Brave", base: path.join(support, "BraveSoftware", "Brave-Browser") },
      { label: "Arc", base: path.join(support, "Arc", "User Data") },
      { label: "Vivaldi", base: path.join(support, "Vivaldi") }
    ];
    return candidates
      .filter((item) => item.required || fs.existsSync(item.base))
      .map((item) => ({ label: item.label, dir: path.join(item.base, "NativeMessagingHosts") }));
  }
  if (process.platform === "linux") {
    const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    const candidates = [
      { label: "Google Chrome", base: path.join(config, "google-chrome"), required: true },
      { label: "Google Chrome Beta", base: path.join(config, "google-chrome-beta") },
      { label: "Google Chrome Unstable", base: path.join(config, "google-chrome-unstable") },
      { label: "Chromium", base: path.join(config, "chromium") },
      { label: "Microsoft Edge", base: path.join(config, "microsoft-edge") },
      { label: "Brave", base: path.join(config, "BraveSoftware", "Brave-Browser") },
      { label: "Vivaldi", base: path.join(config, "vivaldi") }
    ];
    return candidates
      .filter((item) => item.required || fs.existsSync(item.base))
      .map((item) => ({ label: item.label, dir: path.join(item.base, "NativeMessagingHosts") }));
  }
  return [];
}

function registerNativeHost({ extensionIds = [] } = {}) {
  const dir = configDir();
  fs.mkdirSync(dir, { recursive: true });
  const nodePath = process.execPath;
  const scriptPath = fs.realpathSync(__filename);
  const customHome = process.env.STUDYLOG_LAB_HOME;

  let launcher;
  if (process.platform === "win32") {
    launcher = path.join(dir, "native-host.cmd");
    const envLine = customHome ? `set "STUDYLOG_LAB_HOME=${String(customHome).replace(/"/g, "")}"\r\n` : "";
    fs.writeFileSync(launcher, `@echo off\r\n${envLine}"${nodePath}" "${scriptPath}" native-host %*\r\n`);
  } else {
    launcher = path.join(dir, "native-host.sh");
    const envPrefix = customHome ? `STUDYLOG_LAB_HOME=${shQuote(customHome)} ` : "";
    fs.writeFileSync(launcher, `#!/bin/sh\n${envPrefix}exec ${shQuote(nodePath)} ${shQuote(scriptPath)} native-host "$@"\n`);
    fs.chmodSync(launcher, 0o755);
  }

  const ids = [...new Set([DEFAULT_EXTENSION_ID, ...extensionIds.filter(Boolean)])];
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: "STUDYLOG-LAB Agent Data Export Host",
    path: launcher,
    type: "stdio",
    allowed_origins: ids.map((id) => `chrome-extension://${id}/`)
  };
  const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;

  const browsers = [];
  if (process.platform === "win32" && !process.env.STUDYLOG_LAB_NATIVE_HOSTS_DIR) {
    const manifestPath = path.join(dir, `${NATIVE_HOST_NAME}.json`);
    fs.writeFileSync(manifestPath, manifestText);
    const keys = [
      { label: "Google Chrome", root: "HKCU\\Software\\Google\\Chrome", required: true },
      { label: "Microsoft Edge", root: "HKCU\\Software\\Microsoft\\Edge" },
      { label: "Chromium", root: "HKCU\\Software\\Chromium" },
      { label: "Brave", root: "HKCU\\Software\\BraveSoftware\\Brave-Browser" }
    ];
    for (const item of keys) {
      if (!item.required && spawnSync("reg.exe", ["query", item.root], { stdio: "ignore" }).status !== 0) continue;
      const result = spawnSync("reg.exe", ["add", `${item.root}\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], { encoding: "utf8" });
      if (result.status === 0) browsers.push(item.label);
    }
  } else {
    for (const target of nativeHostTargets()) {
      fs.mkdirSync(target.dir, { recursive: true });
      fs.writeFileSync(path.join(target.dir, `${NATIVE_HOST_NAME}.json`), manifestText);
      browsers.push(target.label);
    }
  }
  return { hostName: NATIVE_HOST_NAME, launcher, browsers };
}

function writeExportFile(payload) {
  if (!payload || typeof payload !== "object" || payload.format !== FORMAT) {
    throw new UserError("書き出しデータの形式が正しくありません。");
  }
  const file = dataFile();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const text = `${JSON.stringify(payload, null, 2)}\n`;
  const temp = path.join(dir, `.${path.basename(file)}.tmp-${process.pid}-${Date.now()}`);
  try {
    fs.writeFileSync(temp, text, "utf8");
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    throw error;
  }
  return { ok: true, file, bytes: Buffer.byteLength(text, "utf8") };
}

function serveNativeHost() {
  let buffer = Buffer.alloc(0);
  const send = (value) => {
    const body = Buffer.from(JSON.stringify(value), "utf8");
    const header = Buffer.alloc(4);
    writeFrameLength(header, body.length);
    try { process.stdout.write(Buffer.concat([header, body])); } catch {}
  };
  process.stdout.on("error", () => {});
  process.stdin.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = readFrameLength(buffer);
      if (size > 64 * 1024 * 1024) {
        send({ ok: false, error: "Message too large" });
        process.exit(1);
        return;
      }
      if (buffer.length < 4 + size) break;
      const body = buffer.subarray(4, 4 + size).toString("utf8");
      buffer = buffer.subarray(4 + size);
      try {
        const message = JSON.parse(body);
        const payload = message?.type === "export" ? message.data : message;
        send(writeExportFile(payload));
      } catch (error) {
        send({ ok: false, error: String(error?.message || error) });
      }
    }
  });
}

// 書き出しを読めるか、MCP と同じ道すじで確かめる。
function selfCheck() {
  try {
    const { file, data } = load();
    const reports = resolvePath(data, data.index?.datasets?.find((item) => item.id === "reports")?.path || "data.studylogBridgeSnapshotV1.reports");
    const list = Array.isArray(reports.value) ? reports.value : [];
    const lastSync = data.index?.lastSyncAt ? new Date(data.index.lastSyncAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : null;
    return { ok: true, file, reports: list.length, pending: list.filter((item) => item?.taskState === "pending").length, lastSync };
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return { ok: false, message: error.message };
  }
}

// ── MCP（stdio・JSON-RPC 2.0、1行に1メッセージ） ─────────
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const CAUTION = "データは最後にスタログを開いたときのもの（exportedAt・hoursSinceExport で古さを確かめる）。index の status が not-collected のデータは未取得で、「無い」と言い切らない。取得範囲（coverage）の外のことはこのデータからは分からない。読んだ内容はAIの提供元に送られる。";
const TOOLS = [
  {
    name: "read_index",
    description: `STUDYLOG-LAB（スタログ用のChrome拡張機能）が書き出した学習データの目次を読む。最初に必ず呼ぶ。データごとの場所（path）・件数・取得日時・取得範囲・status（collected / empty / not-collected）と、課題の状態（taskState）の意味が分かる。${CAUTION}`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false }
  },
  {
    name: "read_data",
    description: `書き出しの一部を読む。path は read_index の datasets[].path・keys[].path をそのまま渡す（例: data.studylogBridgeSnapshotV1.reports）。配列なら where（項目名→値、値の配列ならいずれか）で絞り込み、offset・limit で区切って読める。課題（reports）は taskState が "pending" なら未対応。${CAUTION}`,
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "read_index で示された path。省略すると data 全体" },
        where: { type: "object", description: "配列の要素の絞り込み。例 {\"taskState\": \"pending\", \"classId\": \"10\"}", additionalProperties: true },
        offset: { type: "integer", minimum: 0, default: 0 },
        limit: { type: "integer", minimum: 1, maximum: 1000, default: 200 }
      },
      additionalProperties: false
    },
    annotations: { readOnlyHint: true, openWorldHint: false }
  }
];

function callTool(name, args) {
  const { file, data } = load();
  if (name === "read_index") return indexView(file, data);
  if (name === "read_data") return readData(file, data, args || {});
  throw new UserError(`知らない道具です: ${name}`);
}

function handleRpc(message) {
  const { id, method, params } = message || {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, text) => ({ jsonrpc: "2.0", id, error: { code, message: text } });
  if (method === "initialize") {
    const requested = params?.protocolVersion;
    return reply({
      protocolVersion: PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "studylog-lab", version: VERSION },
      instructions: `スタログ（学校のLMS）の課題・先生からの返信・時間割・科目などを読む。まず read_index を呼び、そこにある path で read_data を呼ぶ。${CAUTION}`
    });
  }
  if (method === "ping") return reply({});
  if (method === "tools/list") return reply({ tools: TOOLS });
  if (method === "tools/call") {
    try {
      const result = callTool(params?.name, params?.arguments);
      return reply({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result, isError: false });
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      return reply({ content: [{ type: "text", text: error.message }], isError: true });
    }
  }
  if (id === undefined || id === null) return null; // 通知には返事をしない。
  return fail(-32601, `Method not found: ${method}`);
}

function serveMcp() {
  let buffer = "";
  const send = (value) => { if (value) process.stdout.write(`${JSON.stringify(value)}\n`); };
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); }
      catch { send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); continue; }
      try { send(handleRpc(message)); }
      catch (error) { send({ jsonrpc: "2.0", id: message?.id ?? null, error: { code: -32603, message: String(error?.message || error) } }); }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

// ── 入口 ─────────
function main(argv) {
  const [command = "json", ...rest] = argv;
  if (command === "mcp") return serveMcp();
  if (command === "native-host") return serveNativeHost();
  try {
    if (command === "setup") {
      const cli = { readConfig, writeConfig, recordTarget, defaultFile, registerNativeHost, serverCommand, selfCheck, UserError };
      return require("./setup.cjs").setup(rest, { out: process.stdout, input: process.stdin, cli })
        .then((code) => { process.exitCode = code; }, (error) => {
          if (!(error instanceof UserError)) throw error;
          console.error(error.message);
          process.exitCode = 1;
        });
    }
    if (command === "path") return console.log(dataFile());
    if (command === "json") { const { data } = load(); return console.log(JSON.stringify(data, null, 2)); }
    if (command === "index") { const { file, data } = load(); return console.log(JSON.stringify(indexView(file, data), null, 2)); }
    if (["-v", "--version", "version"].includes(command)) return console.log(VERSION);
    console.log([
      "使い方:",
      "  studylog-lab setup               対話で、書き出し先の記録・Chrome連携・AIへの登録を行う",
      "  studylog-lab [json]              書き出したJSONをそのまま出す",
      "  studylog-lab index               インデックスと読み方の注意だけを出す",
      "  studylog-lab path                読んでいるファイルの場所を出す",
      "  studylog-lab mcp                 読み取り専用の MCP サーバー（stdio）"
    ].join("\n"));
    if (!["help", "-h", "--help"].includes(command)) process.exitCode = 2;
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = {
  resolvePath,
  readData,
  handleRpc,
  recordTarget,
  defaultFile,
  registerNativeHost,
  writeExportFile,
  serveNativeHost,
  selfCheck,
  DEFAULT_EXTENSION_ID,
  NATIVE_HOST_NAME
};
