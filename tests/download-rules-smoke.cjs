const assert = require("node:assert/strict");
require("../rules/download-rules.js");

const rules = globalThis.StudylogDownloadRules;
// fetch がヘッダーを返す形（1バイトを1文字）にする。
const raw = (bytes) => Buffer.from(bytes).toString("latin1");
const utf8 = (text) => raw(Buffer.from(text, "utf8"));
// 「表.pdf」の Shift_JIS。2バイト目が "\"（0x5C）になる。
const sjisHyo = raw([0x95, 0x5c, 0x2e, 0x70, 0x64, 0x66]);
// 「資料.pdf」の Shift_JIS。
const sjisShiryo = raw([0x8e, 0x91, 0x97, 0xbf, 0x2e, 0x70, 0x64, 0x66]);

assert.equal(rules.dispositionName("attachment; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf"), "資料.pdf");
assert.equal(rules.dispositionName("attachment; filename=\"old.pdf\"; filename*=UTF-8''%E8%B3%87%E6%96%99.pdf"), "資料.pdf", "filename* wins");
assert.equal(rules.dispositionName("attachment; filename*=Shift_JIS''%8E%91%97%BF.pdf"), "資料.pdf");
assert.equal(rules.dispositionName(`attachment; filename="${utf8("第1回 資料.pdf")}"`), "第1回 資料.pdf", "raw UTF-8");
assert.equal(rules.dispositionName(`attachment; filename="${sjisShiryo}"`), "資料.pdf", "raw Shift_JIS");
assert.equal(rules.dispositionName(`attachment; filename="${sjisHyo}"`), "表.pdf", "a Shift_JIS trail byte is not an escape");
assert.equal(rules.dispositionName('attachment; filename="%E8%B3%87%E6%96%99.pdf"'), "資料.pdf", "percent encoded");
assert.equal(rules.dispositionName(`attachment; filename="=?UTF-8?B?${Buffer.from("資料.pdf").toString("base64")}?="`), "資料.pdf", "RFC 2047");
assert.equal(rules.dispositionName("attachment; filename=plain.zip"), "plain.zip");
assert.equal(rules.dispositionName('inline; filename="a\\"b.txt"'), 'a"b.txt');
assert.equal(rules.dispositionName('attachment; filename="../../etc/passwd"'), "passwd", "no path from the server");
assert.equal(rules.dispositionName("attachment"), "");
assert.equal(rules.dispositionName(null), "");

assert.equal(rules.extensionForMime("application/pdf; charset=binary"), ".pdf");
assert.equal(rules.extensionForMime("application/octet-stream"), "");

assert.equal(rules.fileSystemName("資料.pdf"), "資料.pdf");
assert.equal(rules.fileSystemName("資料.pdf", 2), "資料 (2).pdf");
assert.equal(rules.fileSystemName("README", 1), "README (1)");
assert.equal(rules.fileSystemName("a/b:c?.pdf"), "a_b_c_.pdf");
assert.equal(rules.fileSystemName(".."), "__");
assert.equal(rules.fileSystemName("~tmp~"), "_tmp_");
assert.equal(rules.fileSystemName("資​料.pdf"), "資料.pdf", "invisible format characters are removed");
const long = rules.fileSystemName(`${"資".repeat(180)}.pdf`, 12);
assert(Buffer.byteLength(long) <= 230 && long.endsWith(" (12).pdf"), "long Japanese names fit the file system and keep the number and extension");

console.log("download rules smoke test: ok");
