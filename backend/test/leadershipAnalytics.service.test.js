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
