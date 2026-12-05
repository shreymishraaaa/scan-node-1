// One-time helper to get ZOHO_REFRESH_TOKEN for a Zoho "Server-based Application"
// (uses ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REDIRECT_URI, ZOHO_DATA_CENTER from backend/.env).
//
//   npm run zoho:auth                 -> prints the Zoho consent URL to open in the browser
//   npm run zoho:auth -- <code|url>   -> exchanges the code and saves ZOHO_REFRESH_TOKEN into .env
const fs = require('fs');
const path = require('path');
require('dotenv').config({ quiet: true });

const ENV_PATH = path.join(__dirname, '..', '..', '.env');
const SCOPE = 'ZohoSheet.dataAPI.READ';

const dataCenter = process.env.ZOHO_DATA_CENTER?.trim() || 'com';
const clientId = process.env.ZOHO_CLIENT_ID?.trim();
const clientSecret = process.env.ZOHO_CLIENT_SECRET?.trim();
const redirectUri = process.env.ZOHO_REDIRECT_URI?.trim();

function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

if (!clientId || !clientSecret) fail('Set ZOHO_CLIENT_ID and ZOHO_CLIENT_SECRET in backend/.env first.');
if (!redirectUri) fail('Set ZOHO_REDIRECT_URI in backend/.env to exactly one of the "Authorized Redirect URIs" of the Zoho app.');

async function exchange(input) {
  // Accept either the bare code or the whole redirected URL (…?code=1000.xxx&location=in&…).
  let code = input.trim();
  try { code = new URL(code).searchParams.get('code') || code; } catch { /* bare code */ }

  const response = await fetch(`https://accounts.zoho.${dataCenter}/oauth/v2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!data.refresh_token) {
    const hint = data.error === 'invalid_code'
      ? 'The code expired (valid ~2 minutes) or was already used. Run `npm run zoho:auth` again for a fresh one.'
      : data.error === 'invalid_client'
        ? 'Client ID/Secret do not match this Zoho app, or ZOHO_DATA_CENTER is wrong.'
        : `Zoho response: ${data.error || `HTTP ${response.status}`}. If no refresh_token was returned, open the URL again (it forces prompt=consent).`;
    fail(hint);
  }

  let env = fs.readFileSync(ENV_PATH, 'utf8');
  const line = `ZOHO_REFRESH_TOKEN=${data.refresh_token}`;
  env = /^ZOHO_REFRESH_TOKEN=.*$/m.test(env)
    ? env.replace(/^ZOHO_REFRESH_TOKEN=.*$/m, line)
    : `${env.replace(/\s*$/, '')}\n${line}\n`;
  fs.writeFileSync(ENV_PATH, env);
  console.log('✔ Refresh token saved to backend/.env as ZOHO_REFRESH_TOKEN. Now run: npm run check:zoho');
}

const arg = process.argv[2];
if (arg) {
  exchange(arg).catch((error) => fail(error.message));
} else {
  const url = new URL(`https://accounts.zoho.${dataCenter}/oauth/v2/auth`);
  url.search = new URLSearchParams({
    scope: SCOPE,
    client_id: clientId,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    redirect_uri: redirectUri,
  }).toString();
  console.log('1. Open this URL in your browser and click Accept:\n');
  console.log(`   ${url}\n`);
  console.log('2. Zoho redirects to your redirect URI (the page may fail to load — that is fine).');
  console.log('   Copy the FULL address from the browser bar and, within 2 minutes, run:\n');
  console.log('   npm run zoho:auth -- "<paste the full redirected URL here>"');
}
