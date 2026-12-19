'use strict';

const quotesLib = require('../lib/quotes');
const sheetLib = require('../lib/sheet');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=5, stale-while-revalidate=10');

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'GET 요청만 지원합니다.' });
  }

  try {
    const [quotes, portfolio] = await Promise.all([
      quotesLib.fetchQuotesPayload(),
      sheetLib.fetchSheetPortfolio(process.env.DRIVE_FILE_ID),
    ]);
    const payload = portfolio ? { ...quotes, portfolio } : quotes;
    return res.status(200).json(payload);
  } catch (error) {
    return res.status(200).json({ ...quotesLib.DEFAULTS });
  }
};
