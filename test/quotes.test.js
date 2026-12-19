'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  DEFAULTS,
  fetchNaver458730,
  fetchKschd,
  getLiveQuotes,
  resetCache,
} = require('../lib/quotes');
const loadHandler = require('../api/load');
const quotesHandler = require('../api/quotes');

function jsonResponse(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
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

async function call(handler, { method = 'GET' } = {}) {
  const res = makeRes();
  await handler({ method }, res);
  return res;
}

function fakeFetch({ naver, schd, tqqq, fx, fail = {} } = {}) {
  return async (url) => {
    const u = String(url);
    if (u.includes('polling.finance.naver.com')) {
      if (fail.naver) throw new Error('naver failed');
      return jsonResponse({
        datas: [
          {
            closePrice: naver.px,
            compareToPreviousClosePrice: naver.diff,
            compareToPreviousPrice: { name: naver.direction },
          },
        ],
      });
    }
    const metaBySymbol = {
      '458730.KS': naver.yahoo,
      SCHD: schd,
      TQQQ: tqqq,
      'KRW=X': fx,
    };
    for (const [symbol, meta] of Object.entries(metaBySymbol)) {
      if (u.includes(`/chart/${symbol}?`)) {
        if (fail[symbol]) throw new Error(`${symbol} failed`);
        return jsonResponse({ chart: { result: [{ meta }] } });
      }
    }
    throw new Error(`Unexpected URL: ${u}`);
  };
}

const LIVE_FIXTURE = {
  naver: { px: '14,405', diff: '200', direction: 'RISING', yahoo: { regularMarketPrice: 14405, chartPreviousClose: 14205 } },
  schd: { regularMarketPrice: 34.19, chartPreviousClose: 33.69 },
  tqqq: { regularMarketPrice: 53.88, chartPreviousClose: 51.51 },
  fx: { regularMarketPrice: 1347.0, chartPreviousClose: 1339.86 },
};

test('naver: RISING and FALLING calculations match app.py', async () => {
  await withFetch(
    fakeFetch({ ...LIVE_FIXTURE, naver: { ...LIVE_FIXTURE.naver, px: '14,405', diff: '200', direction: 'RISING' } }),
    async () => {
      assert.deepEqual(await fetchNaver458730(), [14405, 14205]);
    }
  );

  await withFetch(
    fakeFetch({ ...LIVE_FIXTURE, naver: { ...LIVE_FIXTURE.naver, px: '13,000', diff: '350', direction: 'FALLING' } }),
    async () => {
      assert.deepEqual(await fetchNaver458730(), [13000, 13350]);
    }
  );
});

test('kschd: falls back to Yahoo 458730.KS when Naver fails', async () => {
  await withFetch(
    fakeFetch({
      ...LIVE_FIXTURE,
      fail: { naver: true },
      naver: { ...LIVE_FIXTURE.naver, yahoo: { regularMarketPrice: 14405.4, chartPreviousClose: 14205.2 } },
    }),
    async () => {
      assert.deepEqual(await fetchKschd(), [14405, 14205]);
    }
  );
});

test('getLiveQuotes: returns all 8 fields from upstream', async () => {
  resetCache();
  await withFetch(fakeFetch(LIVE_FIXTURE), async () => {
    assert.deepEqual(await getLiveQuotes(), {
      kschdPx: 14405,
      kschdPrev: 14205,
      schdPx: 34.19,
      schdPrev: 33.69,
      tqqqPx: 53.88,
      tqqqPrev: 51.51,
      fx: 1347,
      fxPrev: 1339.86,
    });
  });
});

test('getLiveQuotes: failed upstream keeps DEFAULTS / previous good values', async () => {
  resetCache();
  await withFetch(
    fakeFetch({
      ...LIVE_FIXTURE,
      fail: { SCHD: true },
    }),
    async () => {
      const result = await getLiveQuotes();
      assert.equal(result.kschdPx, 14405);
      assert.equal(result.schdPx, DEFAULTS.schdPx);
      assert.equal(result.schdPrev, DEFAULTS.schdPrev);
      assert.equal(result.tqqqPx, 53.88);
      assert.equal(result.fx, 1347);
    }
  );
});

test('/api/load and /api/quotes return 200 valid quote JSON with cache header', async () => {
  for (const handler of [loadHandler, quotesHandler]) {
    resetCache();
    await withFetch(fakeFetch(LIVE_FIXTURE), async () => {
      const res = await call(handler, { method: 'GET' });
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['cache-control'], 'public, s-maxage=15, stale-while-revalidate=30');
      assert.deepEqual(Object.keys(res.body).sort(), Object.keys(DEFAULTS).sort());
      assert.deepEqual(res.body, {
        kschdPx: 14405,
        kschdPrev: 14205,
        schdPx: 34.19,
        schdPrev: 33.69,
        tqqqPx: 53.88,
        tqqqPrev: 51.51,
        fx: 1347,
        fxPrev: 1339.86,
      });
    });
  }
});

test('quotes API rejects non-GET methods with 405', async () => {
  const res = await call(quotesHandler, { method: 'POST' });
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, 'GET');
});
