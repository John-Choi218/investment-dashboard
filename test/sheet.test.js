'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sheetLib = require('../lib/sheet');
const quotesLib = require('../lib/quotes');
const netlifyLoad = require('../netlify/functions/load');
const netlifyQuotes = require('../netlify/functions/quotes');
const loadHandler = require('../api/load');
const quotesHandler = require('../api/quotes');

function findLatestWorkbook() {
  const candidates = [
    process.env.INVESTMENT_XLSX,
    path.join(__dirname, '..', '..', '..', 'downloads', 'investment_latest.xlsx'),
    '/workspace/downloads/investment_latest.xlsx',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

const XLSX_PATH = findLatestWorkbook();
const XLSX_BUF = XLSX_PATH ? fs.readFileSync(XLSX_PATH) : null;
const MISSING_FIXTURE = XLSX_BUF ? false : 'downloads/investment_latest.xlsx 없음';

function xlsxArrayBuffer() {
  return XLSX_BUF.buffer.slice(XLSX_BUF.byteOffset, XLSX_BUF.byteOffset + XLSX_BUF.byteLength);
}

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
  };
}

function zipResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    arrayBuffer: async () => xlsxArrayBuffer(),
  };
}

function htmlResponse() {
  return {
    ok: true,
    status: 200,
    headers: { get: () => 'text/html' },
    arrayBuffer: async () => Buffer.from('<!DOCTYPE html><html>sign in</html>').buffer,
  };
}

function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    setHeader(key, value) {
      this.headers[String(key).toLowerCase()] = value;
    },
  };
}

async function withFetch(fetchImpl, fn) {
  const original = global.fetch;
  global.fetch = fetchImpl;
  try {
    return await fn();
  } finally {
    global.fetch = original;
  }
}

async function withDriveFileId(value, fn) {
  const had = Object.prototype.hasOwnProperty.call(process.env, 'DRIVE_FILE_ID');
  const prev = process.env.DRIVE_FILE_ID;
  if (value === undefined) delete process.env.DRIVE_FILE_ID;
  else process.env.DRIVE_FILE_ID = value;
  try {
    return await fn();
  } finally {
    if (had) process.env.DRIVE_FILE_ID = prev;
    else delete process.env.DRIVE_FILE_ID;
  }
}

function fakeFetch({ drive, driveCalls = [] } = {}) {
  return async (url) => {
    const u = String(url);
    if (u.startsWith('https://drive.google.com/')) {
      driveCalls.push(u);
      if (typeof drive === 'function') return drive(u);
      if (drive) return drive;
      throw new Error('drive unexpected');
    }
    if (u.includes('polling.finance.naver.com')) {
      return jsonResponse({
        datas: [
          {
            closePrice: '14,405',
            compareToPreviousClosePrice: '200',
            compareToPreviousPrice: { name: 'RISING' },
          },
        ],
      });
    }
    const metaBySymbol = {
      SCHD: { regularMarketPrice: 34.19, chartPreviousClose: 33.69 },
      TQQQ: { regularMarketPrice: 53.88, chartPreviousClose: 51.51 },
      'KRW=X': { regularMarketPrice: 1347.0, chartPreviousClose: 1339.86 },
    };
    for (const [symbol, meta] of Object.entries(metaBySymbol)) {
      if (u.includes(`/chart/${symbol}?`)) {
        return jsonResponse({ chart: { result: [{ meta }] } });
      }
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
}

test('parseXlsxPortfolio: investment_latest.xlsx holdings and principal', { skip: MISSING_FIXTURE }, () => {
  const portfolio = sheetLib.parseXlsxPortfolio(XLSX_BUF);
  assert.equal(portfolio.kschdQty, 7221);
  assert.equal(portfolio.schdQty, 2052);
  assert.equal(portfolio.tqqqQty, 567);
  assert.equal(Math.round(portfolio.totalPrincipal), 181508416);
});

test('parseXlsxPortfolio: series lengths, endpoints and consistency', { skip: MISSING_FIXTURE }, () => {
  const p = sheetLib.parseXlsxPortfolio(XLSX_BUF);

  assert.equal(p.DAILY_INV.length, 71);
  assert.equal(p.DAILY_EVAL.length, 68);
  assert.equal(p.DAILY_PRIN.length, 68);
  assert.equal(p.INV_SERIES.length, 33);
  assert.equal(p.EVAL_SERIES.length, 32);
  assert.equal(p.CUM_PRINCIPAL_SERIES.length, 32);

  assert.deepEqual(p.DAILY_INV[0], ['23.12.18', 16000000]);
  assert.deepEqual(p.DAILY_INV[p.DAILY_INV.length - 1], ['26.11.20', 530700]);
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

  // DAILY_PRIN은 DAILY_INV의 누적합과 일치해야 합니다.
  let cumulative = 0;
  p.DAILY_INV.forEach(([, value]) => { cumulative += value; });
  assert.equal(cumulative, 181508416);
});

test('fetchSheetPortfolio: missing file id returns null without calling fetch', async () => {
  for (const id of [undefined, null, '', '   ']) {
    let called = false;
    await withFetch(async () => { called = true; throw new Error('should not fetch'); }, async () => {
      assert.equal(await sheetLib.fetchSheetPortfolio(id), null);
    });
    assert.equal(called, false);
  }
});

test('fetchSheetPortfolio: downloads from Drive uc endpoint and parses xlsx', { skip: MISSING_FIXTURE }, async () => {
  const calls = [];
  await withFetch(fakeFetch({ drive: () => zipResponse(), driveCalls: calls }), async () => {
    const portfolio = await sheetLib.fetchSheetPortfolio('test-file-id');
    assert.ok(portfolio);
    assert.equal(portfolio.kschdQty, 7221);
    assert.equal(portfolio.tqqqQty, 567);
    assert.equal(portfolio.DAILY_EVAL.length, 68);
    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'https://drive.google.com/uc?export=download&id=test-file-id');
  });
});

test('fetchSheetPortfolio: error, HTTP failure and HTML response return null', async () => {
  await withFetch(async () => { throw new Error('network down'); }, async () => {
    assert.equal(await sheetLib.fetchSheetPortfolio('test-file-id'), null);
  });

  await withFetch(async () => ({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }), async () => {
    assert.equal(await sheetLib.fetchSheetPortfolio('test-file-id'), null);
  });

  const calls = [];
  await withFetch(fakeFetch({ drive: () => htmlResponse(), driveCalls: calls }), async () => {
    assert.equal(await sheetLib.fetchSheetPortfolio('test-file-id'), null);
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'https://drive.google.com/uc?export=download&id=test-file-id&confirm=t');
});

test('netlify functions: include portfolio and 5s cache when DRIVE_FILE_ID is set', { skip: MISSING_FIXTURE }, async () => {
  await withDriveFileId('test-file-id', async () => {
    for (const mod of [netlifyLoad, netlifyQuotes]) {
      quotesLib.resetCache();
      await withFetch(fakeFetch({ drive: () => zipResponse() }), async () => {
        const res = await mod.handler({ httpMethod: 'GET' }, {});
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.headers, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=5',
        });
        const body = JSON.parse(res.body);
        assert.equal(body.kschdPx, 14405);
        assert.ok(body.portfolio);
        assert.equal(body.portfolio.kschdQty, 7221);
        assert.equal(body.portfolio.schdQty, 2052);
        assert.equal(body.portfolio.tqqqQty, 567);
        assert.equal(Math.round(body.portfolio.totalPrincipal), 181508416);
        assert.equal(body.portfolio.DAILY_INV.length, 71);
        assert.equal(body.portfolio.DAILY_EVAL.length, 68);
      });
    }
  });
});

test('vercel api handlers: include portfolio and 5s cache when DRIVE_FILE_ID is set', { skip: MISSING_FIXTURE }, async () => {
  await withDriveFileId('test-file-id', async () => {
    for (const handler of [loadHandler, quotesHandler]) {
      quotesLib.resetCache();
      await withFetch(fakeFetch({ drive: () => zipResponse() }), async () => {
        const res = makeRes();
        await handler({ method: 'GET' }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['cache-control'], 'public, s-maxage=5, stale-while-revalidate=10');
        assert.equal(res.body.kschdPx, 14405);
        assert.ok(res.body.portfolio);
        assert.equal(res.body.portfolio.kschdQty, 7221);
        assert.equal(res.body.portfolio.DAILY_EVAL.length, 68);
      });
    }
  });
});

test('handlers: omit portfolio when sheet fetch fails (graceful fallback)', { skip: MISSING_FIXTURE }, async () => {
  await withDriveFileId('test-file-id', async () => {
    quotesLib.resetCache();
    await withFetch(fakeFetch({ drive: () => { throw new Error('drive failed'); } }), async () => {
      const res = await netlifyQuotes.handler({ httpMethod: 'GET' }, {});
      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.equal(body.portfolio, undefined);
      assert.deepEqual(Object.keys(body).sort(), Object.keys(quotesLib.DEFAULTS).sort());
    });
  });
});
