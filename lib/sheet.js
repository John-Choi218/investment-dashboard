'use strict';

/**
 * Google Drive `investment.xlsx` 실시간 로더 (외부 의존성 0)
 *
 * - ZIP(표준 + deflate)을 Node 내장 `zlib`만으로 읽습니다.
 * - `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/sharedStrings.xml`,
 *   `xl/worksheets/sheet*.xml`에서 `investment` 시트를 찾아 포트폴리오 값을 추출합니다.
 * - 네트워크/파싱 오류나 `DRIVE_FILE_ID` 미설정 시 `null`을 돌려주어
 *   페이지가 내장 기본값으로 자연스럽게 폴백하도록 합니다.
 */

const zlib = require('node:zlib');

const FETCH_TIMEOUT_MS = 4000;
const REQUEST_HEADERS = { 'User-Agent': 'Mozilla/5.0' };

function driveDownloadUrl(fileId) {
  return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
}

// ---------------------------------------------------------------------------
// ZIP reader (EOCD + Central Directory)
// ---------------------------------------------------------------------------

function findEndOfCentralDirectory(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (
      buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06
    ) {
      const commentLen = buf.readUInt16LE(i + 20);
      if (i + 22 + commentLen <= buf.length) return i;
    }
  }
  return -1;
}

function readZipCentralDirectory(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) {
    throw new Error('Not a ZIP buffer');
  }
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) {
    throw new Error('ZIP end of central directory not found');
  }

  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);

  // ZIP64 아카이브는 이 시트 파일에 필요하지 않습니다.
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('ZIP64 is not supported');
  }
  if (cdOffset + cdSize > buf.length) {
    throw new Error('ZIP central directory out of bounds');
  }

  const entries = new Map();
  let off = cdOffset;
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error('Invalid ZIP central directory entry');
    }
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const uncompSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;

    entries.set(name, { method, compSize, uncompSize, localOffset });
  }

  return entries;
}

function extractZipEntry(buf, entry) {
  const { method, compSize, localOffset } = entry;
  if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) {
    throw new Error('Invalid ZIP local file header');
  }
  const nameLen = buf.readUInt16LE(localOffset + 26);
  const extraLen = buf.readUInt16LE(localOffset + 28);
  const dataStart = localOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + compSize;
  if (dataEnd > buf.length) {
    throw new Error('ZIP entry data out of bounds');
  }
  const raw = buf.subarray(dataStart, dataEnd);
  if (method === 0) return Buffer.from(raw); // stored
  if (method === 8) return zlib.inflateRawSync(raw); // deflate
  throw new Error(`Unsupported ZIP compression method: ${method}`);
}

function readZipText(buf, entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  return extractZipEntry(buf, entry).toString('utf8');
}

// ---------------------------------------------------------------------------
// XML helpers
// ---------------------------------------------------------------------------

function decodeXmlEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, code) => {
    if (code === 'amp') return '&';
    if (code === 'lt') return '<';
    if (code === 'gt') return '>';
    if (code === 'quot') return '"';
    if (code === 'apos') return "'";
    if (code[0] === '#' && (code[1] === 'x' || code[1] === 'X')) {
      const cp = parseInt(code.slice(2), 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
    }
    if (code[0] === '#') {
      const cp = parseInt(code.slice(1), 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : match;
    }
    return match;
  });
}

function getAttribute(tagAttributes, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
  const m = re.exec(tagAttributes);
  if (!m) return null;
  return decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]);
}

function parseSharedStrings(xml) {
  if (!xml) return [];
  const strings = [];
  const re = /<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\s*\/>/g;
  let m;
  while ((m = re.exec(xml))) {
    const body = m[1] || '';
    let text = '';
    const tre = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tre.exec(body))) {
      text += decodeXmlEntities(tm[1]);
    }
    strings.push(text);
  }
  return strings;
}

function parseRelationships(xml) {
  const map = new Map();
  if (!xml) return map;
  const re = /<Relationship\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const id = getAttribute(attrs, 'Id');
    const target = getAttribute(attrs, 'Target');
    if (id && target) map.set(id, target);
  }
  return map;
}

function resolveWorkbookTarget(target) {
  if (!target) return null;
  if (/^https?:\/\//i.test(target)) return null;
  if (target.startsWith('/')) return target.replace(/^\/+/, '');
  const parts = `xl/${target}`.split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function parseWorkbookSheets(xml) {
  const sheets = [];
  if (!xml) return sheets;
  const re = /<sheet\b([^>]*?)\/?>/g;
  let m;
  while ((m = re.exec(xml))) {
    const attrs = m[1];
    const name = getAttribute(attrs, 'name');
    const relId = getAttribute(attrs, 'r:id');
    if (name) sheets.push({ name, relId });
  }
  return sheets;
}

function columnFromRef(ref) {
  const m = /^([A-Z]+)/i.exec(ref || '');
  return m ? m[1].toUpperCase() : null;
}

function parseWorksheetRows(xml, sharedStrings) {
  const rows = new Map(); // rowNumber -> Map(colLetter -> value)
  if (!xml) return rows;
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let rowMatch;
  let nextRow = 1;
  while ((rowMatch = rowRe.exec(xml))) {
    const rowAttrs = rowMatch[1];
    const rowBody = rowMatch[2] || '';
    const rAttr = getAttribute(rowAttrs, 'r');
    const rowNum = rAttr ? Number(rAttr) : nextRow;
    nextRow = Number.isFinite(rowNum) ? rowNum + 1 : nextRow;
    if (!rowBody) continue;

    const cells = new Map();
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cellMatch;
    let lastColIndex = 0;
    while ((cellMatch = cellRe.exec(rowBody))) {
      const cellAttrs = cellMatch[1];
      const cellBody = cellMatch[2] || '';
      const ref = getAttribute(cellAttrs, 'r');
      let col = columnFromRef(ref);
      if (!col) {
        lastColIndex += 1;
        col = columnIndexToLetter(lastColIndex);
      } else {
        lastColIndex = letterToColumnIndex(col);
      }
      const type = getAttribute(cellAttrs, 't') || '';
      const value = readCellValue(cellBody, type, sharedStrings);
      if (value !== null && value !== undefined) {
        cells.set(col, value);
      }
    }
    if (cells.size > 0) rows.set(rowNum, cells);
  }
  return rows;
}

function letterToColumnIndex(letters) {
  let n = 0;
  for (const ch of String(letters).toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n;
}

function columnIndexToLetter(index) {
  let n = index;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function readCellValue(cellBody, type, sharedStrings) {
  if (!cellBody) return null;
  const vMatch = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(cellBody);
  const raw = vMatch ? decodeXmlEntities(vMatch[1]) : null;

  if (type === 's') {
    if (raw === null) return null;
    const idx = Number(raw);
    return Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
      ? sharedStrings[idx]
      : null;
  }
  if (type === 'inlineStr') {
    let text = '';
    const tre = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    let tm;
    while ((tm = tre.exec(cellBody))) text += decodeXmlEntities(tm[1]);
    return text;
  }
  if (type === 'str') {
    return raw;
  }
  if (type === 'b') {
    return raw === '1';
  }
  if (type === 'e') {
    return null; // #DIV/0! 등 오류 셀
  }
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : trimmed;
}

// ---------------------------------------------------------------------------
// Portfolio extraction
// ---------------------------------------------------------------------------

const COL_DATE_YEAR = 'A';
const COL_DATE_MONTH = 'B';
const COL_DATE_DAY = 'C';
const COL_INVEST = 'D';
const COL_QTY = 'G';
const COL_EVAL = 'H';
const COL_LEG = 'M';

function numOr0(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function buildSeries(rows) {
  const maxRow = rows.size ? Math.max(...rows.keys()) : 0;
  const records = [];
  let active = null;

  const closeActive = () => {
    if (active) {
      records.push(active);
      active = null;
    }
  };

  for (let r = 5; r <= maxRow; r++) {
    const cells = rows.get(r);
    if (!cells) continue;

    const year = finiteNumber(cells.get(COL_DATE_YEAR));
    const month = finiteNumber(cells.get(COL_DATE_MONTH));
    const day = finiteNumber(cells.get(COL_DATE_DAY));
    const hasDate =
      year !== null && month !== null && day !== null &&
      year >= 1900 && year <= 2999 && month >= 1 && month <= 12 && day >= 1 && day <= 31;

    if (hasDate) {
      closeActive();
      active = {
        year: Math.trunc(year),
        month: Math.trunc(month),
        day: Math.trunc(day),
        invested: numOr0(cells.get(COL_INVEST)),
        evaluated: numOr0(cells.get(COL_EVAL)),
      };
    } else if (active) {
      // 같은 기록에 속한 후속 행(보유 종목별 행). D/H를 합산합니다.
      active.invested += numOr0(cells.get(COL_INVEST));
      active.evaluated += numOr0(cells.get(COL_EVAL));
    }

    // 각 기록은 마지막 보유 종목 행(M열: TQQQ/QQQ)에서 끝납니다.
    // 이후에 날짜 없는 계산용 블록(리밸런싱 시뮬레이션 행)이 이어져도 무시합니다.
    if (active) {
      const leg = String(cells.get(COL_LEG) || '').trim().toUpperCase();
      if (leg === 'TQQQ' || leg === 'QQQ') closeActive();
    }
  }
  closeActive();

  // 날짜별 집계 (중복 날짜: 투자금은 합산, 평가액은 마지막 기록)
  const byDate = new Map(); // key -> { invested, evaluated }
  for (const rec of records) {
    const key = `${pad2(rec.year % 100)}.${pad2(rec.month)}.${pad2(rec.day)}`;
    let agg = byDate.get(key);
    if (!agg) {
      agg = { invested: 0, evaluated: 0 };
      byDate.set(key, agg);
    }
    agg.invested += rec.invested;
    agg.evaluated = rec.evaluated;
  }

  const dailyInv = [];
  const dailyEval = [];
  const dailyPrin = [];
  let cumulative = 0;
  for (const [key, agg] of byDate) {
    const invested = Math.round(agg.invested);
    dailyInv.push([key, invested]);
    cumulative += invested;

    const evaluated = Math.round(agg.evaluated);
    if (evaluated !== 0 && Number.isFinite(evaluated)) {
      dailyEval.push([key, evaluated]);
      dailyPrin.push(cumulative);
    }
  }

  const invByMonth = new Map();
  for (const [key, value] of dailyInv) {
    const ym = key.slice(0, 5);
    invByMonth.set(ym, (invByMonth.get(ym) || 0) + value);
  }
  const invSeries = Array.from(invByMonth, ([ym, value]) => [ym, value]);

  const evalByMonth = new Map();
  const cumByMonth = new Map();
  dailyEval.forEach(([key, value], index) => {
    const ym = key.slice(0, 5);
    evalByMonth.set(ym, value);
    cumByMonth.set(ym, dailyPrin[index]);
  });
  const evalSeries = Array.from(evalByMonth, ([ym, value]) => [ym, value]);
  const cumPrincipalSeries = Array.from(cumByMonth.values());

  return {
    DAILY_INV: dailyInv,
    INV_SERIES: invSeries,
    DAILY_PRIN: dailyPrin,
    CUM_PRINCIPAL_SERIES: cumPrincipalSeries,
    DAILY_EVAL: dailyEval,
    EVAL_SERIES: evalSeries,
  };
}

function parseXlsxPortfolio(buffer) {
  const entries = readZipCentralDirectory(buffer);

  const workbookXml = readZipText(buffer, entries, 'xl/workbook.xml');
  if (!workbookXml) throw new Error('xl/workbook.xml not found');

  const relsXml = readZipText(buffer, entries, 'xl/_rels/workbook.xml.rels');
  const rels = parseRelationships(relsXml);
  const sheets = parseWorkbookSheets(workbookXml);
  const investmentSheet = sheets.find((sheet) => sheet.name.trim().toLowerCase() === 'investment');
  if (!investmentSheet) throw new Error('investment sheet not found in workbook');

  const sheetTarget = investmentSheet.relId ? rels.get(investmentSheet.relId) : null;
  const sheetPath = resolveWorkbookTarget(sheetTarget);
  if (!sheetPath) throw new Error('investment sheet relationship not found');

  const sheetXml = readZipText(buffer, entries, sheetPath);
  if (!sheetXml) throw new Error(`${sheetPath} not found`);

  const sharedStrings = parseSharedStrings(readZipText(buffer, entries, 'xl/sharedStrings.xml'));
  const rows = parseWorksheetRows(sheetXml, sharedStrings);

  const getCell = (rowNum, col) => rows.get(rowNum)?.get(col);

  const kschdQty = finiteNumber(getCell(202, COL_QTY));
  const schdQty = finiteNumber(getCell(203, COL_QTY));
  const tqqqQty = finiteNumber(getCell(204, COL_QTY));
  const totalPrincipal = finiteNumber(getCell(2, 'A'));

  if (kschdQty === null || schdQty === null || tqqqQty === null) {
    throw new Error('Holdings quantities (G202:G204) not found');
  }
  if (totalPrincipal === null) {
    throw new Error('Total principal (A2) not found');
  }

  const series = buildSeries(rows);
  if (series.DAILY_EVAL.length === 0 || series.DAILY_INV.length === 0) {
    throw new Error('Portfolio series are empty');
  }

  return {
    kschdQty,
    schdQty,
    tqqqQty,
    totalPrincipal,
    ...series,
  };
}

// ---------------------------------------------------------------------------
// Google Drive fetch
// ---------------------------------------------------------------------------

async function downloadBuffer(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: REQUEST_HEADERS,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response || !response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } finally {
    clearTimeout(timer);
  }
}

function looksLikeZip(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 4 &&
    buffer[0] === 0x50 && buffer[1] === 0x4b // "PK"
  );
}

async function fetchSheetPortfolio(fileId) {
  const id = typeof fileId === 'string' ? fileId.trim() : '';
  if (!id) return null;

  try {
    let buffer = await downloadBuffer(driveDownloadUrl(id));
    if (buffer && !looksLikeZip(buffer)) {
      // 큰 파일에서 Google이 확인 페이지(HTML)를 내려주는 경우 한 번 더 시도합니다.
      buffer = await downloadBuffer(`${driveDownloadUrl(id)}&confirm=t`);
    }
    if (!looksLikeZip(buffer)) return null;
    return parseXlsxPortfolio(buffer);
  } catch (error) {
    return null;
  }
}

module.exports = {
  FETCH_TIMEOUT_MS,
  driveDownloadUrl,
  readZipCentralDirectory,
  extractZipEntry,
  parseXlsxPortfolio,
  fetchSheetPortfolio,
};
