const test = require('node:test');
const assert = require('node:assert/strict');
const {
  flattenZohoRecord,
  labelFormsRecord,
  parseCreatorReportUrl,
  parseFormsReportUrl,
  resolveFormId,
} = require('../src/services/leadershipAnalytics.service');

const formsUrl = 'https://forms.zohopublic.com/globalclassroomprivatelimited1/report/LeadershipCircle/reportperma/Z6k5gDHB_Guw57JxRRra6z5t9F16b9t-RQFrWF_1hQc';
const creatorUrl = 'https://creatorapp.zohopublic.com/getilearn/event-management/report-perma/Check_In_Form_Report/7S4TayqhYA0D4htWuhStyDRb7SR0EJmXCCtvd0D9tkwyJqbxPqF6yBUPPGHRtpHhvhe6Nyfu9bPzV6tDFB8YXw2Cn6bghNBpGzyH';

test('parses the supplied public report permalink names', () => {
  assert.deepEqual(parseFormsReportUrl(formsUrl), { reportName: 'LeadershipCircle' });
  assert.deepEqual(parseCreatorReportUrl(creatorUrl), {
    owner: 'getilearn',
    app: 'event-management',
    report: 'Check_In_Form_Report',
    key: creatorUrl.split('/').pop(),
  });
});

test('re-keys public Forms records by their report labels and drops system fields', () => {
  const fields = new Map([
    ['Name', { link_name: 'Name', display_name: 'Name', name_seq_no: ['Name_Salutation', 'Name_First', 'Name_Last', 'Name_Middle'] }],
    ['Formula', { link_name: 'Formula', display_name: 'Total Fee' }],
    ['SingleLine1', { link_name: 'SingleLine1', display_name: 'Coupon Code' }],
    ['DecisionBox', { link_name: 'DecisionBox', display_name: 'Need Accomodation (includes all three nights)' }],
  ]);
  const out = labelFormsRecord({
    Name: { Name_First: 'Asha', Name_Last: 'Sharma', Name_Middle: '', Name_Salutation: 'Ms.' },
    Formula: '2800', SingleLine1: 'TRSMA', DecisionBox: 'true',
    RECORD_LINK_ID: '42', RECORD_OWNER: 'owner@example.com', ADDED_USER: -1, PhoneNumber_country_code: '+91',
  }, fields);
  assert.deepEqual(out, {
    Name: 'Ms. Asha Sharma',
    'Total Fee': '2800',
    'Coupon Code': 'TRSMA',
    'Need Accomodation (includes all three nights)': 'true',
    'Need Accommodation': 'true',
    'Entry ID': '42',
  });
});

test('flattens Creator objects, nested address fields, and multi-value fields', () => {
  assert.deepEqual(flattenZohoRecord({
    Name: { first_name: 'Asha', last_name: 'Sharma' },
    Address: { address_line_1: '12 Main Road', city: 'Delhi', state: 'Delhi', country: 'India' },
    Interests: ['Leadership', 'Education'],
  }), {
    Name: 'Asha Sharma',
    Address: '12 Main Road, Delhi, Delhi, India',
    City: 'Delhi',
    State: 'Delhi',
    Country: 'India',
    Interests: 'Leadership, Education',
  });
});

test('resolves a Forms report name to one owned form without exposing credentials', async () => {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url) => {
    requests.push(new URL(url));
    return new Response(JSON.stringify({
      status: 'success',
      data: {
        forms: [{ id: '12345', api_name: 'LeadershipCircleForm', display_name: 'LeadershipCircle' }],
        info: { has_more: false },
      },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    assert.equal(await resolveFormId(formsUrl, 'test-access-token', 'in'), '12345');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].searchParams.get('search'), 'LeadershipCircle');
  } finally {
    global.fetch = originalFetch;
  }
});

test('requires a configured Forms ID when the report name matches multiple forms', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({
    status: 'success',
    data: {
      forms: [
        { id: '12345', api_name: 'LeadershipCircle', display_name: 'Leadership Circle' },
        { id: '67890', api_name: 'LeadershipCircle', display_name: 'Leadership Circle' },
      ],
      info: { has_more: false },
    },
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  try {
    await assert.rejects(resolveFormId(formsUrl, 'test-access-token', 'in'), /Set ZOHO_FORMS_FORM_ID/);
    assert.equal(await resolveFormId(formsUrl, 'unused', 'in', '12345'), '12345');
  } finally {
    global.fetch = originalFetch;
  }
});

test('uploaded files merge into the live data without double counting', () => {
  const { mergeUploaded, isCheckInEntry, timeKey } = require('../src/services/leadershipAnalytics.service');
  assert.equal(timeKey('03-Dec-2026 08:20:29'), '2026-12-03 08:20');
  assert.equal(timeKey('2026-12-03T08:20:29.000Z'), '2026-12-03 08:20');
  assert.equal(timeKey('2026-12-03 08:20:29'), '2026-12-03 08:20');
  const live = [
    { ID: '1', Email: 'a@x.com', Added_Time: '03-Dec-2026 08:20:29', Verified_By: 'N' },
    { ID: '2', Email: 'b@x.com', Added_Time: '04-Dec-2026 09:00:00', Verified_By: 'N' },
  ];
  const uploaded = [
    { Email: 'A@x.com', 'Added Time': '2026-12-03 08:20:29', 'Verified By': 'N' }, // same scan
    { Email: 'a@x.com', 'Added Time': '2026-12-05 10:00:00', 'Verified By': 'N' }, // a later scan: new
    { Email: 'c@x.com', 'Added Time': '2026-12-05 11:00:00', 'Verified By': 'N' }, // only in the file: new
    { Email: 'c@x.com', 'Added Time': '2026-12-05 11:00:00', 'Verified By': 'N' }, // repeated in the file
  ];
  assert.ok(uploaded.every(isCheckInEntry));
  assert.equal(isCheckInEntry({ Email: 'a@x.com', 'Payment Status': 'Completed' }), false);
  const merged = mergeUploaded(live, uploaded);
  assert.equal(merged.records.length, 4);
  assert.equal(merged.added, 2);
  assert.equal(merged.duplicates, 2);
});

test('PIN codes typed into City are repaired only from evidence in the data', () => {
  const { repairCities } = require('../src/services/leadershipAnalytics.service');
  const out = repairCities([
    { City: 'Lucknow', Address: '226010, Lucknow, India' },
    { City: 'Moradabad', Address: '244001, Moradabad, India' },
    { City: '226003', Address: 'Napier Road, Lucknow, 226003, India' }, // city named in own address
    { City: '244001', Address: 'Civil Lines, 244001, India' },          // same PIN as a proper row
    { City: '208017', Address: 'Bithoor Road Kanpur, 208017, India' },  // no evidence: not guessed
  ]);
  assert.deepEqual(out.map((r) => r.City), ['Lucknow', 'Moradabad', 'Lucknow', 'Moradabad', 'PIN 208017']);
  assert.equal(out[4]['PIN Code'], '208017');
  assert.equal(out[0]['PIN Code'], undefined);
});
