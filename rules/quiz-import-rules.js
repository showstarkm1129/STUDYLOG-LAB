(() => {
  "use strict";

  const MAX_TABLE_ROWS = 2000;
  const MAX_TABLE_COLS = 50;
  const QUESTION_MATCH_THRESHOLD = 0.55;

  const textOf = (value) => String(value ?? "");
  const normalizeText = (value) => textOf(value).normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
  const cleanLineEndings = (value) => textOf(value).replace(/\r\n?/g, "\n");

  function decodeText(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\ufeff/, "");
    } catch {
      return new TextDecoder("shift_jis").decode(bytes).replace(/^\ufeff/, "");
    }
  }

  function parseDelimited(text, delimiter = ",", maxRows = MAX_TABLE_ROWS) {
    const source = cleanLineEndings(text).replace(/^\ufeff/, "");
    if (!source) return [];
    const rows = [];
    let row = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < source.length && rows.length < maxRows; index++) {
      const char = source[index];
      if (quoted) {
        if (char === '"' && source[index + 1] === '"') {
          value += '"';
          index++;
        } else if (char === '"') {
          quoted = false;
        } else {
          value += char;
        }
      } else if (char === '"' && value === "") {
        quoted = true;
      } else if (char === delimiter) {
        row.push(value);
        value = "";
      } else if (char === "\n") {
        row.push(value);
        rows.push(row);
        row = [];
        value = "";
      } else {
        value += char;
      }
    }
    if (value !== "" || row.length) {
      row.push(value);
      rows.push(row);
    }
    // 末尾だけの空行を除く。
    while (rows.length && rows.at(-1).every((cell) => cell === "")) rows.pop();
    return rows;
  }

  function splitMarkdownRow(line) {
    const trimmed = line.trim();
    const inner = trimmed.replace(/^\|/, "").replace(/\|$/, "");
    const cells = [];
    let current = "";
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === "\\" && inner[i + 1] === "|") {
        current += "|";
        i++;
      } else if (inner[i] === "|") {
        cells.push(current.trim().replace(/<br\s*\/?>/gi, "\n"));
        current = "";
      } else {
        current += inner[i];
      }
    }
    cells.push(current.trim().replace(/<br\s*\/?>/gi, "\n"));
    return cells;
  }

  const isMarkdownSeparator = (cells) => cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, "")));

  function parseMarkdownTable(text) {
    const lines = cleanLineEndings(text).split("\n").map((line) => line.trim()).filter(Boolean);
    const tableLines = lines.filter((line) => line.includes("|"));
    if (tableLines.length < 2) return null;
    const rows = [];
    for (const line of tableLines) {
      const cells = splitMarkdownRow(line);
      if (isMarkdownSeparator(cells)) continue;
      rows.push(cells);
      if (rows.length >= MAX_TABLE_ROWS) break;
    }
    return rows.length ? rows : null;
  }

  function looksLikeCsv(rows) {
    if (!rows.length) return false;
    const lengths = rows.filter((row) => row.some((cell) => cell.trim() !== "")).map((row) => row.length);
    if (!lengths.length || Math.max(...lengths) < 2) return false;
    if (lengths.length === 1) return lengths[0] >= 2 && hasHeaderKeywords(rows[0]);
    const counts = new Map();
    for (const len of lengths) counts.set(len, (counts.get(len) || 0) + 1);
    const [topLen, topFreq] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    return topLen >= 2 && (topFreq >= Math.ceil(lengths.length * 0.7) || hasHeaderKeywords(rows[0]));
  }

  function parsePastedText(text, mode = "auto") {
    const source = cleanLineEndings(text).replace(/^\ufeff/, "").trim();
    if (!source) return { format: "empty", rows: [] };
    if (mode === "tsv") return { format: "tsv", rows: parseDelimited(source, "\t") };
    if (mode === "csv") return { format: "csv", rows: parseDelimited(source, ",") };
    if (mode === "lines") return { format: "lines", rows: source.split("\n").map((line) => [line]) };
    if (mode === "markdown") return { format: "markdown", rows: parseMarkdownTable(source) || [] };

    const md = parseMarkdownTable(source);
    if (md && (cleanLineEndings(source).split("\n").some((line) => /^\s*\|/.test(line)) || md.some((row) => row.length >= 2))) {
      const sepExists = cleanLineEndings(source).split("\n").some((line) => line.includes("|") && isMarkdownSeparator(splitMarkdownRow(line)));
      if (sepExists || cleanLineEndings(source).split("\n").filter(Boolean).every((line) => /^\s*\|.*\|\s*$/.test(line))) {
        return { format: "markdown", rows: md };
      }
    }
    if (source.includes("\t")) {
      return { format: "tsv", rows: parseDelimited(source, "\t") };
    }
    if (source.includes(",")) {
      const csvRows = parseDelimited(source, ",");
      if (looksLikeCsv(csvRows)) return { format: "csv", rows: csvRows };
    }
    return { format: "lines", rows: source.split("\n").map((line) => [line]) };
  }

  const byLocalName = (root, name) => root ? [...root.getElementsByTagNameNS("*", name)] : [];
  const childrenByLocalName = (node, name) => [...(node?.children || [])].filter((child) => child.localName === name);
  const xmlTextOf = (node, name = "t") => byLocalName(node, name).filter((t) => !t.closest?.("rPh")).map((t) => t.textContent).join("");
  const relIdOf = (node) => node.getAttribute("r:id") || [...node.attributes].find((attr) => attr.localName === "id" && attr.prefix)?.value;

  function resolveZipPath(base, target) {
    if (target.startsWith("/")) return target.slice(1);
    const parts = base.split("/").slice(0, -1);
    for (const part of target.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  }

  async function readWorkbookSheets(zip, maxRows = MAX_TABLE_ROWS, maxCols = MAX_TABLE_COLS) {
    const workbook = await zip.xml("xl/workbook.xml");
    if (!workbook) throw new Error("Excel ファイルとして読めませんでした。");
    const relsDoc = await zip.xml("xl/_rels/workbook.xml.rels");
    const rels = new Map(byLocalName(relsDoc, "Relationship").map((rel) => [rel.getAttribute("Id"), resolveZipPath("xl/workbook.xml", rel.getAttribute("Target") || "")]));
    const shared = byLocalName(await zip.xml("xl/sharedStrings.xml"), "si").map((si) => xmlTextOf(si));
    const sheets = byLocalName(workbook, "sheet")
      .map((sheet) => ({ name: sheet.getAttribute("name") || "シート", path: rels.get(relIdOf(sheet)) }))
      .filter((sheet) => sheet.path);
    if (!sheets.length) throw new Error("シートが見つかりませんでした。");

    const loaded = [];
    for (const sheet of sheets) {
      const doc = await zip.xml(sheet.path);
      const rows = [];
      for (const rowNode of byLocalName(doc, "row")) {
        const rowNumber = Number(rowNode.getAttribute("r")) || rows.length + 1;
        if (rowNumber > maxRows) break;
        const cells = [];
        childrenByLocalName(rowNode, "c").forEach((cell, position) => {
          const ref = cell.getAttribute("r") || "";
          const letters = ref.match(/^[A-Z]+/)?.[0];
          const col = letters ? [...letters].reduce((sum, ch) => sum * 26 + ch.charCodeAt(0) - 64, 0) - 1 : position;
          if (col >= maxCols) return;
          const type = cell.getAttribute("t");
          const raw = childrenByLocalName(cell, "v")[0]?.textContent ?? "";
          let value = raw;
          if (type === "s") value = shared[Number(raw)] ?? "";
          else if (type === "inlineStr") value = xmlTextOf(childrenByLocalName(cell, "is")[0]);
          else if (type === "b") value = raw === "1" ? "TRUE" : "FALSE";
          cells[col] = value;
        });
        while (cells.length && (cells.at(-1) === undefined || cells.at(-1) === "")) cells.pop();
        rows[rowNumber - 1] = cells.map((cell) => cell ?? "");
      }
      for (let i = 0; i < rows.length; i++) {
        if (!rows[i]) rows[i] = [];
      }
      loaded.push({ name: sheet.name, rows });
    }
    return loaded;
  }

  const HEADER_PATTERNS = {
    page: /^(?:ページ|ページ番号|page|pg|p)$/i,
    number: /^(?:番号|問題番号|設問番号|問番号|no\.?|#|q|問)$/i,
    question: /^(?:問題文|問題|設問|質問|設問文|問題内容|question|prompt|item)$/i,
    choices: /^(?:回答群|選択肢|選択群|choices|options)$/i,
    answer: /^(?:記述した解答|選択した解答|解答|回答|答え|入力内容|回答内容|解答内容|解答欄|回答欄|answer|ans|response|reply)$/i
  };

  function classifyHeaderCell(cell) {
    const value = normalizeText(cell);
    if (!value || value.length > 24 || /[\n。、.!?\d]/.test(value)) return null;
    for (const [role, pattern] of Object.entries(HEADER_PATTERNS)) {
      if (pattern.test(value)) return role;
    }
    if (/(?:解答|回答|答え|answer)$/.test(value) && value.length <= 14) return "answer";
    if (/(?:問題文|設問文|question)$/.test(value) && value.length <= 14) return "question";
    if (/(?:問題番号|設問番号)$/.test(value) && value.length <= 14) return "number";
    return null;
  }

  function hasHeaderKeywords(row) {
    if (!Array.isArray(row)) return false;
    const roles = row.map(classifyHeaderCell);
    if (!roles.some(Boolean)) return false;
    // 1列目が番号値（例: "1", "Q1"）の場合はデータ行とみなす。
    if (row.length >= 2 && looksLikeNumberCell(row[0]) && roles[0] === null) return false;
    return true;
  }

  function looksLikeNumberCell(value) {
    const s = normalizeText(value);
    return /^(?:q|問)?\d{1,3}(?:[-.]\d{1,2})?$/.test(s);
  }

  function columnName(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name;
  }

  function analyzeTable(rawRows, options = {}) {
    const indexed = [];
    (rawRows || []).forEach((cells, idx) => {
      const normalizedRow = Array.isArray(cells) ? cells.map((c) => cleanLineEndings(c)) : [cleanLineEndings(cells)];
      if (normalizedRow.some((cell) => cell.trim() !== "")) {
        indexed.push({ sourceRowNumber: idx + 1, cells: normalizedRow });
      }
    });
    if (!indexed.length) {
      return { hasHeader: false, headers: [], columns: [], rows: [], pageCol: -1, numberCol: -1, questionCol: -1, answerCol: -1, altAnswerCol: -1 };
    }

    const maxWidth = Math.max(1, ...indexed.map((entry) => entry.cells.length));
    const pad = (cells) => Array.from({ length: maxWidth }, (_, col) => cells[col] ?? "");
    const firstRow = pad(indexed[0].cells);
    const roles = firstRow.map(classifyHeaderCell);
    const detectedHeader = indexed.length >= 2 ? hasHeaderKeywords(firstRow) : roles.filter(Boolean).length >= 2;
    const hasHeader = typeof options.hasHeader === "boolean" ? (indexed.length >= 2 ? options.hasHeader : false) : detectedHeader;
    const dataRows = (hasHeader ? indexed.slice(1) : indexed).map((entry) => ({
      sourceRowNumber: entry.sourceRowNumber,
      cells: pad(entry.cells)
    }));
    const headers = hasHeader
      ? firstRow.map((cell, index) => cell.trim() || `${columnName(index)}列`)
      : Array.from({ length: maxWidth }, (_, index) => `${columnName(index)}列`);

    let pageCol = -1;
    let numberCol = -1;
    let questionCol = -1;
    let choicesCol = -1;
    const answerCandidates = [];

    if (hasHeader) {
      roles.forEach((role, index) => {
        if (role === "page" && pageCol < 0) pageCol = index;
        else if (role === "number" && numberCol < 0) numberCol = index;
        else if (role === "question" && questionCol < 0) questionCol = index;
        else if (role === "choices" && choicesCol < 0) choicesCol = index;
        else if (role === "answer") answerCandidates.push(index);
      });
    }

    let answerCol = answerCandidates[0] ?? -1;
    const altAnswerCol = answerCandidates[1] ?? -1;

    if (answerCol < 0 && dataRows.length) {
      if (maxWidth === 1) {
        answerCol = 0;
      } else {
        // 見出しに「解答」がない場合は、役割が未確定の列から最も答えらしい列を選ぶ。
        const used = new Set([pageCol, numberCol, questionCol, choicesCol].filter((c) => c >= 0));
        if (!hasHeader && maxWidth >= 2) {
          const sample = dataRows.slice(0, 20);
          const col0Numbers = sample.filter((r) => looksLikeNumberCell(r.cells[0])).length;
          if (col0Numbers >= Math.ceil(sample.length * 0.6)) {
            numberCol = 0;
            used.add(0);
            if (maxWidth >= 3 && questionCol < 0) {
              const avg1 = sample.reduce((s, r) => s + r.cells[1].length, 0) / sample.length;
              const avg2 = sample.reduce((s, r) => s + r.cells[2].length, 0) / sample.length;
              if (avg1 > 0 && avg2 > 0) {
                questionCol = 1;
                used.add(1);
              }
            }
          } else if (maxWidth === 2) {
            questionCol = 0;
            used.add(0);
          }
        }
        const candidates = Array.from({ length: maxWidth }, (_, i) => i).filter((i) => !used.has(i));
        answerCol = candidates.length ? candidates[candidates.length - 1] : maxWidth - 1;
      }
    }

    const columns = headers.map((label, index) => ({
      index,
      label: `${columnName(index)}列: ${label}`
    }));

    return { hasHeader, headers, columns, rows: dataRows, pageCol, numberCol, questionCol, choicesCol, answerCol, altAnswerCol };
  }

  function stripQuestionPrefix(value) {
    return normalizeText(value)
      .replace(/^(?:q|問)\s*\d+(?:\s*[-.]\s*\d+)?[\s.:：)\]】]*/i, "")
      .replace(/^\d{1,3}[\s.:：)\]】]+/, "")
      .replace(/^【[^】]{1,20}】\s*/, "")
      .trim();
  }

  function bigrams(value) {
    const compact = value.replace(/\s+/g, "");
    if (compact.length < 2) return compact ? [compact] : [];
    return Array.from({ length: compact.length - 1 }, (_, index) => compact.slice(index, index + 2));
  }

  function diceSimilarity(left, right) {
    const leftParts = bigrams(left);
    const rightParts = bigrams(right);
    if (!leftParts.length || !rightParts.length) return 0;
    const available = new Map();
    rightParts.forEach((part) => available.set(part, (available.get(part) || 0) + 1));
    let intersection = 0;
    leftParts.forEach((part) => {
      const count = available.get(part) || 0;
      if (!count) return;
      intersection += 1;
      available.set(part, count - 1);
    });
    return (2 * intersection) / (leftParts.length + rightParts.length);
  }

  function extractQuestionNumbers(question) {
    const set = new Set();
    const add = (raw) => {
      const s = normalizeText(raw);
      if (!s) return;
      set.add(s);
      const qNum = s.match(/^(?:q|問)?\s*(\d+(?:[-.]\d+)?)/i)?.[1];
      if (qNum) {
        set.add(qNum);
        set.add(`q${qNum}`);
      }
    };
    add(question.number);
    const fromText = textOf(question.instruction).trim().match(/^(?:Q|q|問)\s*(\d+(?:[-.]\d+)?)/);
    if (fromText) add(`q${fromText[1]}`);
    return set;
  }

  function normalizeRowNumber(raw) {
    const s = normalizeText(raw);
    if (!s) return [];
    const out = [s];
    const m = s.match(/^(?:q|問)?\s*(\d+(?:[-.]\d+)?)/i);
    if (m) out.push(m[1], `q${m[1]}`);
    return out;
  }

  function textSimilarity(a, b) {
    const na = normalizeText(a);
    const nb = normalizeText(b);
    if (!na || !nb) return 0;
    if (na === nb) return 1;
    const sa = stripQuestionPrefix(a);
    const sb = stripQuestionPrefix(b);
    if (sa && sb && sa === sb && sa.length >= 3) return 0.97;
    const shorter = Math.min(na.length, nb.length);
    const longer = Math.max(na.length, nb.length);
    if (shorter >= 3 && (na.startsWith(nb) || nb.startsWith(na))) {
      return 0.85 + 0.1 * (shorter / longer);
    }
    if (sa && sb && Math.min(sa.length, sb.length) >= 3 && (sa.startsWith(sb) || sb.startsWith(sa))) {
      return 0.83 + 0.1 * (Math.min(sa.length, sb.length) / Math.max(sa.length, sb.length));
    }
    if (shorter >= 6 && (na.includes(nb) || nb.includes(na)) && shorter / longer >= 0.4) {
      return 0.82 + 0.1 * (shorter / longer);
    }
    if (sa && sb && Math.min(sa.length, sb.length) >= 6 && (sa.includes(sb) || sb.includes(sa))) {
      const ratio = Math.min(sa.length, sb.length) / Math.max(sa.length, sb.length);
      if (ratio >= 0.45) return 0.8 + 0.1 * ratio;
    }
    return Math.max(diceSimilarity(na, nb), sa && sb ? diceSimilarity(sa, sb) : 0);
  }

  function questionScore(question, row, { questionCol, pageCol, numberCol }) {
    const qText = questionCol >= 0 ? row.cells[questionCol] : "";
    if (!qText || !qText.trim()) return 0;
    let score = Math.max(
      textSimilarity(question.instruction, qText),
      question.fullText && question.fullText !== question.instruction ? textSimilarity(question.fullText, qText) : 0
    );
    if (score < QUESTION_MATCH_THRESHOLD) return 0;
    const rowPage = pageCol >= 0 ? normalizeText(row.cells[pageCol]).replace(/ページ/g, "").trim() : "";
    if (rowPage) {
      score += rowPage === String(question.page) ? 0.15 : -0.2;
    }
    const rowNumbers = numberCol >= 0 ? normalizeRowNumber(row.cells[numberCol]) : [];
    if (rowNumbers.length) {
      const qNums = extractQuestionNumbers(question);
      if (rowNumbers.some((n) => qNums.has(n))) score += 0.15;
    }
    return score;
  }

  function numberScore(question, row, { pageCol, numberCol }) {
    if (numberCol < 0) return 0;
    const rowNumbers = normalizeRowNumber(row.cells[numberCol]);
    if (!rowNumbers.length) return 0;
    const qNums = extractQuestionNumbers(question);
    const matched = rowNumbers.some((n) => qNums.has(n));
    if (!matched) return 0;
    const rowPage = pageCol >= 0 ? normalizeText(row.cells[pageCol]).replace(/ページ/g, "").trim() : "";
    if (rowPage && rowPage !== String(question.page)) return 0;
    let score = 1;
    // 左端のセル番号そのものと一致した場合を、問題文先頭のQ番号よりわずかに優先する。
    if (rowNumbers[0] === normalizeText(question.number)) score += 0.05;
    if (rowPage === String(question.page)) score += 0.1;
    return score;
  }

  const CIRCLED_NUMBERS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";

  function stripChoicePrefix(label) {
    return normalizeText(label)
      .replace(/^(?:\[\s*[a-z0-9ア-ン]\s*\]|\(\s*[a-z0-9ア-ン]\s*\)|[a-z0-9ア-ン]\s*[.:：)．、])\s*/i, "")
      .trim();
  }

  function extractLeadingToken(label) {
    const norm = normalizeText(label);
    const match = norm.match(/^(?:\[\s*([a-z0-9ア-ン])\s*\]|\(\s*([a-z0-9ア-ン])\s*\)|([a-z0-9ア-ン])\s*[.:：)．、])/i);
    if (match) return (match[1] || match[2] || match[3]).toLowerCase();
    return "";
  }

  function matchChoiceOption(choices, raw) {
    const norm = normalizeText(raw);
    if (!norm || !choices?.length) return null;
    // 1. ラベルまたは値での完全一致
    for (const choice of choices) {
      if (normalizeText(choice.label) === norm) return choice;
      if (choice.value !== undefined && String(choice.value).trim() !== "" && normalizeText(choice.value) === norm) return choice;
    }
    // 2. 先頭記号を除いた本文の一致
    const strippedRaw = stripChoicePrefix(raw);
    if (strippedRaw) {
      const bodyMatches = choices.filter((choice) => stripChoicePrefix(choice.label) === strippedRaw);
      if (bodyMatches.length === 1) return bodyMatches[0];
    }
    // 3. 記号・番号トークン（A / B / ア / 1 等）による先頭記号一致
    const token = norm.replace(/^(?:第|選択肢)?\s*|\s*(?:番|つ目)?$/g, "").replace(/[.:：)\]】]/g, "");
    if (token && token.length <= 3) {
      const tokenMatches = choices.filter((choice) => extractLeadingToken(choice.label) === token);
      if (tokenMatches.length === 1) return tokenMatches[0];
    }
    // 4. 1始まり番号または丸数字での位置一致
    let ordinal = -1;
    if (/^\d{1,2}$/.test(token)) ordinal = Number(token);
    else if (token.length === 1 && CIRCLED_NUMBERS.includes(token)) ordinal = CIRCLED_NUMBERS.indexOf(token) + 1;
    if (ordinal >= 1 && ordinal <= choices.length) {
      return choices[ordinal - 1];
    }
    return null;
  }

  function cleanSingleLine(value) {
    return cleanLineEndings(value).replace(/\n+/g, " ").replace(/[ \t]{2,}/g, " ").trim();
  }

  function cleanMultiline(value) {
    return cleanLineEndings(value).replace(/^[ \t]*\n+/, "").replace(/\n+[ \t]*$/, "");
  }

  function splitMultiValues(raw, expectedCount) {
    const cleaned = cleanMultiline(raw);
    if (!cleaned) return [];
    const doubleLines = cleaned.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
    if (expectedCount > 1 && doubleLines.length === expectedCount) return doubleLines;
    const singleLines = cleaned.split("\n").map((part) => part.trim()).filter(Boolean);
    if (expectedCount > 1 && singleLines.length === expectedCount) return singleLines;
    if (doubleLines.length > 1) return doubleLines;
    return singleLines.length ? singleLines : [cleaned];
  }

  function splitChoiceList(choices, raw) {
    const exact = matchChoiceOption(choices, raw);
    if (exact) return [{ part: raw, matched: exact }];
    const cleaned = cleanMultiline(raw);
    if (!cleaned) return [];
    let parts = cleaned.split("\n").map((part) => part.trim()).filter(Boolean);
    if (parts.length === 1 && /[,、/／]/.test(parts[0])) {
      const splitByPunct = parts[0].split(/\s*[,、/／]\s*/).filter(Boolean);
      if (splitByPunct.length > 1 && splitByPunct.every((part) => matchChoiceOption(choices, part))) {
        parts = splitByPunct;
      }
    }
    return parts.map((part) => ({ part, matched: matchChoiceOption(choices, part) }));
  }

  function resolveAnswer(question, rawAnswer) {
    const raw = textOf(rawAnswer);
    if (question.hasFile) {
      return { status: "unsupported-file", values: [], selectedIndices: [], labels: [], message: "ファイル回答は自動入力できません" };
    }
    if (!raw.trim()) {
      return { status: "empty", values: [], selectedIndices: [], labels: [], message: "ファイルの解答が空欄です" };
    }

    if (question.kind === "written") {
      const types = question.controlTypes || ["textarea"];
      if (types.length <= 1) {
        const value = types[0] === "textarea" ? cleanMultiline(raw) : cleanSingleLine(raw);
        return { status: "ready", values: [value], selectedIndices: [], labels: [value], message: "" };
      }
      const parts = splitMultiValues(raw, types.length).map((part, idx) =>
        types[idx] === "textarea" ? cleanMultiline(part) : cleanSingleLine(part)
      );
      const values = types.map((_, idx) => parts[idx] ?? "");
      const filled = values.filter(Boolean).length;
      if (filled < types.length) {
        return {
          status: "partial",
          values,
          selectedIndices: [],
          labels: values,
          message: `空欄 ${types.length}箇所のうち ${filled}箇所分のみ見つかりました`
        };
      }
      return { status: "ready", values, selectedIndices: [], labels: values, message: "" };
    }

    if (question.kind === "choice") {
      const choices = question.choices || [];
      if (!question.multiple) {
        const matched = matchChoiceOption(choices, raw);
        if (!matched) {
          return { status: "unmatched-choice", values: [], selectedIndices: [], labels: [], message: "選択肢と一致しません" };
        }
        return { status: "ready", values: [matched.value], selectedIndices: [matched.index], labels: [matched.label], message: "" };
      }
      const results = splitChoiceList(choices, raw);
      if (!results.length || results.some((item) => !item.matched)) {
        return { status: "unmatched-choice", values: [], selectedIndices: [], labels: [], message: "一部の選択肢が一致しません" };
      }
      const unique = [];
      const seen = new Set();
      for (const item of results) {
        if (seen.has(item.matched.index)) continue;
        seen.add(item.matched.index);
        unique.push(item.matched);
      }
      return {
        status: "ready",
        values: unique.map((c) => c.value),
        selectedIndices: unique.map((c) => c.index),
        labels: unique.map((c) => c.label),
        message: ""
      };
    }

    if (question.kind === "select") {
      const groups = question.selectGroups || [question.choices || []];
      const parts = groups.length <= 1 ? [raw] : splitMultiValues(raw, groups.length);
      const selectedIndices = [];
      const values = [];
      const labels = [];
      for (let i = 0; i < groups.length; i++) {
        const part = parts[i];
        if (!part) return { status: "unmatched-choice", values: [], selectedIndices: [], labels: [], message: "プルダウンの数に対して答えが不足しています" };
        const matched = matchChoiceOption(groups[i], part);
        if (!matched) return { status: "unmatched-choice", values: [], selectedIndices: [], labels: [], message: "プルダウンの選択肢と一致しません" };
        selectedIndices.push(matched.index);
        values.push(matched.value);
        labels.push(matched.label);
      }
      return { status: "ready", values, selectedIndices, labels, message: "" };
    }

    return { status: "unsupported", values: [], selectedIndices: [], labels: [], message: "自動入力できない問題形式です" };
  }

  function matchQuestions(questions, table, options = {}) {
    const answerCol = Number.isInteger(options.answerCol) ? options.answerCol : table.answerCol;
    const altAnswerCol = Number.isInteger(options.altAnswerCol) ? options.altAnswerCol : table.altAnswerCol;
    const questionCol = Number.isInteger(options.questionCol) ? options.questionCol : table.questionCol;
    const pageCol = Number.isInteger(options.pageCol) ? options.pageCol : table.pageCol;
    const numberCol = Number.isInteger(options.numberCol) ? options.numberCol : table.numberCol;
    const overwriteExisting = options.overwriteExisting !== false;

    const rows = table.rows || [];
    const pickAnswer = (row) => {
      const main = answerCol >= 0 ? textOf(row.cells[answerCol]) : "";
      if (main.trim() || altAnswerCol < 0) return main;
      return textOf(row.cells[altAnswerCol]);
    };

    let mode = options.matchMode || "auto";
    if (mode === "auto") {
      const hasQuestionValues = questionCol >= 0 && rows.some((row) => textOf(row.cells[questionCol]).trim().length >= 2);
      const hasNumberValues = numberCol >= 0 && rows.some((row) => textOf(row.cells[numberCol]).trim() !== "");
      mode = hasQuestionValues ? "question" : hasNumberValues ? "number" : "order";
    }

    const rowIndexByQuestion = new Map();
    const matchInfoByQuestion = new Map();
    const usedRows = new Set();

    if (mode === "question" || mode === "number") {
      const candidates = [];
      questions.forEach((question, qIndex) => {
        rows.forEach((row, rIndex) => {
          const score = mode === "question"
            ? questionScore(question, row, { questionCol, pageCol, numberCol })
            : numberScore(question, row, { pageCol, numberCol });
          if (score > 0) candidates.push({ qIndex, rIndex, score });
        });
      });
      candidates.sort((a, b) => b.score - a.score || a.qIndex - b.qIndex || a.rIndex - b.rIndex);
      const usedQuestions = new Set();
      for (const candidate of candidates) {
        if (usedQuestions.has(candidate.qIndex) || usedRows.has(candidate.rIndex)) continue;
        usedQuestions.add(candidate.qIndex);
        usedRows.add(candidate.rIndex);
        rowIndexByQuestion.set(candidate.qIndex, candidate.rIndex);
        matchInfoByQuestion.set(candidate.qIndex, { mode, score: candidate.score });
      }
    }

    // "question" モードでも問題文が全く一致しなかったが番号一致できる行があれば補助的に使うことはせず、
    // ズレ防止のため明確に未一致として見せる。一方 "order" モードは回答行を上から順に割り当てる。
    if (mode === "order") {
      const eligibleQuestions = questions.map((question, qIndex) => ({ question, qIndex })).filter((item) => !item.question.hasFile);
      rows.forEach((row, rIndex) => {
        const target = eligibleQuestions[rIndex];
        if (!target) return;
        usedRows.add(rIndex);
        rowIndexByQuestion.set(target.qIndex, rIndex);
        matchInfoByQuestion.set(target.qIndex, { mode: "order", score: 1 });
      });
    }

    const assignments = questions.map((question, qIndex) => {
      const rIndex = rowIndexByQuestion.get(qIndex);
      const row = rIndex !== undefined ? rows[rIndex] : null;
      const rawAnswer = row ? pickAnswer(row) : "";
      const resolution = row
        ? resolveAnswer(question, rawAnswer)
        : question.hasFile
          ? { status: "unsupported-file", values: [], selectedIndices: [], labels: [], message: "ファイル回答は自動入力できません" }
          : { status: "unmatched-row", values: [], selectedIndices: [], labels: [], message: "ファイルに対応する行が見つかりません" };

      const blockedByExisting = !overwriteExisting && question.hasExisting && (resolution.status === "ready" || resolution.status === "partial");
      const checked = !blockedByExisting && (resolution.status === "ready" || resolution.status === "partial");
      const effectiveResolution = blockedByExisting
        ? { ...resolution, status: "kept-existing", message: "入力済みの内容をそのまま残します" }
        : resolution;

      return {
        questionKey: question.key,
        page: question.page,
        number: question.number,
        sourceRowNumber: row?.sourceRowNumber ?? null,
        matchMode: matchInfoByQuestion.get(qIndex)?.mode || "none",
        rawAnswer,
        resolution: effectiveResolution,
        checked
      };
    });

    const unmatchedRows = rows
      .map((row, rIndex) => ({ row, rIndex }))
      .filter(({ row, rIndex }) => !usedRows.has(rIndex) && pickAnswer(row).trim() !== "")
      .map(({ row }) => ({
        sourceRowNumber: row.sourceRowNumber,
        questionPreview: questionCol >= 0 ? row.cells[questionCol] : "",
        answerPreview: pickAnswer(row)
      }));

    return { resolvedMode: mode, assignments, unmatchedRows };
  }

  globalThis.StudylogQuizImportRules = Object.freeze({
    decodeText,
    parseDelimited,
    parseMarkdownTable,
    parsePastedText,
    readWorkbookSheets,
    analyzeTable,
    matchChoiceOption,
    resolveAnswer,
    matchQuestions,
    normalizeText,
    columnName
  });
})();
