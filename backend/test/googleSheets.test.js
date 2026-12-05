const test = require('node:test');
const assert = require('node:assert/strict');
const {
  extractSpreadsheetId,
  formatSheetRange,
  parseSheetRows,
  getSheetsIntegrationStatus,
} = require('../src/services/googleSheets.service');

test('extractSpreadsheetId parses full Google Sheets URLs and raw IDs', () => {
  assert.equal(
    extractSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'),
    '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
  );
  assert.equal(
    extractSpreadsheetId('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'),
    '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms'
  );
  assert.throws(() => extractSpreadsheetId('not valid!'), /Invalid Google Sheet URL/);
  assert.throws(() => extractSpreadsheetId(''), /Provide a Google Sheet URL/);
});

test('formatSheetRange escapes single quotes and quotes tab names', () => {
  assert.equal(formatSheetRange('ScanNode Check-ins', 'A1'), "'ScanNode Check-ins'!A1");
  assert.equal(formatSheetRange("Guest's List", 'A:Z'), "'Guest''s List'!A:Z");
});

test('parseSheetRows validates headers, extra columns, duplicates, and invalid emails', () => {
  const { guests, rejectedRows } = parseSheetRows([
    ['Company', ' Email ', 'Name'],
    ['ACME', 'Ada@Example.com', 'Ada Lovelace'],
    ['', '', ''],
    ['ACME', 'ada@example.com', 'Ada Duplicate'],
    ['ACME', 'not-an-email', 'Bad Email'],
    ['ACME', 'grace@example.com', 'Grace Hopper'],
  ]);

  assert.deepEqual(guests, [
    { name: 'Ada Lovelace', email: 'ada@example.com' },
    { name: 'Grace Hopper', email: 'grace@example.com' },
  ]);
  assert.deepEqual(rejectedRows, [
    { row: 4, reason: 'Duplicate email in Google Sheet' },
    { row: 5, reason: 'Email is invalid' },
  ]);

  assert.throws(() => parseSheetRows([]), /empty/);
  assert.throws(() => parseSheetRows([['Full Name', 'Phone']]), /must include "name" and "email"/);
});

test('getSheetsIntegrationStatus reflects env config without exposing private keys', () => {
  const prevEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const prevKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  const prevJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const prevFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;

  try {
    delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;

    assert.deepEqual(getSheetsIntegrationStatus(), {
      configured: false,
      serviceAccountEmail: null,
      defaultSyncTab: 'ScanNode Check-ins',
      zoho: getSheetsIntegrationStatus().zoho,
    });

    process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = 'sheets@example.iam.gserviceaccount.com';
    process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = 'secret-key-material';
    const configured = getSheetsIntegrationStatus();
    assert.equal(configured.configured, true);
    assert.equal(configured.serviceAccountEmail, 'sheets@example.iam.gserviceaccount.com');
    assert.equal('privateKey' in configured, false);
  } finally {
    if (prevEmail === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
    else process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL = prevEmail;
    if (prevKey === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
    else process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY = prevKey;
    if (prevJson === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
    else process.env.GOOGLE_SERVICE_ACCOUNT_JSON = prevJson;
    if (prevFile === undefined) delete process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE;
    else process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE = prevFile;
  }
});
