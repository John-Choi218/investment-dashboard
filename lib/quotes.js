'use strict';

const DEFAULTS = Object.freeze({
  kschdPx: 14355,
  kschdPrev: 14205,
  schdPx: 33.69,
  schdPrev: 33.69,
  tqqqPx: 51.51,
  tqqqPrev: 51.51,
  fx: 1336.15,
  fxPrev: 1336.15,
});

const HEADERS = { 'User-Agent': 'Mozilla/5.0' };
const FETCH_TIMEOUT_MS = 4000;

// Vercel 서버리스 인스턴스가 유지되는 동안 마지막 성공 값을 보관합니다.
// (원본 app.py의 quotes_cache.json과 같은 역할)
let cachedQuotes = {};

function resetCache() {
  cachedQuotes = {};
}

function roundValue(value, decimals = 0) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, { headers: HEADERS, signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} for ${url}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYahooPair(symbol, decimals = 2) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1d&range=1d`;
  const data = await fetchJson(url);
  const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
  if (!meta) {
    throw new Error(`No chart meta for ${symbol}`);
  }

  const pxRaw = meta.regularMarketPrice;
  if (pxRaw === null || pxRaw === undefined) {
    throw new Error(`No price for ${symbol}`);
  }
  const px = Number(pxRaw);
  if (!Number.isFinite(px)) {
    throw new Error(`Invalid price for ${symbol}`);
  }

  const prevRaw = meta.chartPreviousClose || meta.previousClose || px;
  const prev = Number(prevRaw);
  if (!Number.isFinite(prev)) {
    throw new Error(`Invalid previous close for ${symbol}`);
  }

  return [roundValue(px, decimals), roundValue(prev, decimals)];
}

async function fetchNaver458730() {
  const url = 'https://polling.finance.naver.com/api/realtime/domestic/stock/458730';
  const data = await fetchJson(url);
  const item = data && data.datas && data.datas[0];
  if (!item) {
    throw new Error('No Naver quote data for 458730');
  }

  const pxRaw = String(item.closePrice === null || item.closePrice === undefined ? '' : item.closePrice)
    .replace(/,/g, '')
    .trim();
  if (!pxRaw) {
    throw new Error('No closePrice for 458730');
  }
  const px = Number(pxRaw);
  if (!Number.isFinite(px)) {
    throw new Error('Invalid closePrice for 458730');
  }

  const diffRaw = String(
    item.compareToPreviousClosePrice === null || item.compareToPreviousClosePrice === undefined
      ? '0'
      : item.compareToPreviousClosePrice
  )
    .replace(/,/g, '')
    .trim();
  const diff = diffRaw ? Math.abs(Number(diffRaw)) : 0;
  if (!Number.isFinite(diff)) {
    throw new Error('Invalid compareToPreviousClosePrice for 458730');
  }

  const direction = (item.compareToPreviousPrice && item.compareToPreviousPrice.name) || '';
  let prev;
  if (direction === 'FALLING') {
    prev = px + diff;
  } else if (direction === 'RISING') {
    prev = px - diff;
  } else {
    prev = px;
  }

  return [roundValue(px, 0), roundValue(prev, 0)];
}

async function fetchKschd() {
  try {
    return await fetchNaver458730();
  } catch (error) {
    return await fetchYahooPair('458730.KS', 0);
  }
}

async function getLiveQuotes() {
  const result = { ...DEFAULTS, ...cachedQuotes };
  const tasks = [
    { pxKey: 'kschdPx', prevKey: 'kschdPrev', fetchPair: fetchKschd },
    { pxKey: 'schdPx', prevKey: 'schdPrev', fetchPair: () => fetchYahooPair('SCHD', 2) },
    { pxKey: 'tqqqPx', prevKey: 'tqqqPrev', fetchPair: () => fetchYahooPair('TQQQ', 2) },
    { pxKey: 'fx', prevKey: 'fxPrev', fetchPair: () => fetchYahooPair('KRW=X', 2) },
  ];

  const settled = await Promise.allSettled(
    tasks.map(async (task) => ({
      ...task,
      pair: await task.fetchPair(),
    }))
  );

  let updated = false;
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    const { pxKey, prevKey, pair } = item.value;
    const [pxVal, prevVal] = pair;
    if (pxVal && pxVal > 0) {
      result[pxKey] = pxVal;
      result[prevKey] = prevVal && prevVal > 0 ? prevVal : pxVal;
      updated = true;
    }
  }

  if (updated) {
    cachedQuotes = { ...result };
  }
  return result;
}

// Netlify Functions(v1) 등에서 공통으로 사용하는 시세 페이로드 조회 함수입니다.
async function fetchQuotesPayload() {
  return await getLiveQuotes();
}

function createQuotesHandler() {
  return async function handler(req, res) {
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');

    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ error: 'GET 요청만 지원합니다.' });
    }

    try {
      const quotes = await getLiveQuotes();
      return res.status(200).json(quotes);
    } catch (error) {
      return res.status(200).json({ ...DEFAULTS });
    }
  };
}

module.exports = {
  DEFAULTS,
  fetchJson,
  fetchYahooPair,
  fetchNaver458730,
  fetchKschd,
  getLiveQuotes,
  fetchQuotesPayload,
  createQuotesHandler,
  resetCache,
};
