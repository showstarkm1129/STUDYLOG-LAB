const assert = require("node:assert/strict");
const zlib = require("node:zlib");

// テスト用: 保存した .xlsx（zip）を開き、各シートを文字列の2次元配列に戻す。
// zip の構造（ローカルヘッダー・CRC・中央ディレクトリ）も確かめる。

function unzip(buffer) {
  const files = {};
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50, "zip has an end-of-central-directory record");
  const count = buffer.readUInt16LE(end + 10);
  let entry = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index += 1) {
    assert.equal(buffer.readUInt32LE(entry), 0x02014b50, "central directory entry");
    const nameLength = buffer.readUInt16LE(entry + 28);
    const name = buffer.toString("utf8", entry + 46, entry + 46 + nameLength);
    const local = buffer.readUInt32LE(entry + 42);
    assert.equal(buffer.readUInt32LE(local), 0x04034b50, `local header of ${name}`);
    const method = buffer.readUInt16LE(local + 8);
    const crc = buffer.readUInt32LE(local + 14);
    const size = buffer.readUInt32LE(local + 18);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const body = buffer.subarray(start, start + size);
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(data.length, buffer.readUInt32LE(local + 22), `size of ${name}`);
    assert.equal(zlib.crc32(data), crc, `CRC of ${name}`);
    files[name] = data.toString("utf8");
    entry += 46 + nameLength;
  }
  return files;
}

const unescape = (text) => text.replace(/&(lt|gt|quot|amp);/g, (_, name) => ({ lt: "<", gt: ">", quot: '"', amp: "&" })[name]);

function columnIndex(letters) {
  return [...letters].reduce((total, char) => total * 26 + char.charCodeAt(0) - 64, 0) - 1;
}

function readSheet(xml) {
  const rows = [];
  for (const [, letters, row, body = ""] of xml.matchAll(/<c r="([A-Z]+)(\d+)"[^>]*?(?:\/>|>(.*?)<\/c>)/gs)) {
    const value = body.match(/<v>(.*?)<\/v>/s)?.[1] ?? body.match(/<t[^>]*>(.*?)<\/t>/s)?.[1] ?? "";
    const cells = rows[Number(row) - 1] ||= [];
    cells[columnIndex(letters)] = unescape(value);
  }
  return rows.map((cells) => Array.from(cells, (cell) => cell ?? ""));
}

// { names: [シート名], sheets: [[...行]], files }
function readXlsx(buffer) {
  const files = unzip(buffer);
  for (const part of ["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/styles.xml"]) assert.ok(files[part], `${part} exists`);
  const names = [...files["xl/workbook.xml"].matchAll(/<sheet name="([^"]*)"/g)].map((match) => unescape(match[1]));
  const sheets = names.map((_, index) => readSheet(files[`xl/worksheets/sheet${index + 1}.xml`]));
  return { names, sheets, files };
}

const fromDataUrl = (url) => Buffer.from(url.slice(url.indexOf(",") + 1), "base64");

module.exports = { unzip, readSheet, readXlsx, fromDataUrl };
