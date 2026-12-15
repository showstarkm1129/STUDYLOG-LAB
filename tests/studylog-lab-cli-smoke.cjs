const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");

// studylog-lab コマンド（setup・json・index・path・native-host）と、読み取り専用の MCP サーバーを確かめる。
// 書き出しは拡張機能と同じ規則（rules/agent-export-rules.js）で作る。
const CLI = path.resolve(__dirname, "..", "cli", "studylog-lab.cjs");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "studylog-lab-cli-"));
const home = path.join(work, "home");
const nativeDir = path.join(work, "native-hosts");
const folder = path.join(work, "保存先");
fs.mkdirSync(folder);
// PATH に本物の AI のコマンドが無いようにする（setup が登録しに行かないように）。
const env = { ...process.env, STUDYLOG_LAB_HOME: home, STUDYLOG_LAB_NATIVE_HOSTS_DIR: nativeDir, PATH: "/usr/bin:/bin" };
delete env.STUDYLOG_LAB_FILE;
const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: "utf8" });

// CLI の固定拡張機能IDが manifest.json の key と一致することを確かめる。
const manifestKey = JSON.parse(fs.readFileSync(path.resolve(__dirname, "..", "manifest.json"), "utf8")).key;
const digest = crypto.createHash("sha256").update(Buffer.from(manifestKey, "base64")).digest();
const expectedExtensionId = [...digest.subarray(0, 16)].map((b) => String.fromCharCode(97 + (b >> 4)) + String.fromCharCode(97 + (b & 15))).join("");
assert.equal(require(CLI).DEFAULT_EXTENSION_ID, expectedExtensionId);

const context = { JSON, Date, Number, TextEncoder };
context.globalThis = context;
for (const file of ["rules/backup-rules.js", "rules/task-rules.js", "rules/digest-rules.js", "rules/agent-export-rules.js"]) vm.runInNewContext(fs.readFileSync(file, "utf8"), context);
const reports = [
  { academicYear: 2026, classId: "10", directoryId: "1", kind: "課題", title: "課題1", href: "/r/1", status: "未提出" },
  { academicYear: 2026, classId: "10", directoryId: "2", kind: "課題", title: "課題2", href: "/r/2", status: "提出済 (80点)" },
  { academicYear: 2026, classId: "11", directoryId: "3", kind: "テスト", title: "小テスト", href: "/r/3", status: "未受験" }
];
const exported = context.StudylogAgentExportRules.buildExport({
  studylogBridgeSnapshotV1: { academicYear: 2026, collectedAt: new Date().toISOString(), courses: [{ academicYear: 2026, classId: "10", name: "情報" }], reports },
  "studylogQuickMemoV1:course:10": "持ち物：電卓"
}, { extensionVersion: "9.9.9" });
const FILE = path.join(folder, "studylog-lab-agent-data.json");

(async () => {
  try {
    // 未設定のときは、何をすればよいかを言って失敗する。
    let result = run("index");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /setup/);

    // フォルダーを記録し、Native Messaging ホストも登録される。まだ書き出しが無いことも伝える。
    result = run("setup", folder);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /まだ書き出しがありません/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).file, FILE);
    assert.equal(run("path").stdout.trim(), FILE);
    const nativeManifest = JSON.parse(fs.readFileSync(path.join(nativeDir, "com.studyloglab.cli.json"), "utf8"));
    assert.deepEqual(nativeManifest.allowed_origins, [`chrome-extension://${expectedExtensionId}/`]);
    assert.ok(fs.existsSync(nativeManifest.path), "native host launcher exists");
    result = run("json");
    assert.equal(result.status, 1);
    assert.match(result.stderr, /見つかりません/);
    assert.equal(run("setup", path.join(work, "無いフォルダー")).status, 1, "a missing folder is refused");

    // native-host が長さ付きメッセージで受け取った書き出しを保存することを確かめる。
    const body = Buffer.from(JSON.stringify({ type: "export", data: exported }), "utf8");
    const header = Buffer.alloc(4);
    if (os.endianness() === "BE") header.writeUInt32BE(body.length, 0);
    else header.writeUInt32LE(body.length, 0);
    const hostResult = spawnSync(nativeManifest.path, [], { env: { PATH: "/usr/bin:/bin" }, input: Buffer.concat([header, body]) });
    assert.equal(hostResult.status, 0, String(hostResult.stderr || ""));
    const replyLen = os.endianness() === "BE" ? hostResult.stdout.readUInt32BE(0) : hostResult.stdout.readUInt32LE(0);
    const reply = JSON.parse(hostResult.stdout.subarray(4, 4 + replyLen).toString("utf8"));
    assert.equal(reply.ok, true);
    assert.equal(reply.file, FILE);
    result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), JSON.parse(JSON.stringify(exported)), "json prints the export as it is");
    const index = JSON.parse(run("index").stdout);
    assert.equal(index.file, FILE);
    assert.ok(index.hoursSinceExport >= 0 && index.hoursSinceExport < 1);
    assert.ok(index.readme.length && index.index.datasets.length);
    assert.equal(index.data, undefined, "index does not print the data");
    assert.equal(run("nonsense").status, 2);

    // 別の形式のファイルは読まない。
    const other = path.join(work, "other.json");
    fs.writeFileSync(other, JSON.stringify({ format: "studylog-backup" }));
    result = spawnSync(process.execPath, [CLI, "index"], { env: { ...env, STUDYLOG_LAB_FILE: other }, encoding: "utf8" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /STUDYLOG-LAB の書き出しではありません/);

    // MCP：初期化・道具の一覧・目次・絞り込み・未取得・知らないメソッド。
    const server = spawn(process.execPath, [CLI, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
    const pending = new Map();
    let buffer = "";
    server.stdout.setEncoding("utf8");
    server.stdout.on("data", (chunk) => {
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        pending.get(message.id)?.(message);
      }
    });
    let nextId = 1;
    const request = (method, params) => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 5000);
      pending.set(id, (message) => { clearTimeout(timer); resolve(message); });
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    const call = async (name, args) => (await request("tools/call", { name, arguments: args })).result;

    const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "studylog-lab");
    assert.ok(init.result.capabilities.tools);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const old = await request("initialize", { protocolVersion: "1999-01-01" });
    assert.equal(old.result.protocolVersion, "2025-06-18", "an unknown version gets the newest supported one");

    const tools = (await request("tools/list", {})).result.tools;
    assert.deepEqual(tools.map((tool) => tool.name), ["read_index", "read_data"]);
    assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && /not-collected/.test(tool.description)), "tools are read-only and explain missing data");

    const indexResult = await call("read_index", {});
    assert.equal(indexResult.isError, false);
    assert.equal(indexResult.structuredContent.extensionVersion, "9.9.9");
    const reportsPath = indexResult.structuredContent.index.datasets.find((item) => item.id === "reports").path;

    const pendingOnly = (await call("read_data", { path: reportsPath, where: { taskState: "pending" } })).structuredContent;
    assert.equal(pendingOnly.total, 3);
    assert.equal(pendingOnly.matched, 2);
    assert.deepEqual(pendingOnly.items.map((item) => item.title), ["課題1", "小テスト"]);
    const oneOf = (await call("read_data", { path: reportsPath, where: { classId: ["11"] }, limit: 1 })).structuredContent;
    assert.deepEqual(oneOf.items.map((item) => item.title), ["小テスト"]);
    const paged = (await call("read_data", { path: reportsPath, offset: 1, limit: 1 })).structuredContent;
    assert.equal(paged.items[0].title, "課題2");
    assert.equal(paged.hasMore, true);
    const memoPath = indexResult.structuredContent.index.datasets.find((item) => item.id === "memos").paths[0];
    assert.equal((await call("read_data", { path: memoPath })).structuredContent.value, "持ち物：電卓", "bracket paths from the index work");
    assert.equal((await call("read_data", { path: "data.studylogBridgeSnapshotV1.reports[0].title" })).structuredContent.value, "課題1");
    const missing = (await call("read_data", { path: "data.studylogBridgeSnapshotV1.timetableSlots" })).structuredContent;
    assert.equal(missing.found, false);
    assert.match(missing.note, /not-collected/);
    const bad = await call("read_data", { path: "data[" });
    assert.equal(bad.isError, true);
    assert.equal((await request("nope", {})).error.code, -32601);
    assert.ok((await request("ping", {})).result);

    server.stdin.end();
    await new Promise((resolve) => server.on("exit", resolve));
    console.log("studylog-lab cli smoke test: ok");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
})().catch((error) => { console.error(error); process.exit(1); });
