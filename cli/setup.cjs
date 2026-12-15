"use strict";

// studylog-lab setup：対話で、書き出し先の記録・Chrome拡張機能との連携登録 → 書き出しを待つ → 連携するAIを選んで登録 → 読めるかの確認、までを行う。
// AIへの登録は、利用者が選んだAIだけ、そのAI自身の登録コマンド（例: claude mcp add）で行う。AIの設定ファイルを直接書き換えない。
// 対話しない使い方: studylog-lab setup --default --ai claude,codex --no-wait

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const readline = require("node:readline");
const { spawnSync } = require("node:child_process");

const SERVER_NAME = "studylog-lab";

// 連携できるAI。register は MCP サーバーの起動コマンド（command, args）を受けて、登録コマンドの引数を返す。
// unregister は同じ名前の古い登録を外す引数（無ければ add が上書きする）。
const AIS = Object.freeze([
  {
    id: "claude", label: "Claude Code", bin: "claude",
    unregister: () => ["mcp", "remove", "--scope", "user", SERVER_NAME],
    register: (command, args) => ["mcp", "add", "--scope", "user", SERVER_NAME, "--", command, ...args],
    restart: "Claude Code を起動し直す（新しい会話を始める）"
  },
  {
    id: "codex", label: "Codex CLI", bin: "codex",
    unregister: () => ["mcp", "remove", SERVER_NAME],
    register: (command, args) => ["mcp", "add", SERVER_NAME, "--", command, ...args],
    restart: "Codex を起動し直す"
  },
  {
    id: "antigravity", label: "Antigravity CLI", bin: "agy",
    unregister: null,
    register: (command, args) => ["mcp", "add", SERVER_NAME, "--", command, ...args],
    restart: "Antigravity を起動し直す"
  },
  {
    id: "gemini", label: "Gemini CLI", bin: "gemini",
    unregister: () => ["mcp", "remove", "--scope", "user", SERVER_NAME],
    register: (command, args) => ["mcp", "add", "--scope", "user", SERVER_NAME, command, ...args],
    restart: "Gemini CLI を起動し直す"
  }
]);

// PATH から実行ファイルを探す（Windows は拡張子つきも見る）。
function findExecutable(bin, envPath = process.env.PATH || "") {
  const extensions = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";").concat("") : [""];
  for (const dir of envPath.split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(dir, bin + extension.toLowerCase());
      const upper = path.join(dir, bin + extension);
      for (const file of new Set([candidate, upper])) {
        try {
          const stat = fs.statSync(file);
          if (stat.isFile() && (process.platform === "win32" || (stat.mode & 0o111))) return file;
        } catch {}
      }
    }
  }
  return null;
}

// 端末にドラッグ＆ドロップした場所は、引用符や \ でのエスケープが付くことがあるので外す。
function cleanPathInput(value) {
  let text = String(value || "").trim();
  if (/^(['"]).*\1$/.test(text)) text = text.slice(1, -1);
  else if (process.platform !== "win32") text = text.replace(/\\(.)/g, "$1");
  text = text.replace(/^file:\/\//, "");
  try { text = decodeURIComponent(text); } catch {}
  return text.replace(/^~(?=$|[\\/])/, os.homedir());
}

// 1行ずつ読む。先に届いた行も取りこぼさない。入力が終わったら空の答えを返す。
// terminal: false にして端末側の標準エコー・行編集・IME をそのまま使う（output なしの raw mode だと入力文字が画面に出ない）。
function lineReader(input) {
  const queue = [];
  const waiting = [];
  let ended = false;
  const rl = readline.createInterface({ input, terminal: false });
  rl.on("line", (line) => { const next = waiting.shift(); if (next) next(line); else queue.push(line); });
  rl.on("close", () => { ended = true; while (waiting.length) waiting.shift()(null); });
  return {
    next() {
      if (queue.length) return Promise.resolve(queue.shift());
      if (ended) return Promise.resolve(null);
      return new Promise((resolve) => waiting.push(resolve));
    },
    // 待っている行の受け取りを取り消す（ファイルが先にできたとき）。
    cancel(resolve) { const index = waiting.indexOf(resolve); if (index >= 0) waiting.splice(index, 1); },
    nextCancelable() {
      if (queue.length) return { promise: Promise.resolve(queue.shift()), cancel() {} };
      if (ended) return { promise: Promise.resolve(null), cancel() {} };
      let resolver;
      const promise = new Promise((resolve) => { resolver = resolve; waiting.push(resolve); });
      return { promise, cancel: () => this.cancel(resolver) };
    },
    close() { rl.close(); }
  };
}

function parseArgs(argv) {
  const options = { folder: null, useDefault: false, ai: null, wait: true, extensionIds: [] };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--folder" || arg === "--path") options.folder = argv[++index];
    else if (arg.startsWith("--folder=")) options.folder = arg.slice(9);
    else if (arg.startsWith("--path=")) options.folder = arg.slice(7);
    else if (arg === "--default") options.useDefault = true;
    else if (arg === "--ai") options.ai = argv[++index];
    else if (arg.startsWith("--ai=")) options.ai = arg.slice(5);
    else if (arg === "--extension-id") options.extensionIds.push(...String(argv[++index] || "").split(",").map((v) => v.trim()).filter(Boolean));
    else if (arg.startsWith("--extension-id=")) options.extensionIds.push(...arg.slice(15).split(",").map((v) => v.trim()).filter(Boolean));
    else if (arg === "--no-wait") options.wait = false;
    else if (!arg.startsWith("-") && !options.folder) options.folder = arg;
  }
  if (options.ai !== null) options.ai = String(options.ai).split(",").map((value) => value.trim()).filter(Boolean);
  return options;
}

async function setup(argv, io) {
  const { out, input, cli } = io;
  const options = parseArgs(argv);
  const lines = lineReader(input);
  const say = (text = "") => out.write(`${text}\n`);
  // 入力が終わっていたら null を返す（貼り付けで実行して標準入力が無いときなど）。
  const askRaw = async (question) => { out.write(question); const answer = await lines.next(); if (answer === null) out.write("\n"); return answer; };
  const ask = async (question) => (await askRaw(question)) ?? "";
  const yes = (answer, fallback = true) => answer.trim() === "" ? fallback : /^(y|yes|はい|ok)$/i.test(answer.trim());

  try {
    say("STUDYLOG-LAB を AI と連携します。");
    say("");

    // 1. 書き出し先のパス
    say("[1/3] 書き出し先のパス");
    say("  スタログの学習データを書き出す場所を決めます（拡張機能の「保存の設定」とは独立しています）。");
    let file = null;
    const recorded = cli.readConfig().file;
    if (options.folder) file = cli.recordTarget(cleanPathInput(options.folder));
    else if (options.useDefault) file = cli.defaultFile();
    else if (recorded && (fs.existsSync(recorded) || fs.existsSync(path.dirname(recorded)))) {
      const answer = await ask(`  前回の保存先を使いますか？ ${recorded} [Y/n] `);
      if (yes(answer)) file = recorded;
    }
    while (!file) {
      const answer = await askRaw(`  書き出し先のフォルダーまたは .json ファイルのパス（空で Enter なら ${cli.defaultFile()}）: `);
      if (answer === null) throw new cli.UserError("書き出し先が入力されませんでした。`studylog-lab setup` をもう一度実行してください。");
      if (answer.trim() === "") { file = cli.defaultFile(); break; }
      try { file = cli.recordTarget(cleanPathInput(answer)); }
      catch (error) { if (!(error instanceof cli.UserError)) throw error; say(`  ${error.message}`); }
    }
    cli.writeConfig({ file });
    const host = cli.registerNativeHost({ extensionIds: options.extensionIds });
    say(`  記録しました: ${file}`);
    if (host.browsers.length) say(`  Chrome拡張機能との連携を登録しました（${host.browsers.join("・")}）`);

    // まだ書き出しが無ければ、できるまで待つ（Enter で待たずに進む）。
    if (!fs.existsSync(file) && options.wait) {
      say("");
      say("  この場所にはまだ書き出しがありません。次を確かめてください。");
      say("  - 拡張機能が最新か（更新直後は chrome://extensions で再読み込みを1回押してください）");
      say("  - Chrome でスタログ、または拡張機能のダッシュボードを開いたか");
      say("  書き出されるのを待っています…（Enter で待たずに進む）");
      const pending = lines.nextCancelable();
      const appeared = await new Promise((resolve) => {
        const timer = setInterval(() => { if (fs.existsSync(file)) { clearInterval(timer); pending.cancel(); resolve(true); } }, 500);
        pending.promise.then(() => { clearInterval(timer); resolve(fs.existsSync(file)); });
      });
      say(appeared ? "  書き出しを見つけました。" : "  待たずに進みます。書き出しは、あとからでも自動で読まれます。");
    }
    say("");

    // 2. 連携するAI
    say("[2/3] 連携するAI");
    const found = AIS.map((ai) => ({ ...ai, path: findExecutable(ai.bin) }));
    let chosen;
    if (options.ai) {
      const unknown = options.ai.filter((id) => !AIS.some((ai) => ai.id === id) && id !== "none");
      if (unknown.length) throw new cli.UserError(`知らないAIです: ${unknown.join(", ")}（選べるもの: ${AIS.map((ai) => ai.id).join(", ")}）`);
      chosen = found.filter((ai) => options.ai.includes(ai.id));
    } else {
      found.forEach((ai, index) => say(`  ${index + 1}) ${ai.label.padEnd(16)} ${ai.path ? "見つかりました" : "入っていません"}`));
      const installed = found.filter((ai) => ai.path);
      const fallback = installed.length ? installed.map((ai) => found.indexOf(ai) + 1).join(",") : "なし";
      for (;;) {
        const answer = await askRaw(`  連携するものの番号をカンマ区切りで（0 で連携しない。Enter で ${fallback}）: `);
        // 入力が無い（人が答えていない）ときは、どれにも登録しない。
        if (answer === null) { chosen = []; break; }
        const text = answer.trim();
        if (text === "") { chosen = installed; break; }
        if (text === "0") { chosen = []; break; }
        const numbers = text.split(/[,\s、]+/).filter(Boolean).map(Number);
        if (numbers.every((number) => Number.isInteger(number) && number >= 1 && number <= found.length)) {
          chosen = [...new Set(numbers)].map((number) => found[number - 1]);
          break;
        }
        say(`  1〜${found.length} の番号で入力してください。`);
      }
    }
    const server = cli.serverCommand();
    const registered = [];
    for (const ai of chosen) {
      if (!ai.path) { say(`  ${ai.label}: 入っていないので飛ばしました。`); continue; }
      if (ai.unregister) spawnSync(ai.path, ai.unregister(), { encoding: "utf8", shell: process.platform === "win32" });
      const result = spawnSync(ai.path, ai.register(server.command, server.args), { encoding: "utf8", shell: process.platform === "win32" });
      if (result.status === 0) { registered.push(ai); say(`  ${ai.label}: 登録しました。`); }
      else say(`  ${ai.label}: 登録できませんでした。${String(result.stderr || result.stdout || result.error?.message || "").trim().split("\n").slice(-2).join(" ")}`);
    }
    if (!chosen.length) say("  連携は行いませんでした。あとで `studylog-lab setup` をもう一度実行すると選べます。");
    say("");

    // 3. 確認
    say("[3/3] 確認");
    const check = cli.selfCheck();
    if (check.ok) {
      say(`  読めました。課題 ${check.reports}件（未対応 ${check.pending}件）・最後に取得: ${check.lastSync || "不明"}`);
    } else say(`  ${check.message}`);
    say("");
    if (registered.length) {
      const when = check.ok ? "" : "書き出しができたあと、";
      say(`完了しました。${registered.map((ai) => ai.restart).join("・")}と、${when}AI がスタログの課題・返信・時間割などを読めるようになります。`);
      say("例:「今週の未対応の課題は？」「先生からの新しい返信をまとめて」");
    } else say("完了しました。");
    say("データは、スタログを開いて取得したとき（と、手動完了・既読などを変えたとき）に新しくなります。");
    say("AI が読んだ内容は、その AI の提供元に送られます。");
    return 0;
  } finally {
    lines.close();
  }
}

module.exports = { AIS, findExecutable, cleanPathInput, parseArgs, setup };
