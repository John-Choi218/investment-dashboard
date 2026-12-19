'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DEFAULTS, resetCache } = require('../lib/quotes');
const netlifyLoad = require('../netlify/functions/load');
const netlifyQuotes = require('../netlify/functions/quotes');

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

function fakeFetch({ fail = false } = {}) {
  return async (url) => {
    const u = String(url);
    if (fail) throw new Error('upstream failed');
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

const EXPECTED_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'public, max-age=15',
};

for (const [name, mod] of [
  ['netlify/functions/load.js', netlifyLoad],
  ['netlify/functions/quotes.js', netlifyQuotes],
]) {
  test(`${name}: GET returns 200 valid quote JSON with Netlify v1 shape`, async () => {
    resetCache();
    await withFetch(fakeFetch(), async () => {
      const res = await mod.handler({ httpMethod: 'GET', path: '/api/load' }, {});
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.headers, EXPECTED_HEADERS);
      assert.equal(typeof res.body, 'string');
      const body = JSON.parse(res.body);
      assert.deepEqual(Object.keys(body).sort(), Object.keys(DEFAULTS).sort());
      assert.deepEqual(body, {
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

  test(`${name}: returns 500 JSON when fetchQuotesPayload throws`, async () => {
    resetCache();
    const original = require('../lib/quotes').fetchQuotesPayload;
    const quotesLib = require('../lib/quotes');
    quotesLib.fetchQuotesPayload = async () => {
      throw new Error('boom');
    };
    try {
      const res = await mod.handler({ httpMethod: 'GET' }, {});
      assert.equal(res.statusCode, 500);
      assert.deepEqual(res.headers, EXPECTED_HEADERS);
      const body = JSON.parse(res.body);
      assert.equal(typeof body.error, 'string');
    } finally {
      quotesLib.fetchQuotesPayload = original;
    }
  });
}

test('netlify functions reject non-GET with 405 JSON', async () => {
  const res = await netlifyQuotes.handler({ httpMethod: 'POST' }, {});
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.Allow, 'GET');
  assert.equal(res.headers['Content-Type'], 'application/json; charset=utf-8');
  assert.equal(typeof JSON.parse(res.body).error, 'string');
});
