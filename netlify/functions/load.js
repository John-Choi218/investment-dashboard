'use strict';

const quotesLib = require('../../lib/quotes');
const sheetLib = require('../../lib/sheet');

const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'public, max-age=5',
};

exports.handler = async (event, context) => {
  const method = event && event.httpMethod;
  if (method && method !== 'GET') {
    return {
      statusCode: 405,
      headers: { ...HEADERS, Allow: 'GET' },
      body: JSON.stringify({ error: 'GET 요청만 지원합니다.' }),
    };
  }

  try {
    const [quotes, portfolio] = await Promise.all([
      quotesLib.fetchQuotesPayload(),
      sheetLib.fetchSheetPortfolio(process.env.DRIVE_FILE_ID),
    ]);
    const payload = portfolio ? { ...quotes, portfolio } : quotes;
    return {
      statusCode: 200,
      headers: HEADERS,
      body: JSON.stringify(payload),
    };
  } catch (error) {
    return {
      statusCode: 500,
      headers: HEADERS,
      body: JSON.stringify({ error: '시세를 불러오지 못했습니다.' }),
    };
  }
};
