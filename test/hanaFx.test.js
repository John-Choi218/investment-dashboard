'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// index.html <script> 안의 하나은행 환율 조회 블록을 그대로 꺼내 테스트합니다.
const HTML_PATH = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(HTML_PATH, 'utf8');
const START = '// >>> HANA-FX-START';
const END = '// <<< HANA-FX-END';
const startIdx = html.indexOf(START);
const endIdx = html.indexOf(END);
if (startIdx < 0 || endIdx < 0) throw new Error('HANA-FX block markers not found in index.html');
const blockCode = html.slice(startIdx, endIdx);
const { parseHanaFx, HANA_FX_URL, HANA_FX_TIMEOUT_MS } = new Function(
  `${blockCode}; return { parseHanaFx, HANA_FX_URL, HANA_FX_TIMEOUT_MS };`
)();

test('HANA_FX_URL: points to the Naver KEB (하나은행) USD/KRW quote endpoint', () => {
  assert.match(HANA_FX_URL, /m\.search\.naver\.com\/p\/csearch\/content\/qapirender\.nhn\?/);
  assert.match(HANA_FX_URL, /pkid=141/);
  assert.match(HANA_FX_URL, /u1=keb/);
  assert.match(HANA_FX_URL, /u3=USD/);
  assert.match(HANA_FX_URL, /u4=KRW/);
  assert.ok(HANA_FX_TIMEOUT_MS > 0 && HANA_FX_TIMEOUT_MS <= 10000);
  assert.match(blockCode, /AbortController/);
  assert.match(blockCode, /_t=\$\{Date\.now\(\)\}/);
});

test('parseHanaFx: parses the Naver calculator response value', () => {
  const sample = {
    pkid: 141,
    count: 1,
    country: [
      { value: '1', subValue: '1 달러', currencyUnit: '달러' },
      { value: '1,334.30', subValue: '1,334.30 원', currencyUnit: '원' }
    ]
  };
  assert.equal(parseHanaFx(sample), 1334.3);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: '950' }] }), 950);
});

test('parseHanaFx: rejects missing, malformed or out-of-range values', () => {
  assert.equal(parseHanaFx(null), null);
  assert.equal(parseHanaFx({}), null);
  assert.equal(parseHanaFx({ country: [] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: '' }] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: 'abc' }] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: '500' }] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: '3,000' }] }), null);
  assert.equal(parseHanaFx({ country: [{ value: '1' }, { value: '12,345.60' }] }), null);
});
