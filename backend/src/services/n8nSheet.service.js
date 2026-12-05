const AppError = require('../utils/AppError');
const {
  getGoogleAccessToken,
  sheetsRequest,
  extractSpreadsheetId,
  formatSheetRange,
} = require('./googleSheets.service');
const { extractZohoResourceId, listZohoTabs, fetchZohoValues } = require('./zohoSheets.service');

// Live sheet feed for the Super Admin dashboard. Three sources:
//  - "zoho":   read a Zoho Sheet workbook via the Zoho Sheet API (ZOHO_LIVE_SHEET_URL).
//  - "google": read the sheet directly with the service account (GOOGLE_LIVE_SHEET_ID). Fast (~0.3-0.5s).
//  - "n8n":    call the n8n webhook (N8N_SHEET_DATA_URL). Slower (~1.7s per read).
// Priority when several are set: ZOHO_LIVE_SHEET_URL, then GOOGLE_LIVE_SHEET_ID, then n8n.

const FETCH_TIMEOUT_MS = 10_000;
const MAX_ROWS = 2000;
// Sheets API allows ~60 reads/min per service account; stay just under it.
const GOOGLE_MIN_INTERVAL_MS = 1100;
const N8N_MIN_INTERVAL_MS = 1500;
// Zoho locks a document's API for 5 minutes when its per-minute limit is exceeded, so poll it gently.
const ZOHO_MIN_INTERVAL_MS = Math.max(2000, Number(process.env.ZOHO_LIVE_MIN_INTERVAL_MS) || 5000);
const MIN_INTERVAL_MS = { google: GOOGLE_MIN_INTERVAL_MS, n8n: N8N_MIN_INTERVAL_MS, zoho: ZOHO_MIN_INTERVAL_MS };

let zohoTabCache = null;

function getLiveSheetConfig() {
  const zohoInput = process.env.ZOHO_LIVE_SHEET_URL?.trim();
  if (zohoInput) {
    const resourceId = extractZohoResourceId(zohoInput)
      || (/^[A-Za-z0-9_-]{10,100}$/.test(zohoInput) ? zohoInput : null);
    if (!resourceId) throw new AppError(500, 'ZOHO_LIVE_SHEET_URL is not a valid Zoho Sheet link');
    return {
      configured: true,
      source: 'zoho',
      resourceId,
      tab: process.env.ZOHO_LIVE_SHEET_TAB?.trim() || '',
    };
  }
  const sheetInput = process.env.GOOGLE_LIVE_SHEET_ID?.trim();
  if (sheetInput) {
    return {
      configured: true,
      source: 'google',
      spreadsheetId: extractSpreadsheetId(sheetInput),
      tab: process.env.GOOGLE_LIVE_SHEET_TAB?.trim() || '',
    };
  }
  const url = process.env.N8N_SHEET_DATA_URL?.trim();
  if (url) return { configured: true, source: 'n8n', url };
  return { configured: false };
}

function isBlankRow(row) {
  return !Object.values(row).some((value) => value !== null && value !== undefined && String(value).trim() !== '');
}

function finalize(rows, source) {
  const cleaned = rows.filter((row) => !isBlankRow(row)).slice(0, MAX_ROWS);
  const columns = [...new Set(cleaned.flatMap((row) => Object.keys(row)))];
  return { configured: true, source, rows: cleaned, columns, fetchedAt: new Date().toISOString() };
}

async function fetchFromGoogle({ spreadsheetId, tab }) {
  const auth = await getGoogleAccessToken();
  // No tab name -> a bare column range reads the first tab.
  const range = encodeURIComponent(tab ? formatSheetRange(tab) : 'A:ZZ');
  const data = await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}/values/${range}`, auth);
  const [header = [], ...body] = data.values || [];
  const keys = header.map((name, index) => String(name ?? '').trim() || `column_${index + 1}`);
  const rows = body.map((cells) => Object.fromEntries(keys.map((key, index) => [key, cells[index] ?? ''])));
  return finalize(rows, 'google');
}

async function fetchFromZoho({ resourceId, tab }) {
  let worksheet = tab;
  if (!worksheet) {
    // No tab configured -> first worksheet (looked up once, not on every poll).
    if (zohoTabCache?.resourceId !== resourceId) {
      const tabs = await listZohoTabs(resourceId);
      if (!tabs[0]) throw new AppError(400, 'Zoho Sheet has no worksheets');
      zohoTabCache = { resourceId, tab: tabs[0] };
    }
    worksheet = zohoTabCache.tab;
  }
  const [header = [], ...body] = await fetchZohoValues(resourceId, worksheet);
  const keys = header.map((name, index) => String(name ?? '').trim() || `column_${index + 1}`);
  const rows = body.map((cells) => Object.fromEntries(keys.map((key, index) => [key, cells[index] ?? ''])));
  return finalize(rows, 'zoho');
}

async function fetchFromN8n({ url }) {
  const headers = { Accept: 'application/json' };
  const secret = process.env.N8N_WEBHOOK_SECRET?.trim();
  if (secret) headers['X-ScanNode-Secret'] = secret;

  let response;
  try {
    response = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    throw new AppError(502, `n8n sheet webhook ${reason}`);
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const hint = response.status === 404
      ? 'n8n webhook is not registered. Publish (activate) the workflow in n8n.'
      : payload?.message || `n8n webhook responded with ${response.status}`;
    throw new AppError(502, hint);
  }

  const rows = Array.isArray(payload) ? payload : payload?.rows || payload?.data;
  if (!Array.isArray(rows)) {
    throw new AppError(502, 'n8n returned data in an unexpected format (expected a JSON array of rows)');
  }
  return finalize(
    rows
      .filter((row) => row && typeof row === 'object' && !Array.isArray(row))
      .map(({ row_number: _rowNumber, ...rest }) => rest),
    'n8n'
  );
}

// One upstream read shared by every dashboard viewer: concurrent requests join the
// in-flight read, and a result is reused until the source's minimum interval passes.
let inFlight = null;
let cached = null;

async function fetchLiveSheetRows() {
  const config = getLiveSheetConfig();
  if (!config.configured) return { configured: false, rows: [], columns: [] };

  const minInterval = MIN_INTERVAL_MS[config.source];
  if (cached && cached.source === config.source && Date.now() - cached.at < minInterval) return cached.result;

  if (!inFlight) {
    const readers = { google: fetchFromGoogle, zoho: fetchFromZoho, n8n: fetchFromN8n };
    const read = readers[config.source](config);
    inFlight = read
      .then((result) => {
        cached = { at: Date.now(), source: config.source, result };
        return result;
      })
      .catch((error) => {
        // Rate-limited: keep serving the last good data instead of flashing an error.
        if (cached && cached.source === config.source && /quota|rate|limit/i.test(error.message)) return cached.result;
        throw error;
      })
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

module.exports = { fetchLiveSheetRows, getLiveSheetConfig };
