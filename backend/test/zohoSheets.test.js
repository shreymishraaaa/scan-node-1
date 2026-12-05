const test = require('node:test');
const assert = require('node:assert/strict');
const zoho = require('../src/services/zohoSheets.service');
const { resolveSheetRef } = require('../src/services/googleSheets.service');

const RESOURCE_ID = 'abcdef1234567890abcdef1234567890abcdef12';

test('extractZohoResourceId parses Zoho Sheet links and zoho: refs, ignores Google links', () => {
  assert.equal(zoho.extractZohoResourceId(`https://sheet.zoho.in/sheet/open/${RESOURCE_ID}?sheetid=0&range=A1`), RESOURCE_ID);
  assert.equal(zoho.extractZohoResourceId(`https://sheet.zoho.com/sheet/ownerview/${RESOURCE_ID}`), RESOURCE_ID);
  assert.equal(zoho.extractZohoResourceId(`zoho:${RESOURCE_ID}`), RESOURCE_ID);
  assert.equal(zoho.extractZohoResourceId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'), null);
});

test('resolveSheetRef stores Zoho workbooks with a zoho: prefix and Google sheets as bare IDs', () => {
  assert.equal(resolveSheetRef(`https://sheet.zoho.in/sheet/open/${RESOURCE_ID}`), `zoho:${RESOURCE_ID}`);
  assert.equal(
    resolveSheetRef('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit'),
    '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
  );
});

test('fetchZohoValues authenticates once and returns a [headers, ...rows] grid', async () => {
  const saved = { ...process.env };
  const realFetch = global.fetch;
  const calls = [];
  Object.assign(process.env, {
    ZOHO_CLIENT_ID: 'id', ZOHO_CLIENT_SECRET: 'secret', ZOHO_REFRESH_TOKEN: 'refresh', ZOHO_DATA_CENTER: 'in',
  });
  global.fetch = async (url, options) => {
    calls.push({ url: String(url), body: String(options.body), auth: options.headers.Authorization });
    if (String(url).includes('accounts.zoho.in')) {
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    }
    const method = new URLSearchParams(String(options.body)).get('method');
    if (method === 'worksheet.list') {
      return new Response(JSON.stringify({ status: 'success', worksheet_names: [{ worksheet_name: 'Guests', worksheet_id: '0#' }] }));
    }
    return new Response(JSON.stringify({
      status: 'success',
      records: [
        { row_index: 2, name: 'Ada', email: 'ada@example.com' },
        { row_index: 3, name: 'Grace', email: 'grace@example.com' },
      ],
    }));
  };
  try {
    assert.deepEqual(await zoho.listZohoTabs(RESOURCE_ID), ['Guests']);
    assert.deepEqual(await zoho.fetchZohoValues(RESOURCE_ID, 'Guests'), [
      ['name', 'email'],
      ['Ada', 'ada@example.com'],
      ['Grace', 'grace@example.com'],
    ]);
    assert.equal(calls.filter((call) => call.url.includes('accounts.zoho.in')).length, 1);
    const apiCall = calls.at(-1);
    assert.equal(apiCall.url, `https://sheet.zoho.in/api/v2/${RESOURCE_ID}`);
    assert.equal(apiCall.auth, 'Zoho-oauthtoken tok');

    global.fetch = async () => new Response(JSON.stringify({ status: 'failure', error_code: 2830, error_message: 'Resource does not exist' }));
    await assert.rejects(zoho.listZohoTabs(RESOURCE_ID), /not found/);
  } finally {
    global.fetch = realFetch;
    process.env = saved;
  }
});
