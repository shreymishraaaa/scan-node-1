const crypto = require('crypto');
const fs = require('fs');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const { getManagedEvent, publicEvent } = require('./event.service');
const { importGuestRows, guestSchema, MAX_GUEST_ROWS } = require('./guestImport.service');
const zoho = require('./zohoSheets.service');

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const DEFAULT_SYNC_TAB = 'ScanNode Check-ins';
const DEFAULT_SCAN_LOG_TAB = 'ScanNode Scan Log';
const SCAN_LOG_HEADERS = ['Event', 'Scanned At', 'Volunteer', 'Attendee', 'Email', 'Virtual ID', 'Result'];

let cachedToken = null;
const spreadsheetQueues = new Map();

function readServiceAccountFromEnv() {
  const envEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim();
  const envKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  if (envEmail && envKey) {
    return { clientEmail: envEmail, privateKey: envKey };
  }

  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    let parsed;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      throw new AppError(500, 'GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON');
    }
    if (parsed.client_email && parsed.private_key) {
      return {
        clientEmail: String(parsed.client_email).trim(),
        privateKey: String(parsed.private_key).replace(/\\n/g, '\n').trim(),
      };
    }
  }

  const keyFile = process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE?.trim();
  if (keyFile) {
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    } catch {
      throw new AppError(500, 'Could not read GOOGLE_SERVICE_ACCOUNT_KEY_FILE');
    }
    if (parsed.client_email && parsed.private_key) {
      return {
        clientEmail: String(parsed.client_email).trim(),
        privateKey: String(parsed.private_key).replace(/\\n/g, '\n').trim(),
      };
    }
  }

  return null;
}

function getSheetsIntegrationStatus() {
  const creds = readServiceAccountFromEnv();
  return {
    configured: Boolean(creds),
    serviceAccountEmail: creds ? creds.clientEmail : null,
    defaultSyncTab: DEFAULT_SYNC_TAB,
    zoho: zoho.getZohoIntegrationStatus(),
  };
}

// Normalises a pasted Google or Zoho Sheet link into the value stored on the event:
// a Google spreadsheet ID, or "zoho:<resource_id>" for a Zoho Sheet workbook.
function resolveSheetRef(input) {
  const zohoId = zoho.extractZohoResourceId(input);
  if (zohoId) return zoho.toZohoRef(zohoId);
  return extractSpreadsheetId(input);
}

function sheetUrlForRef(ref) {
  return zoho.isZohoRef(ref)
    ? zoho.zohoSheetUrl(zoho.zohoResourceIdFromRef(ref))
    : `https://docs.google.com/spreadsheets/d/${ref}/edit`;
}

function rejectZohoWrite(ref) {
  if (zoho.isZohoRef(ref)) {
    throw new AppError(400, 'Writing check-ins back is only supported for Google Sheets. Zoho Sheet links are read-only (import + analytics).');
  }
}

function extractSpreadsheetId(input) {
  const value = String(input || '').trim();
  if (!value) throw new AppError(400, 'Provide a Google Sheet URL or spreadsheet ID');

  const urlMatch = value.match(/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9-_]{10,128})/i);
  if (urlMatch) return urlMatch[1];

  if (/^[A-Za-z0-9-_]{10,128}$/.test(value)) return value;
  throw new AppError(400, 'Invalid Google Sheet URL or spreadsheet ID');
}

function formatSheetRange(tabName, cellRange = '') {
  const escaped = String(tabName).replace(/'/g, "''");
  return cellRange ? `'${escaped}'!${cellRange}` : `'${escaped}'`;
}

function createSignedJwtAssertion({ clientEmail, privateKey }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    iss: clientEmail,
    scope: SHEETS_SCOPE,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600,
  })).toString('base64url');

  const unsigned = `${header}.${payload}`;
  let signature;
  try {
    signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(privateKey, 'base64url');
  } catch {
    throw new AppError(500, 'Google Service Account private key is invalid');
  }
  return `${unsigned}.${signature}`;
}

async function getGoogleAccessToken() {
  const creds = readServiceAccountFromEnv();
  if (!creds) {
    throw new AppError(
      503,
      'Google Service Account is not configured on the backend. Set GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY (or GOOGLE_SERVICE_ACCOUNT_KEY_FILE) in backend/.env.'
    );
  }

  const now = Date.now();
  if (cachedToken && cachedToken.email === creds.clientEmail && cachedToken.expiresAt > now + 60_000) {
    return { token: cachedToken.token, clientEmail: creds.clientEmail };
  }

  const assertion = createSignedJwtAssertion(creds);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    throw new AppError(502, data?.error_description || 'Could not authenticate with Google Sheets API');
  }

  cachedToken = {
    email: creds.clientEmail,
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600) * 1000,
  };
  return { token: cachedToken.token, clientEmail: creds.clientEmail };
}

async function sheetsRequest(path, { method = 'GET', body, token, clientEmail } = {}) {
  const response = await fetch(`${SHEETS_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const googleMessage = data?.error?.message || 'Google Sheets API request failed';
    if (response.status === 403) {
      throw new AppError(
        403,
        `Google Sheets access denied. Share the spreadsheet with ${clientEmail} as Editor.`
      );
    }
    if (response.status === 404) {
      throw new AppError(404, 'Google Sheet or tab not found. Check the URL/ID and tab name.');
    }
    if (response.status === 400) {
      throw new AppError(400, googleMessage);
    }
    throw new AppError(502, googleMessage);
  }
  return data;
}

async function getSpreadsheetTabs(spreadsheetId, auth) {
  const meta = await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}?fields=sheets.properties.title`, auth);
  return (meta.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);
}

function withSpreadsheetQueue(spreadsheetId, operation) {
  const previous = spreadsheetQueues.get(spreadsheetId) || Promise.resolve();
  const current = previous.catch(() => undefined).then(operation);
  const queued = current.finally(() => {
    if (spreadsheetQueues.get(spreadsheetId) === queued) spreadsheetQueues.delete(spreadsheetId);
  });
  spreadsheetQueues.set(spreadsheetId, queued);
  return queued;
}

async function ensureScanLogTab(spreadsheetId, auth) {
  let tabs = await getSpreadsheetTabs(spreadsheetId, auth);
  if (!tabs.includes(DEFAULT_SCAN_LOG_TAB)) {
    try {
      await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
        ...auth,
        method: 'POST',
        body: { requests: [{ addSheet: { properties: { title: DEFAULT_SCAN_LOG_TAB } } }] },
      });
    } catch (error) {
      tabs = await getSpreadsheetTabs(spreadsheetId, auth);
      if (!tabs.includes(DEFAULT_SCAN_LOG_TAB)) throw error;
    }
  }

  const headerRange = encodeURIComponent(formatSheetRange(DEFAULT_SCAN_LOG_TAB, 'A1:G1'));
  const headerData = await sheetsRequest(
    `/${encodeURIComponent(spreadsheetId)}/values/${headerRange}`,
    auth
  );
  const existingHeaders = headerData.values?.[0] || [];
  if (existingHeaders.every((cell) => !String(cell ?? '').trim())) {
    await sheetsRequest(
      `/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(formatSheetRange(DEFAULT_SCAN_LOG_TAB, 'A1'))}?valueInputOption=RAW`,
      {
        ...auth,
        method: 'PUT',
        body: { majorDimension: 'ROWS', values: [SCAN_LOG_HEADERS] },
      }
    );
    return;
  }
  if (!SCAN_LOG_HEADERS.every((header, index) => existingHeaders[index] === header)) {
    throw new AppError(409, `The "${DEFAULT_SCAN_LOG_TAB}" tab has unexpected headers`);
  }
}

async function appendScanToGoogleSheet(scanLogId) {
  const { rows } = await db.query(
    `SELECT e.id AS event_id, e.name AS event_name, e.google_sheet_id,
            sl.result, sl.scanned_at, u.name AS volunteer_name,
            a.name AS attendee_name, a.email::text AS attendee_email, a.virtual_id
     FROM scan_logs sl
     JOIN events e ON e.id = sl.event_id
     JOIN users u ON u.id = sl.volunteer_id
     LEFT JOIN attendees a ON a.id = sl.attendee_id AND a.event_id = sl.event_id
     WHERE sl.id = $1`,
    [scanLogId]
  );
  const scan = rows[0];
  if (!scan) throw new AppError(404, 'Scan record not found');
  if (!scan.google_sheet_id) return { status: 'not_linked' };
  if (zoho.isZohoRef(scan.google_sheet_id)) return { status: 'not_supported' };

  const auth = await getGoogleAccessToken();
  await withSpreadsheetQueue(scan.google_sheet_id, async () => {
    await ensureScanLogTab(scan.google_sheet_id, auth);
    const range = encodeURIComponent(formatSheetRange(DEFAULT_SCAN_LOG_TAB, 'A:G'));
    const query = new URLSearchParams({
      valueInputOption: 'RAW',
      insertDataOption: 'INSERT_ROWS',
    });
    await sheetsRequest(
      `/${encodeURIComponent(scan.google_sheet_id)}/values/${range}:append?${query}`,
      {
        ...auth,
        method: 'POST',
        body: {
          majorDimension: 'ROWS',
          values: [[
            scan.event_name,
            new Date(scan.scanned_at).toISOString(),
            scan.volunteer_name,
            scan.attendee_name || '',
            scan.attendee_email || '',
            scan.virtual_id || '',
            scan.result,
          ]],
        },
      }
    );
  });
  return { status: 'synced' };
}

function parseSheetRows(values) {
  if (!Array.isArray(values) || !values.length) {
    throw new AppError(400, 'The selected Google Sheet tab is empty');
  }

  const rawHeaders = values[0].map((cell) => String(cell ?? '').replace(/^\uFEFF/, '').trim().toLowerCase());
  const nameIndex = rawHeaders.indexOf('name');
  const emailIndex = rawHeaders.indexOf('email');
  if (nameIndex === -1 || emailIndex === -1) {
    throw new AppError(400, 'Google Sheet header row must include "name" and "email" columns');
  }

  const guests = [];
  const rejectedRows = [];
  const seenEmails = new Set();
  const dataRows = values.slice(1);

  if (dataRows.length > MAX_GUEST_ROWS) {
    throw new AppError(400, `Google Sheet may contain at most ${MAX_GUEST_ROWS} guest rows`);
  }

  dataRows.forEach((cells, index) => {
    const rowNumber = index + 2;
    const rawName = cells?.[nameIndex];
    const rawEmail = cells?.[emailIndex];

    const isBlankRow = (!rawName || !String(rawName).trim()) && (!rawEmail || !String(rawEmail).trim());
    if (isBlankRow) return;

    const parsed = guestSchema.safeParse({
      name: String(rawName ?? ''),
      email: String(rawEmail ?? ''),
    });
    if (!parsed.success) {
      rejectedRows.push({
        row: rowNumber,
        reason: parsed.error.issues.map((issue) => issue.message).join('; '),
      });
      return;
    }
    if (seenEmails.has(parsed.data.email)) {
      rejectedRows.push({ row: rowNumber, reason: 'Duplicate email in Google Sheet' });
      return;
    }
    seenEmails.add(parsed.data.email);
    guests.push(parsed.data);
  });

  return { guests, rejectedRows };
}

// Confirms the service account can open a sheet before it is linked to an event.
async function checkSheetAccess(sheetUrlOrId) {
  const zohoId = zoho.extractZohoResourceId(sheetUrlOrId);
  if (zohoId) return zoho.checkZohoAccess(zohoId);
  const spreadsheetId = extractSpreadsheetId(sheetUrlOrId);
  const auth = await getGoogleAccessToken();
  const meta = await sheetsRequest(
    `/${encodeURIComponent(spreadsheetId)}?fields=properties.title,sheets.properties.title`,
    auth
  );
  return {
    provider: 'google',
    spreadsheetId,
    title: meta.properties?.title || 'Untitled spreadsheet',
    tabs: (meta.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean),
    url: `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    serviceAccountEmail: auth.clientEmail,
  };
}

// Raw rows of an event's linked guest tab, for the event analytics dashboard.
async function getEventSheetData({ eventId, requester, tab: requestedTab }) {
  const event = await getManagedEvent(eventId, requester);
  if (!event.google_sheet_id) throw new AppError(400, 'No Google Sheet is linked to this event');
  if (zoho.isZohoRef(event.google_sheet_id)) return getZohoEventSheetData(event, requestedTab);

  const auth = await getGoogleAccessToken();
  const meta = await sheetsRequest(
    `/${encodeURIComponent(event.google_sheet_id)}?fields=properties.title,sheets.properties.title`,
    auth
  );
  const tabs = (meta.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);
  if (requestedTab && !tabs.includes(requestedTab)) throw new AppError(404, `Tab "${requestedTab}" not found in the sheet`);
  const tab = requestedTab
    || (event.google_sheet_import_tab && tabs.includes(event.google_sheet_import_tab) ? event.google_sheet_import_tab : tabs[0]);
  if (!tab) throw new AppError(400, 'Google Sheet has no tabs');

  // UNFORMATTED_VALUE keeps numbers numeric (e.g. 2500, not "₹2,500") and checkboxes boolean.
  const range = encodeURIComponent(formatSheetRange(tab));
  const data = await sheetsRequest(
    // Dates stay readable strings (FORMATTED_STRING) so they can be detected and charted over time.
    `/${encodeURIComponent(event.google_sheet_id)}/values/${range}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`,
    auth
  );
  const [headers = [], ...rows] = data.values || [];
  return {
    sheet: {
      spreadsheetId: event.google_sheet_id,
      title: meta.properties?.title || 'Untitled spreadsheet',
      tab,
      tabs,
      url: `https://docs.google.com/spreadsheets/d/${event.google_sheet_id}/edit`,
    },
    headers: headers.map((header) => String(header ?? '').trim()),
    rows,
    fetchedAt: new Date().toISOString(),
  };
}

async function getZohoEventSheetData(event, requestedTab) {
  const resourceId = zoho.zohoResourceIdFromRef(event.google_sheet_id);
  const tabs = await zoho.listZohoTabs(resourceId);
  if (requestedTab && !tabs.includes(requestedTab)) throw new AppError(404, `Tab "${requestedTab}" not found in the sheet`);
  const tab = requestedTab
    || (event.google_sheet_import_tab && tabs.includes(event.google_sheet_import_tab) ? event.google_sheet_import_tab : tabs[0]);
  if (!tab) throw new AppError(400, 'Zoho Sheet has no worksheets');

  const [headers = [], ...rows] = await zoho.fetchZohoValues(resourceId, tab);
  return {
    sheet: {
      provider: 'zoho',
      spreadsheetId: event.google_sheet_id,
      title: 'Zoho Sheet workbook',
      tab,
      tabs,
      url: zoho.zohoSheetUrl(resourceId),
    },
    headers: headers.map((header) => String(header ?? '').trim()),
    rows,
    fetchedAt: new Date().toISOString(),
  };
}

async function linkGoogleSheet({ eventId, requester, sheetUrlOrId, importTab, syncTab }) {
  await getManagedEvent(eventId, requester);
  const spreadsheetId = resolveSheetRef(sheetUrlOrId);
  const { rows } = await db.query(
    `UPDATE events
     SET google_sheet_id = $2,
         google_sheet_import_tab = $3,
         google_sheet_sync_tab = $4
     WHERE id = $1
     RETURNING id, name, venue, starts_at, ends_at,
       google_sheet_id, google_sheet_import_tab, google_sheet_sync_tab, google_sheet_last_synced_at,
       created_by, created_at`,
    [
      eventId,
      spreadsheetId,
      importTab?.trim() || null,
      syncTab?.trim() || null,
    ]
  );
  return publicEvent(rows[0]);
}

async function unlinkGoogleSheet({ eventId, requester }) {
  await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `UPDATE events
     SET google_sheet_id = NULL,
         google_sheet_import_tab = NULL,
         google_sheet_sync_tab = NULL,
         google_sheet_last_synced_at = NULL
     WHERE id = $1
     RETURNING id, name, venue, starts_at, ends_at,
       google_sheet_id, google_sheet_import_tab, google_sheet_sync_tab, google_sheet_last_synced_at,
       created_by, created_at`,
    [eventId]
  );
  return publicEvent(rows[0]);
}

async function importFromGoogleSheet({ eventId, requester, sheetUrlOrId, tabName }) {
  const event = await getManagedEvent(eventId, requester);
  const spreadsheetId = sheetUrlOrId
    ? resolveSheetRef(sheetUrlOrId)
    : event.google_sheet_id;
  if (!spreadsheetId) {
    throw new AppError(400, 'Link a Google Sheet or provide its URL/ID first');
  }

  let resolvedTab;
  let values;
  if (zoho.isZohoRef(spreadsheetId)) {
    const resourceId = zoho.zohoResourceIdFromRef(spreadsheetId);
    const tabs = await zoho.listZohoTabs(resourceId);
    resolvedTab = tabName?.trim() || event.google_sheet_import_tab || tabs[0];
    if (!resolvedTab) throw new AppError(400, 'Zoho Sheet has no worksheets');
    values = await zoho.fetchZohoValues(resourceId, resolvedTab);
  } else {
    const auth = await getGoogleAccessToken();
    const tabs = await getSpreadsheetTabs(spreadsheetId, auth);
    resolvedTab = tabName?.trim() || event.google_sheet_import_tab || tabs[0];
    if (!resolvedTab) throw new AppError(400, 'Google Sheet has no tabs');

    const range = encodeURIComponent(formatSheetRange(resolvedTab, 'A:Z'));
    const sheetData = await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}/values/${range}`, auth);
    values = sheetData.values || [];
  }
  const { guests, rejectedRows } = parseSheetRows(values);

  const result = await importGuestRows({ eventId, requester, guests, rejectedRows });

  const { rows } = await db.query(
    `UPDATE events
     SET google_sheet_id = $2,
         google_sheet_import_tab = $3
     WHERE id = $1
     RETURNING id, name, venue, starts_at, ends_at,
       google_sheet_id, google_sheet_import_tab, google_sheet_sync_tab, google_sheet_last_synced_at,
       created_by, created_at`,
    [eventId, spreadsheetId, resolvedTab]
  );

  return {
    ...result,
    event: publicEvent(rows[0]),
    spreadsheetId,
    tabName: resolvedTab,
  };
}

async function syncToGoogleSheet({ eventId, requester, sheetUrlOrId, tabName }) {
  const event = await getManagedEvent(eventId, requester);
  const spreadsheetId = sheetUrlOrId
    ? resolveSheetRef(sheetUrlOrId)
    : event.google_sheet_id;
  if (!spreadsheetId) {
    throw new AppError(400, 'Link a Google Sheet or provide its URL/ID first');
  }
  rejectZohoWrite(spreadsheetId);

  const targetTab = tabName?.trim() || event.google_sheet_sync_tab || DEFAULT_SYNC_TAB;
  const auth = await getGoogleAccessToken();
  const tabs = await getSpreadsheetTabs(spreadsheetId, auth);
  if (!tabs.includes(targetTab)) {
    await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      ...auth,
      method: 'POST',
      body: { requests: [{ addSheet: { properties: { title: targetTab } } }] },
    });
  }

  const { rows: attendees } = await db.query(
    `SELECT a.name, a.email, a.virtual_id, a.checked_in, a.checked_in_at,
            latest_checkin.volunteer_name, latest_checkin.scanned_at
     FROM attendees a
     LEFT JOIN LATERAL (
       SELECT u.name AS volunteer_name, sl.scanned_at
       FROM scan_logs sl
       JOIN users u ON u.id = sl.volunteer_id
       WHERE sl.attendee_id = a.id AND sl.event_id = a.event_id AND sl.result = 'valid'
       ORDER BY sl.scanned_at DESC, sl.id DESC
       LIMIT 1
     ) latest_checkin ON TRUE
     WHERE a.event_id = $1
     ORDER BY a.name ASC, a.id ASC`,
    [eventId]
  );

  const syncedAt = new Date().toISOString();
  const checkedInCount = attendees.filter((row) => row.checked_in).length;
  const values = [
    ['Event', event.name, 'Venue', event.venue, 'Checked In', `${checkedInCount} / ${attendees.length}`, 'Synced At', syncedAt],
    [],
    ['Name', 'Email', 'Virtual ID', 'Checked In', 'Checked In At', 'Checked In By', 'Scan Time'],
    ...attendees.map((guest) => [
      guest.name,
      guest.email,
      guest.virtual_id,
      guest.checked_in ? 'Yes' : 'No',
      guest.checked_in_at ? new Date(guest.checked_in_at).toISOString() : '',
      guest.volunteer_name || '',
      guest.scanned_at ? new Date(guest.scanned_at).toISOString() : '',
    ]),
  ];

  const clearRange = encodeURIComponent(formatSheetRange(targetTab, 'A:Z'));
  await sheetsRequest(`/${encodeURIComponent(spreadsheetId)}/values/${clearRange}:clear`, {
    ...auth,
    method: 'POST',
    body: {},
  });

  const writeRange = encodeURIComponent(formatSheetRange(targetTab, 'A1'));
  await sheetsRequest(
    `/${encodeURIComponent(spreadsheetId)}/values/${writeRange}?valueInputOption=RAW`,
    {
      ...auth,
      method: 'PUT',
      body: { majorDimension: 'ROWS', values },
    }
  );

  const { rows: updatedEventRows } = await db.query(
    `UPDATE events
     SET google_sheet_id = $2,
         google_sheet_sync_tab = $3,
         google_sheet_last_synced_at = now()
     WHERE id = $1
     RETURNING id, name, venue, starts_at, ends_at,
       google_sheet_id, google_sheet_import_tab, google_sheet_sync_tab, google_sheet_last_synced_at,
       created_by, created_at`,
    [eventId, spreadsheetId, targetTab]
  );

  return {
    event: publicEvent(updatedEventRows[0]),
    spreadsheetId,
    tabName: targetTab,
    syncedGuests: attendees.length,
    checkedInCount,
    syncedAt: updatedEventRows[0].google_sheet_last_synced_at,
  };
}

module.exports = {
  DEFAULT_SYNC_TAB,
  DEFAULT_SCAN_LOG_TAB,
  getSheetsIntegrationStatus,
  checkSheetAccess,
  getEventSheetData,
  getGoogleAccessToken,
  sheetsRequest,
  extractSpreadsheetId,
  resolveSheetRef,
  sheetUrlForRef,
  formatSheetRange,
  parseSheetRows,
  linkGoogleSheet,
  unlinkGoogleSheet,
  importFromGoogleSheet,
  syncToGoogleSheet,
  appendScanToGoogleSheet,
};
