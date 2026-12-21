'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// index.html <script> 안의 내장 CSV 파서 블록(외부 의존성 0)을 그대로 꺼내 테스트합니다.
const HTML_PATH = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');
const START = '// >>> CSV-PARSER-START';
const END = '// <<< CSV-PARSER-END';
const startIdx = html.indexOf(START);
const endIdx = html.indexOf(END);
if (startIdx < 0 || endIdx < 0) throw new Error('CSV parser block markers not found in index.html');
const parserCode = html.slice(startIdx, endIdx);
const { parseCsv, parseSheetNumber, parsePublishedCsv, extractCsvHoldings } = new Function(
  `${parserCode}; return { parseCsv, parseSheetNumber, parsePublishedCsv, extractCsvHoldings };`
)();

function findLatestCsv() {
  const candidates = [
    process.env.INVESTMENT_CSV,
    path.join(__dirname, '..', '..', '..', 'downloads', 'investment_latest.csv'),
    '/workspace/downloads/investment_latest.csv',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const CSV_PATH = findLatestCsv();
const CSV_TEXT = CSV_PATH ? fs.readFileSync(CSV_PATH, 'utf8') : null;
const MISSING_FIXTURE = CSV_TEXT ? false : 'downloads/investment_latest.csv 없음';

function csvEscape(value) {
  const s = String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(rows) {
  return rows.map((row) => row.map(csvEscape).join(',')).join('\r\n') + '\r\n';
}

function blankRow(width = 24) {
  return new Array(width).fill('');
}

test('parseCsv: RFC-4180 quoted fields, commas, escaped quotes, multiline and CRLF', () => {
  const text = [
    'a,"b,c","say ""hi""",d',
    '"line1',
    'line2",2,3',
    'x,y',
  ].join('\r\n') + '\r\n';
  assert.deepEqual(parseCsv(text), [
    ['a', 'b,c', 'say "hi"', 'd'],
    ['line1\r\nline2', '2', '3'],
    ['x', 'y'],
  ]);
  // BOM, LF only
  assert.deepEqual(parseCsv('\uFEFFa,b\nc,d\n'), [['a', 'b'], ['c', 'd']]);
});

test('parseSheetNumber: Korean money, currency symbols, percent, errors and dashes', () => {
  assert.equal(parseSheetNumber(' ₩ 181,508,416 '), 181508416);
  assert.equal(parseSheetNumber('-₩ 14,747,500 '), -14747500);
  assert.equal(parseSheetNumber('$ 34.19 '), 34.19);
  assert.equal(parseSheetNumber('70.37%'), 70.37);
  assert.equal(parseSheetNumber('70 '), 70);
  assert.equal(parseSheetNumber(' ₩ 1,345.54 '), 1345.54);
  assert.equal(parseSheetNumber('#DIV/0!'), null);
  assert.equal(parseSheetNumber(' ₩ - '), null);
  assert.equal(parseSheetNumber('-'), null);
  assert.equal(parseSheetNumber(''), null);
  assert.equal(parseSheetNumber(null), null);
});

test('parsePublishedCsv: reads Row 1 quotes, A2 principal, holdings block and series from a sheet-shaped CSV', () => {
  const rows = [];
  for (let i = 0; i < 204; i++) rows.push(blankRow());

  // 1행: N1:Q1 현재가, S1:V1 전일 종가
  ['14405', '34.19', '53.88', '1345.54'].forEach((v, i) => { rows[0][13 + i] = v; });
  ['14205', '33.69', '51.51', '1345.54'].forEach((v, i) => { rows[0][18 + i] = v; });
  // 2행: A2 총 투자 원금
  rows[1][0] = ' ₩ 1,000,000 ';
  rows[1][3] = '#DIV/0!';
  // 4행: 헤더 (따옴표 안 줄바꿈 포함)
  rows[3][0] = '날짜';
  rows[3][22] = '남은 금액 SCHD로\n최종 매수 금액';

  // 5~8행: 기록 2건 (종목별 후속 행, QQQ 종료 행 포함)
  const r5 = blankRow(); r5[0] = '2024'; r5[1] = '1'; r5[2] = '2';
  r5[3] = ' ₩ 100,000 '; r5[6] = '10'; r5[7] = ' ₩ 120,000 '; r5[12] = 'K-SCHD';
  const r6 = blankRow(); r6[3] = ' ₩ 50,000 '; r6[7] = ' ₩ 30,000 '; r6[12] = 'SCHD';
  const r7 = blankRow(); r7[12] = 'TQQQ';
  const r8 = blankRow(); r8[0] = '2024'; r8[1] = '1'; r8[2] = '3';
  r8[3] = '-₩ 20,000 '; r8[7] = ' ₩ 105,000 '; r8[12] = 'QQQ';
  rows[4] = r5; rows[5] = r6; rows[6] = r7; rows[7] = r8;
  // 날짜 없는 계산용 블록은 기록에 합산되지 않아야 합니다.
  const r8b = blankRow(); r8b[3] = ' ₩ 999,999 '; r8b[7] = ' ₩ 999,999 '; r8b[12] = 'K-SCHD';
  rows[8] = r8b;
  // 202~204행: 현재 보유 블록
  rows[201][6] = '7221'; rows[201][12] = 'K-SCHD';
  rows[202][6] = '2052'; rows[202][12] = 'SCHD';
  rows[203][6] = '557'; rows[203][12] = 'TQQQ';

  const payload = parsePublishedCsv(toCsv(rows));
  assert.ok(payload);
  assert.equal(payload.kschdPx, 14405);
  assert.equal(payload.schdPx, 34.19);
  assert.equal(payload.tqqqPx, 53.88);
  assert.equal(payload.fx, 1345.54);
  assert.equal(payload.kschdPrev, 14205);
  assert.equal(payload.schdPrev, 33.69);
  assert.equal(payload.tqqqPrev, 51.51);
  assert.equal(payload.fxPrev, 1345.54);

  const p = payload.portfolio;
  assert.equal(p.kschdQty, 7221);
  assert.equal(p.schdQty, 2052);
  assert.equal(p.tqqqQty, 557);
  assert.equal(p.totalPrincipal, 1000000);
  assert.deepEqual(p.DAILY_INV, [['24.01.02', 150000], ['24.01.03', -20000]]);
  assert.deepEqual(p.DAILY_EVAL, [['24.01.02', 150000], ['24.01.03', 105000]]);
  assert.deepEqual(p.DAILY_PRIN, [150000, 130000]);
  assert.deepEqual(p.INV_SERIES, [['24.01', 130000]]);
  assert.deepEqual(p.EVAL_SERIES, [['24.01', 105000]]);
  assert.deepEqual(p.CUM_PRINCIPAL_SERIES, [130000]);
});

test('parsePublishedCsv: falls back to scanning the bottom holding block when rows are shifted', () => {
  const rows = [];
  const header = blankRow(); header[0] = '날짜';
  rows.push(header); // 1행 — 시세 없음
  const principal = blankRow(); principal[0] = ' ₩ 500 '; rows.push(principal);
  rows.push(blankRow());
  const hdr = blankRow(); hdr[0] = '날짜'; rows.push(hdr);
  const d1 = blankRow(); d1[0] = '2024'; d1[1] = '1'; d1[2] = '2'; d1[3] = ' ₩ 500 '; d1[7] = ' ₩ 600 '; d1[12] = 'TQQQ'; rows.push(d1);
  const hold1 = blankRow(); hold1[6] = '111'; hold1[12] = 'K-SCHD'; rows.push(hold1);
  const hold2 = blankRow(); hold2[6] = '222'; hold2[12] = 'SCHD'; rows.push(hold2);
  const hold3 = blankRow(); hold3[6] = '333'; hold3[12] = 'TQQQ'; rows.push(hold3);

  const payload = parsePublishedCsv(toCsv(rows));
  assert.ok(payload);
  assert.equal(payload.portfolio.kschdQty, 111);
  assert.equal(payload.portfolio.schdQty, 222);
  assert.equal(payload.portfolio.tqqqQty, 333);
  assert.equal(payload.portfolio.totalPrincipal, 500);
  assert.equal(payload.kschdPx, undefined);
});

test('extractCsvHoldings: newest holding block at the bottom wins over G202:G204 fixed rows', () => {
  const rows = [];
  for (let i = 0; i < 213; i++) rows.push(blankRow());

  rows[0][13] = '14405'; rows[0][14] = '34.19'; rows[0][15] = '53.88'; rows[0][16] = '1345.54';
  rows[1][0] = ' ₩ 1,000,000 ';
  rows[3][0] = '날짜';
  // 5행: 날짜 기록 1건 (시계열 최소 요건)
  rows[4][0] = '2026'; rows[4][1] = '12'; rows[4][2] = '21';
  rows[4][3] = ' ₩ 733,561 '; rows[4][6] = '7221'; rows[4][7] = ' ₩ 104,451,765 '; rows[4][12] = 'K-SCHD';
  rows[5][6] = '2052'; rows[5][7] = ' ₩ 93,561,063 '; rows[5][12] = 'SCHD';
  rows[6][6] = '537'; rows[6][7] = ' ₩ 39,328,662 '; rows[6][12] = 'TQQQ';
  // 202~204행: 예전 현재 보유 블록 (SCHD 2,052주)
  rows[201][6] = '7221'; rows[201][12] = 'K-SCHD';
  rows[202][6] = '2052'; rows[202][12] = 'SCHD';
  rows[203][6] = '537'; rows[203][12] = 'TQQQ';
  // 시트 아래에 사용자가 추가한 최신 보유 블록 (SCHD 2,068주)
  rows[205][6] = '7221'; rows[205][12] = 'K-SCHD';
  rows[206][6] = '2068'; rows[206][12] = 'SCHD';
  rows[207][6] = '537'; rows[207][12] = 'TQQQ';
  // 그 아래에 다시 붙은 블록은 SCHD 수량이 아직 '로드 중...' 이라 이전 최신값(2,068)을 유지해야 합니다.
  rows[209][6] = '7221'; rows[209][12] = 'K-SCHD';
  rows[210][6] = '로드 중...'; rows[210][12] = 'SCHD';
  rows[211][6] = '537'; rows[211][12] = 'TQQQ';

  assert.deepEqual(extractCsvHoldings(rows), { kschdQty: 7221, schdQty: 2068, tqqqQty: 537 });

  const payload = parsePublishedCsv(toCsv(rows));
  assert.ok(payload);
  assert.equal(payload.portfolio.kschdQty, 7221);
  assert.equal(payload.portfolio.schdQty, 2068);
  assert.equal(payload.portfolio.tqqqQty, 537);
});

test('parsePublishedCsv: returns null for empty or malformed input', () => {
  assert.equal(parsePublishedCsv(''), null);
  assert.equal(parsePublishedCsv('a,b\nc,d'), null);
  assert.equal(parsePublishedCsv('not,a,sheet\n' + 'x'.repeat(10)), null);
  assert.equal(parsePublishedCsv(null), null);
});

test('parsePublishedCsv: live published investment CSV snapshot', { skip: MISSING_FIXTURE }, () => {
  const payload = parsePublishedCsv(CSV_TEXT);
  assert.ok(payload, `${CSV_PATH} should parse`);

  // 1행 시세·전일 종가
  assert.equal(payload.kschdPx, 14405);
  assert.equal(payload.schdPx, 34.19);
  assert.equal(payload.tqqqPx, 53.88);
  assert.equal(payload.fx, 1345.54);
  assert.equal(payload.kschdPrev, 14205);
  assert.equal(payload.schdPrev, 33.69);
  assert.equal(payload.tqqqPrev, 51.51);
  assert.equal(payload.fxPrev, 1345.54);

  const p = payload.portfolio;
  assert.equal(p.kschdQty, 7221);
  assert.equal(p.schdQty, 2052);
  assert.equal(p.tqqqQty, 557);
  assert.equal(p.totalPrincipal, 181508416);

  assert.equal(p.DAILY_INV.length, 71);
  assert.equal(p.DAILY_EVAL.length, 68);
  assert.equal(p.DAILY_PRIN.length, 68);
  assert.equal(p.INV_SERIES.length, 33);
  assert.equal(p.EVAL_SERIES.length, 32);
  assert.equal(p.CUM_PRINCIPAL_SERIES.length, 32);

  assert.deepEqual(p.DAILY_INV[0], ['23.12.18', 16000000]);
  assert.deepEqual(p.DAILY_INV[p.DAILY_INV.length - 1], ['26.11.20', 530700]);
  assert.deepEqual(p.DAILY_INV.find(([k]) => k === '26.06.02'), ['26.06.02', -14747500]);
  assert.deepEqual(p.DAILY_EVAL[0], ['24.01.02', 21733760]);
  assert.deepEqual(p.DAILY_EVAL[p.DAILY_EVAL.length - 1], ['26.11.20', 228588638]);
  assert.equal(p.DAILY_PRIN[0], 23621085);
  assert.equal(p.DAILY_PRIN[p.DAILY_PRIN.length - 1], 181508416);
  assert.deepEqual(p.INV_SERIES[0], ['23.12', 20000000]);
  assert.deepEqual(p.INV_SERIES[p.INV_SERIES.length - 1], ['26.11', 530700]);
  assert.deepEqual(p.EVAL_SERIES[0], ['24.01', 34428166]);
  assert.deepEqual(p.EVAL_SERIES[p.EVAL_SERIES.length - 1], ['26.11', 228588638]);
  assert.equal(p.CUM_PRINCIPAL_SERIES[0], 32872701);
  assert.equal(p.CUM_PRINCIPAL_SERIES[p.CUM_PRINCIPAL_SERIES.length - 1], 181508416);

  let cumulative = 0;
  p.DAILY_INV.forEach(([, value]) => { cumulative += value; });
  assert.equal(cumulative, 181508416);
});
