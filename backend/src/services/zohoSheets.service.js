const AppError = require('../utils/AppError');

// Read-only Zoho Sheet access (Zoho Sheet Data API v2) using an OAuth refresh token
// generated once from a Zoho "Self Client" with scope ZohoSheet.dataAPI.READ.
//
// Events store a Zoho workbook in the same column as a Google spreadsheet ID, prefixed
// with "zoho:" (e.g. "zoho:abc123..."), so no database migration is needed.

const ZOHO_PREFIX = 'zoho:';
const DATA_CENTERS = new Set(['com', 'in', 'eu', 'com.au', 'jp', 'ca', 'sa', 'com.cn']);
const FETCH_TIMEOUT_MS = 15_000;

let cachedToken = null;

function readZohoConfig() {
  const clientId = process.env.ZOHO_CLIENT_ID?.trim();
  const clientSecret = process.env.ZOHO_CLIENT_SECRET?.trim();
  const refreshToken = process.env.ZOHO_REFRESH_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken) return null;

  const dataCenter = (process.env.ZOHO_DATA_CENTER?.trim().toLowerCase() || 'com').replace(/^\./, '');
  if (!DATA_CENTERS.has(dataCenter)) {
    throw new AppError(500, `ZOHO_DATA_CENTER must be one of: ${[...DATA_CENTERS].join(', ')}`);
  }
  return { clientId, clientSecret, refreshToken, dataCenter };
}

function getZohoIntegrationStatus() {
  let config = null;
  try { config = readZohoConfig(); } catch { config = null; }
  return { configured: Boolean(config), dataCenter: config?.dataCenter || null };
}

function isZohoRef(storedId) {
  return typeof storedId === 'string' && storedId.startsWith(ZOHO_PREFIX);
}

function zohoResourceIdFromRef(storedId) {
  return storedId.slice(ZOHO_PREFIX.length);
}

function toZohoRef(resourceId) {
  return `${ZOHO_PREFIX}${resourceId}`;
}

// Returns the workbook resource ID for a Zoho Sheet link (or a "zoho:<id>" reference), else null.
function extractZohoResourceId(input) {
  const value = String(input || '').trim();
  if (isZohoRef(value)) {
    const id = zohoResourceIdFromRef(value);
    return /^[A-Za-z0-9_-]{10,100}$/.test(id) ? id : null;
  }
  // e.g. https://sheet.zoho.in/sheet/open/<resource_id>?sheetid=0  (also /sheet/ownerview/, /sheet/editor/)
  const match = value.match(/sheet\.zoho\.[a-z.]+\/sheet\/(?:open|ownerview|editor)\/([A-Za-z0-9_-]{10,100})/i);
  return match ? match[1] : null;
}

function zohoSheetUrl(resourceId) {
  let dataCenter = 'com';
  try { dataCenter = readZohoConfig()?.dataCenter || 'com'; } catch { /* fall back to .com */ }
  return `https://sheet.zoho.${dataCenter}/sheet/open/${resourceId}`;
}

async function getZohoAccessToken() {
  const config = readZohoConfig();
  if (!config) {
    throw new AppError(
      503,
      'Zoho Sheet is not configured on the backend. Set ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, ZOHO_REFRESH_TOKEN (and ZOHO_DATA_CENTER) in backend/.env.'
    );
  }

  const now = Date.now();
  if (cachedToken && cachedToken.clientId === config.clientId && cachedToken.expiresAt > now + 60_000) {
    return { token: cachedToken.token, dataCenter: config.dataCenter };
  }

  const body = new URLSearchParams({
    refresh_token: config.refreshToken,
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: 'refresh_token',
  });
  let response;
  try {
    response = await fetch(`https://accounts.zoho.${config.dataCenter}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new AppError(502, 'Could not reach Zoho accounts to authenticate');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    const reason = data?.error === 'invalid_code' || data?.error === 'invalid_client'
      ? 'the Zoho refresh token or client credentials are invalid (check ZOHO_DATA_CENTER too)'
      : data?.error || `HTTP ${response.status}`;
    throw new AppError(502, `Could not authenticate with Zoho Sheet: ${reason}`);
  }

  cachedToken = {
    clientId: config.clientId,
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600) * 1000,
  };
  return { token: cachedToken.token, dataCenter: config.dataCenter };
}

async function zohoRequest(resourceId, method, params = {}) {
  const { token, dataCenter } = await getZohoAccessToken();
  const body = new URLSearchParams({ method, ...params });
  let response;
  try {
    response = await fetch(`https://sheet.zoho.${dataCenter}/api/v2/${encodeURIComponent(resourceId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new AppError(502, `Zoho Sheet ${error.name === 'TimeoutError' ? 'timed out' : 'could not be reached'}`);
  }

  const data = await response.json().catch(() => null);
  // Zoho can report failures with HTTP 200 and status "failure".
  if (!response.ok || !data || data.status === 'failure') {
    const message = data?.error_message || data?.message || `Zoho Sheet API request failed (HTTP ${response.status})`;
    if (response.status === 401) throw new AppError(502, 'Zoho Sheet rejected the access token. Regenerate ZOHO_REFRESH_TOKEN.');
    if (response.status === 403 || /permission|access/i.test(message)) {
      throw new AppError(403, 'Zoho Sheet access denied. Make sure the Zoho account that created the refresh token can open this workbook.');
    }
    if (response.status === 404 || /not found|does not exist|invalid resource/i.test(message)) {
      throw new AppError(404, 'Zoho Sheet workbook or worksheet not found. Check the link and tab name.');
    }
    if (/limit|too many/i.test(message)) throw new AppError(429, `Zoho Sheet rate limit reached: ${message}`);
    throw new AppError(502, message);
  }
  return data;
}

async function listZohoTabs(resourceId) {
  const data = await zohoRequest(resourceId, 'worksheet.list');
  return (data.worksheet_names || []).map((sheet) => sheet.worksheet_name).filter(Boolean);
}

// Reads a worksheet (row 1 = headers) as a values grid: [headers, ...rows], like the Google Sheets API.
async function fetchZohoValues(resourceId, tab) {
  const data = await zohoRequest(resourceId, 'worksheet.records.fetch', { worksheet_name: tab, header_row: '1' });
  const records = (Array.isArray(data.records) ? data.records : [])
    .map(({ row_index: _rowIndex, ...rest }) => rest);
  const headers = Array.isArray(data.column_names) && data.column_names.length
    ? data.column_names.map((name) => String(name ?? ''))
    : [...new Set(records.flatMap((record) => Object.keys(record)))];
  if (!headers.length) return [];
  return [headers, ...records.map((record) => headers.map((header) => record[header] ?? ''))];
}

async function checkZohoAccess(resourceId) {
  const tabs = await listZohoTabs(resourceId);
  return {
    provider: 'zoho',
    spreadsheetId: toZohoRef(resourceId),
    title: 'Zoho Sheet workbook',
    tabs,
    url: zohoSheetUrl(resourceId),
  };
}

module.exports = {
  ZOHO_PREFIX,
  getZohoIntegrationStatus,
  isZohoRef,
  zohoResourceIdFromRef,
  toZohoRef,
  extractZohoResourceId,
  zohoSheetUrl,
  listZohoTabs,
  fetchZohoValues,
  checkZohoAccess,
};
