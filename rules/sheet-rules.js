(() => {
  "use strict";

  // 表（1行目が見出しの文字列の2次元配列）を、表計算ソフト向けの形にする。
  //   - tsvText / htmlTable … クリップボード用。Excel・Googleスプレッドシートに貼り付けると列に分かれる。
  //   - xlsx … Excel 形式（.xlsx）のファイル。Googleスプレッドシートでもそのまま開ける。
  // .xlsx は XML を zip にまとめたもの。外部ライブラリは使わず、必要な部品だけを書く。

  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const MAX_CELL = 32767; // Excel の1セルの上限
  const MAX_SHEET_NAME = 31;
  const NUMBER = /^(?:0|[1-9]\d{0,14})(?:\.\d+)?$/;

  const text = (value) => String(value ?? "");

  // ── クリップボード ─────────────────────────────────
  // タブ・改行・引用符を含むセルは引用符で囲む（Excel の貼り付けと同じ規則）。
  function tsvText(rows) {
    return rows.map((values) => values.map((value) => {
      const cell = text(value);
      return /[\t\r\n"]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
    }).join("\t")).join("\r\n") + "\r\n";
  }

  const htmlEscape = (value) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);

  // 貼り付け先はTSVよりHTMLの表を優先して読む。セル内の改行を保ち、Excel が「1-2」などを日付に変えないよう文字列として渡す。
  function htmlTable(rows) {
    const cell = (value, tag) => {
      const body = htmlEscape(text(value)).replace(/\r\n?|\n/g, "<br>");
      const style = NUMBER.test(text(value)) ? "" : ' style="mso-number-format:\'\\@\'"';
      return `<${tag}${style}>${body}</${tag}>`;
    };
    const [head = [], ...body] = rows;
    return `<meta charset="utf-8"><style>br{mso-data-placement:same-cell}td,th{vertical-align:top}</style><table>`
      + `<thead><tr>${head.map((value) => cell(value, "th")).join("")}</tr></thead>`
      + `<tbody>${body.map((values) => `<tr>${values.map((value) => cell(value, "td")).join("")}</tr>`).join("")}</tbody></table>`;
  }

  // ── シート名 ─────────────────────────────────────
  // Excel のシート名は31文字まで、[]:*?/\ を使えず、先頭と末尾に ' を置けない。大文字小文字を区別せず重複できない。
  function sheetNames(names) {
    const used = new Set();
    return names.map((name) => {
      const base = Array.from(text(name).replace(/[[\]:*?/\\\u0000-\u001f]/g, "_").replace(/^'+|'+$/g, "").trim() || "Sheet");
      let candidate = base.slice(0, MAX_SHEET_NAME).join("");
      for (let index = 2; used.has(candidate.toLowerCase()); index += 1) {
        const suffix = ` (${index})`;
        candidate = base.slice(0, MAX_SHEET_NAME - suffix.length).join("") + suffix;
      }
      used.add(candidate.toLowerCase());
      return candidate;
    });
  }

  // ── シートの XML ──────────────────────────────────
  const xmlEscape = (value) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);

  // XML に書けない制御文字と、対になっていないサロゲートを除く。
  const cellText = (value) => text(value).replace(/\r\n?/g, "\n").slice(0, MAX_CELL)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "");

  function columnName(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name;
  }

  // 全角の文字は半角2文字分として、一番長い行の幅を測る。
  function displayWidth(value) {
    return Math.max(0, ...text(value).split("\n").map((line) => {
      let width = 0;
      for (const char of line) width += char.codePointAt(0) > 0x2e7f ? 2 : 1;
      return width;
    }));
  }

  // 列幅は内容から決める。長い文章の列は60文字分で折り返す。
  function columnWidths(rows) {
    const widths = [];
    rows.slice(0, 500).forEach((values, rowIndex) => values.forEach((value, index) => {
      const width = displayWidth(value) + (rowIndex === 0 ? 4 : 2);
      widths[index] = Math.max(widths[index] || 0, width);
    }));
    return widths.map((width) => Math.min(60, Math.max(6, width)));
  }

  const STYLE_BODY = 1;
  const STYLE_HEAD = 2;

  function sheetXml(rows, selected) {
    const width = Math.max(1, ...rows.map((values) => values.length));
    const lastCell = `${columnName(width - 1)}${Math.max(1, rows.length)}`;
    const cols = columnWidths(rows).map((value, index) => `<col min="${index + 1}" max="${index + 1}" width="${value}" customWidth="1"/>`).join("");
    const data = rows.map((values, rowIndex) => {
      const style = rowIndex === 0 ? STYLE_HEAD : STYLE_BODY;
      const cells = values.map((value, index) => {
        const ref = `${columnName(index)}${rowIndex + 1}`;
        const content = cellText(value);
        if (!content) return `<c r="${ref}" s="${style}"/>`;
        if (rowIndex > 0 && NUMBER.test(content)) return `<c r="${ref}" s="${style}"><v>${content}</v></c>`;
        return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(content)}</t></is></c>`;
      }).join("");
      return `<row r="${rowIndex + 1}">${cells}</row>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
      + `<dimension ref="A1:${lastCell}"/>`
      + `<sheetViews><sheetView${selected ? ' tabSelected="1"' : ""} workbookViewId="0">`
      + `<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>`
      + `</sheetView></sheetViews>`
      + `<sheetFormatPr defaultRowHeight="18"/>`
      + `<cols>${cols}</cols>`
      + `<sheetData>${data}</sheetData>`
      + (rows.length ? `<autoFilter ref="A1:${lastCell}"/>` : "")
      + `</worksheet>`;
  }

  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
    + `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<fonts count="2"><font><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font>`
    + `<font><b/><sz val="11"/><name val="游ゴシック"/><family val="3"/><charset val="128"/></font></fonts>`
    + `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>`
    + `<fill><patternFill patternType="solid"><fgColor rgb="FFEEF1F5"/><bgColor indexed="64"/></patternFill></fill></fills>`
    + `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>`
    + `<border><left/><right/><top/><bottom style="thin"><color rgb="FFB8C0CC"/></bottom><diagonal/></border></borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>`
    + `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>`
    + `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs>`
    + `<cellStyles count="1"><cellStyle name="標準" xfId="0" builtinId="0"/></cellStyles>`
    + `</styleSheet>`;

  function workbookParts(sheets) {
    const names = sheetNames(sheets.map((sheet) => sheet.name));
    const quoted = (name) => `'${name.replace(/'/g, "''")}'`;
    const filters = sheets.map((sheet, index) => {
      if (!sheet.rows.length) return "";
      const width = Math.max(1, ...sheet.rows.map((values) => values.length));
      return `<definedName name="_xlnm._FilterDatabase" localSheetId="${index}" hidden="1">${xmlEscape(quoted(names[index]))}!$A$1:$${columnName(width - 1)}$${sheet.rows.length}</definedName>`;
    }).join("");
    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`
      + `<bookViews><workbookView activeTab="0"/></bookViews>`
      + `<sheets>${names.map((name, index) => `<sheet name="${xmlEscape(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>`
      + (filters ? `<definedNames>${filters}</definedNames>` : "")
      + `</workbook>`;
    const relation = (id, type, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
    const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + sheets.map((_, index) => relation(`rId${index + 1}`, "worksheet", `worksheets/sheet${index + 1}.xml`)).join("")
      + relation(`rId${sheets.length + 1}`, "styles", "styles.xml")
      + `</Relationships>`;
    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + relation("rId1", "officeDocument", "xl/workbook.xml")
      + `</Relationships>`;
    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`
      + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>`
      + `<Default Extension="xml" ContentType="application/xml"/>`
      + `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>`
      + sheets.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")
      + `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`
      + `</Types>`;
    return [
      { name: "[Content_Types].xml", data: contentTypes },
      { name: "_rels/.rels", data: rootRels },
      { name: "xl/workbook.xml", data: workbook },
      { name: "xl/_rels/workbook.xml.rels", data: workbookRels },
      { name: "xl/styles.xml", data: STYLES },
      ...sheets.map((sheet, index) => ({ name: `xl/worksheets/sheet${index + 1}.xml`, data: sheetXml(sheet.rows, index === 0) }))
    ];
  }

  // ── zip ──────────────────────────────────────────
  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // 圧縮できない環境では、圧縮せずに格納する（どちらも正しい zip になる）。
  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== "function") return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      return null;
    }
  }

  async function zip(files, now = new Date()) {
    const encoder = new TextEncoder();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const date = ((Math.max(1980, now.getFullYear()) - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
      const name = encoder.encode(file.name);
      const raw = encoder.encode(file.data);
      const packed = await deflateRaw(raw);
      const method = packed && packed.length < raw.length ? 8 : 0;
      const body = method ? packed : raw;
      const crc = crc32(raw);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // ファイル名は UTF-8
      local.setUint16(8, method, true);
      local.setUint16(10, time, true);
      local.setUint16(12, date, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, body.length, true);
      local.setUint32(22, raw.length, true);
      local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, body);
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x0800, true);
      entry.setUint16(10, method, true);
      entry.setUint16(12, time, true);
      entry.setUint16(14, date, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, body.length, true);
      entry.setUint32(24, raw.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      central.push(new Uint8Array(entry.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const centralSize = central.reduce((total, part) => total + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    const all = [...parts, ...central, new Uint8Array(end.buffer)];
    const output = new Uint8Array(all.reduce((total, part) => total + part.length, 0));
    let position = 0;
    for (const part of all) {
      output.set(part, position);
      position += part.length;
    }
    return output;
  }

  // sheets: [{ name, rows }]。rows の1行目を見出しにし、固定・太字・絞り込みを付ける。
  async function xlsx(sheets) {
    const list = sheets.length ? sheets : [{ name: "Sheet1", rows: [] }];
    return zip(workbookParts(list.map((sheet) => ({ name: sheet.name, rows: sheet.rows || [] }))));
  }

  function xlsxDataUrl(bytes) {
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    return `data:${XLSX_MIME};base64,${btoa(binary)}`;
  }

  globalThis.StudylogSheetRules = Object.freeze({ XLSX_MIME, tsvText, htmlTable, sheetNames, columnName, xlsx, xlsxDataUrl, crc32 });
})();
