const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");

// studylog-lab setup の対話を、端末で人が答えるのと同じ順に確かめる。
// AI のコマンド（claude・agy・gemini）は、受け取った引数を記録するだけの偽物を PATH に置く。本物の設定には触れない。
if (process.platform === "win32") { console.log("studylog-lab setup smoke test: skipped (Windows)"); process.exit(0); }
const CLI = fs.realpathSync(path.resolve(__dirname, "..", "cli", "studylog-lab.cjs"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-lab-setup-"));
const bin = path.join(work, "bin");
const home = path.join(work, "home");
const nativeDir = path.join(work, "native-hosts");
const folder = path.join(work, "スタログ の保存先");
const FILE = path.join(folder, "studylog-lab-agent-data.json");
const DEFAULT_FILE = path.join(home, "studylog-lab-agent-data.json");
fs.mkdirSync(bin);
fs.mkdirSync(folder);
const log = (name) => path.join(work, `${name}.log`);
const fake = (name, { fail = false } = {}) => {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${log(name)}"\necho --- >> "${log(name)}"\n${fail ? 'echo "設定ファイルが壊れています" >&2\nexit 1\n' : ""}`);
  fs.chmodSync(path.join(bin, name), 0o755);
};
const calls = (name) => fs.existsSync(log(name)) ? fs.readFileSync(log(name), "utf8").split("---\n").filter(Boolean).map((block) => block.trim().split("\n")) : [];
fake("claude");
fake("agy");
// PATH には偽の AI と sh だけを置く（本物の claude などが見つからないように）。
const env = { ...process.env, STUDYLOG_LAB_HOME: home, STUDYLOG_LAB_NATIVE_HOSTS_DIR: nativeDir, PATH: `${bin}:/usr/bin:/bin` };
delete env.STUDYLOG_LAB_FILE;

const context = { JSON, Date, Number, TextEncoder };
context.globalThis = context;
for (const file of ["rules/backup-rules.js", "rules/task-rules.js", "rules/digest-rules.js", "rules/agent-export-rules.js"]) vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
const exported = JSON.stringify(context.StudylogAgentExportRules.buildExport({
  studylogBridgeSnapshotV1: {
    academicYear: 2026, collectedAt: "2026-12-11T01:00:00.000Z",
    reports: [
      { academicYear: 2026, classId: "10", directoryId: "1", kind: "課題", title: "課題1", href: "/r/1", status: "未提出" },
      { academicYear: 2026, classId: "10", directoryId: "2", kind: "課題", title: "課題2", href: "/r/2", status: "提出済 (80点)" },
      { academicYear: 2026, classId: "11", directoryId: "3", kind: "テスト", title: "小テスト", href: "/r/3", status: "未受験" }
    ]
  }
}));

// 対話の相手。表示を待ってから答える。
function session(args = []) {
  const child = spawn(process.execPath, [CLI, "setup", ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  return {
    get output() { return output; },
    async expect(pattern, timeout = 8000) {
      const start = Date.now();
      while (!pattern.test(output)) {
        if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${pattern}\n--- output ---\n${output}\n--- stderr ---\n${errors}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    },
    answer(text) { child.stdin.write(`${text}\n`); },
    async finish() { child.stdin.end(); const code = await exited; return { code, output, errors }; }
  };
}

(async () => {
  try {
    // 1回目：フォルダーをドラッグ＆ドロップ（引用符つき）で入れ、書き出しができるのを待ち、見つかった AI をすべて登録する。
    let s = session();
    await s.expect(/書き出し先のフォルダーまたは \.json ファイルのパス/);
    s.answer(`'${folder}'`);
    await s.expect(/書き出されるのを待っています/);
    fs.writeFileSync(FILE, exported);
    await s.expect(/書き出しを見つけました/);
    await s.expect(/1\) Claude Code\s+見つかりました/);
    assert.match(s.output, /2\) Codex CLI\s+入っていません/);
    assert.match(s.output, /3\) Antigravity CLI\s+見つかりました/);
    assert.match(s.output, /Enter で 1,3/);
    s.answer("");
    let result = await s.finish();
    assert.equal(result.code, 0, result.errors);
    assert.match(result.output, /Chrome拡張機能との連携を登録しました/);
    assert.match(result.output, /Claude Code: 登録しました/);
    assert.match(result.output, /Antigravity CLI: 登録しました/);
    assert.match(result.output, /課題 3件（未対応 2件）/);
    assert.match(result.output, /完了しました/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).file, FILE);
    assert.ok(fs.existsSync(path.join(nativeDir, "com.studyloglab.cli.json")), "native host manifest is created");

    // claude は古い登録を外してから、user スコープで登録する。起動コマンドは node とこのファイルの絶対パス。
    const claude = calls("claude");
    assert.deepEqual(claude[0], ["mcp", "remove", "--scope", "user", "studylog-lab"]);
    assert.deepEqual(claude[1], ["mcp", "add", "--scope", "user", "studylog-lab", "--", process.execPath, CLI, "mcp"]);
    assert.deepEqual(calls("agy"), [["mcp", "add", "studylog-lab", "--", process.execPath, CLI, "mcp"]]);

    // 登録されたコマンドで、実際に MCP として読める。
    const [command, ...commandArgs] = claude[1].slice(6);
    const mcp = spawnSync(command, commandArgs, {
      env: { STUDYLOG_LAB_HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8",
      input: [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_data", arguments: { path: "data.studylogBridgeSnapshotV1.reports", where: { taskState: "pending" } } } }
      ].map((message) => JSON.stringify(message)).join("\n") + "\n"
    });
    const replies = mcp.stdout.trim().split("\n").map((line) => JSON.parse(line));
    assert.equal(replies[1].result.structuredContent.matched, 2, mcp.stderr);

    // 2回目：前回の保存先をそのまま使い、番号で選ぶ。入っていない AI は飛ばし、失敗した AI は理由を出す。
    fake("gemini", { fail: true });
    fs.rmSync(log("claude"));
    s = session();
    await s.expect(/前回の保存先を使いますか？/);
    s.answer("");
    await s.expect(/連携するものの番号/);
    s.answer("x");
    await s.expect(/1〜4 の番号で入力してください/);
    s.answer("2, 4");
    result = await s.finish();
    assert.equal(result.code, 0, result.errors);
    assert.match(result.output, /Codex CLI: 入っていないので飛ばしました/);
    assert.match(result.output, /Gemini CLI: 登録できませんでした。設定ファイルが壊れています/);
    assert.doesNotMatch(result.output, /書き出されるのを待っています/, "no waiting when the export exists");
    assert.equal(calls("claude").length, 0, "unselected AIs are not touched");
    assert.deepEqual(calls("gemini").at(-1), ["mcp", "add", "--scope", "user", "studylog-lab", process.execPath, CLI, "mcp"]);

    // 0 で連携しない。
    s = session();
    await s.expect(/前回の保存先を使いますか？/);
    s.answer("y");
    await s.expect(/連携するものの番号/);
    s.answer("0");
    result = await s.finish();
    assert.match(result.output, /連携は行いませんでした/);
    assert.equal(calls("claude").length, 0);

    // 人が答えていない（標準入力が無い）ときは、どの AI にも登録しない。
    fs.rmSync(path.join(home, "config.json"));
    result = spawnSync(process.execPath, [CLI, "setup", folder], { env, encoding: "utf8", input: "" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /連携は行いませんでした/);
    assert.equal(calls("claude").length, 0, "no answer, no registration");

    // 書き出し先が入力されなければ、止まって理由を言う。
    fs.rmSync(path.join(home, "config.json"));
    result = spawnSync(process.execPath, [CLI, "setup"], { env, encoding: "utf8", input: "" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /書き出し先が入力されませんでした/);

    // 空で Enter すると既定のパスが使われる。無いフォルダーは受け付けず、もう一度聞く。
    s = session();
    await s.expect(/書き出し先のフォルダーまたは \.json ファイルのパス/);
    s.answer(path.join(work, "無いフォルダー"));
    await s.expect(/というフォルダーはありません/);
    s.answer("");
    await s.expect(/記録しました/);
    assert.match(s.output, new RegExp(DEFAULT_FILE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    s.answer("");
    s.answer("0");
    result = await s.finish();
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).file, DEFAULT_FILE);

    // 対話しない使い方（--folder と --default）。
    result = spawnSync(process.execPath, [CLI, "setup", "--folder", folder, "--ai", "claude", "--no-wait"], { env, encoding: "utf8", input: "" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Claude Code: 登録しました/);
    assert.equal(calls("claude").length, 2);
    result = spawnSync(process.execPath, [CLI, "setup", "--default", "--ai", "none", "--no-wait"], { env, encoding: "utf8", input: "" });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).file, DEFAULT_FILE);
    result = spawnSync(process.execPath, [CLI, "setup", "--folder", folder, "--ai", "chatgpt"], { env, encoding: "utf8", input: "" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /知らないAIです: chatgpt/);

    // 実際の端末（PTY）でも、入力した半角英数字と Backspace が画面に表示され、最後まで進める。
    if (spawnSync("python3", ["-c", "import pty"], { encoding: "utf8" }).status === 0) {
      const ptyHome = path.join(work, "pty-home");
      const ptyNativeDir = path.join(work, "pty-native-hosts");
      const ptyScript = [
        "import os, pty, select, subprocess, sys, time",
        "master, slave = pty.openpty()",
        "proc = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, close_fds=True)",
        "os.close(slave)",
        "out = bytearray()",
        "def read_until(marker, timeout=8.0):",
        "    end = time.time() + timeout",
        "    while time.time() < end:",
        "        if marker in out: return True",
        "        if select.select([master], [], [], 0.05)[0]:",
        "            try:",
        "                chunk = os.read(master, 4096)",
        "                if not chunk: break",
        "                out.extend(chunk)",
        "            except OSError:",
        "                break",
        "    return marker in out",
        "assert read_until('書き出し先のフォルダーまたは .json ファイルのパス'.encode('utf-8')), out.decode('utf-8', 'replace')",
        "os.write(master, b'\\r')",
        "assert read_until('連携するものの番号'.encode('utf-8')), out.decode('utf-8', 'replace')",
        "os.write(master, b'9\\x7f0\\r')",
        "assert read_until('完了しました'.encode('utf-8')), out.decode('utf-8', 'replace')",
        "code = proc.wait(timeout=8)",
        "while select.select([master], [], [], 0.05)[0]:",
        "    try:",
        "        chunk = os.read(master, 4096)",
        "        if not chunk: break",
        "        out.extend(chunk)",
        "    except OSError:",
        "        break",
        "os.close(master)",
        "sys.stdout.buffer.write(out)",
        "sys.exit(code)"
      ].join("\n");
      const ptyResult = spawnSync("python3", ["-c", ptyScript, process.execPath, CLI, "setup", "--no-wait"], {
        env: { ...env, STUDYLOG_LAB_HOME: ptyHome, STUDYLOG_LAB_NATIVE_HOSTS_DIR: ptyNativeDir },
        encoding: "utf8"
      });
      assert.equal(ptyResult.status, 0, `${ptyResult.stderr}\n--- stdout ---\n${ptyResult.stdout}`);
      const afterAiPrompt = ptyResult.stdout.slice(ptyResult.stdout.indexOf("連携するものの番号"));
      const echoLine = afterAiPrompt.split(/\r?\n/)[0];
      assert.match(echoLine, /:\s*9[\s\S]*0/, `typed digits should echo on prompt line: ${JSON.stringify(echoLine)}`);
      assert.match(afterAiPrompt, /連携は行いませんでした/);
    }

    console.log("studylog-lab setup smoke test: ok");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
