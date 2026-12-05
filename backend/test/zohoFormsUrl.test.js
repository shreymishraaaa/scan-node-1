const test = require('node:test');
const assert = require('node:assert/strict');
const { isZohoCreatorReportUrl, isZohoFormsUrl } = require('../src/utils/zohoFormsUrl');

test('accepts a public Zoho Forms report permalink', () => {
  assert.equal(isZohoFormsUrl(
    'https://forms.zohopublic.com/globalclassroomprivatelimited1/report/LeadershipCircle/reportperma/Z6k5gDHB_Guw57JxRRra6z5t9F16b9t-RQFrWF_1hQc'
  ), true);
});

test('accepts a public Zoho Creator report permalink', () => {
  assert.equal(isZohoCreatorReportUrl(
    'https://creatorapp.zohopublic.com/getilearn/event-management/report-perma/Check_In_Form_Report/7S4TayqhYA0D4htWuhStyDRb7SR0EJmXCCtvd0D9tkwyJqbxPqF6yBUPPGHRtpHhvhe6Nyfu9bPzV6tDFB8YXw2Cn6bghNBpGzyH'
  ), true);
});

test('rejects non-Zoho URLs, non-HTTPS links, and cross-provider URLs', () => {
  assert.equal(isZohoFormsUrl('https://example.com/report'), false);
  assert.equal(isZohoFormsUrl('http://forms.zohopublic.com/public/report'), false);
  assert.equal(isZohoCreatorReportUrl('https://creatorapp.zohopublic.com.evil.example/report'), false);
  assert.equal(isZohoCreatorReportUrl('https://forms.zohopublic.com/public/report'), false);
});
