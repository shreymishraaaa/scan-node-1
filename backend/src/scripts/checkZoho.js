// Checks the Zoho Sheet setup in backend/.env without printing secrets.
// Usage: npm run check:zoho                      -> config + authentication
//        npm run check:zoho -- <zoho sheet link> -> also lists worksheets and the first rows
require('dotenv').config({ quiet: true });
const zoho = require('../services/zohoSheets.service');

const mask = (value) => (value ? `set (starts ${value.trim().slice(0, 6)}…, ${value.trim().length} chars)` : 'MISSING');

async function main() {
  for (const key of ['ZOHO_DATA_CENTER', 'ZOHO_CLIENT_ID', 'ZOHO_CLIENT_SECRET', 'ZOHO_REFRESH_TOKEN', 'ZOHO_LIVE_SHEET_URL']) {
    console.log(`${key.padEnd(20)} ${key === 'ZOHO_DATA_CENTER' ? process.env[key] || 'MISSING (defaults to com)' : mask(process.env[key])}`);
  }
  const status = zoho.getZohoIntegrationStatus();
  if (!status.configured) {
    console.log('\n✖ Not configured: ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET and ZOHO_REFRESH_TOKEN are all required.');
    process.exitCode = 1;
    return;
  }

  const link = process.argv[2] || process.env.ZOHO_LIVE_SHEET_URL;
  if (!link) {
    // worksheet.list on a dummy ID still proves authentication works (it fails later with "not found").
    try {
      await zoho.listZohoTabs('scannodeauthcheck0000');
    } catch (error) {
      if (/authenticate|access token|refresh/i.test(error.message)) throw error;
    }
    console.log('\n✔ Authenticated with Zoho. Pass a Zoho Sheet link to test reading it.');
    return;
  }

  const resourceId = zoho.extractZohoResourceId(link);
  if (!resourceId) {
    throw new Error('That is not a Zoho Sheet link (expected https://sheet.zoho.<dc>/sheet/open/<id>). Zoho Forms / Creator report links are not supported.');
  }
  const tabs = await zoho.listZohoTabs(resourceId);
  console.log(`\n✔ Authenticated. Worksheets: ${tabs.join(', ') || '(none)'}`);
  if (tabs[0]) {
    const [headers = [], ...rows] = await zoho.fetchZohoValues(resourceId, tabs[0]);
    console.log(`✔ "${tabs[0]}": ${rows.length} rows, columns: ${headers.join(', ')}`);
  }
}

main().catch((error) => {
  console.error(`\n✖ ${error.message}`);
  process.exitCode = 1;
});
