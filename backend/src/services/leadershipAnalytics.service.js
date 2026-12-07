const db = require('../config/db');
const AppError = require('../utils/AppError');
const { isZohoCreatorReportUrl, isZohoFormsUrl } = require('../utils/zohoFormsUrl');
const { getManagedEvent } = require('./event.service');

const DATA_CENTERS = new Set(['com', 'in', 'eu', 'com.au', 'jp', 'ca', 'sa', 'com.cn']);
const FETCH_TIMEOUT_MS = 30_000;
const MAX_FORMS_RECORDS = 100_000;
const MAX_CREATOR_PAGES = 1000;

let cachedToken = null;

function readConfig() {
  const clientId = process.env.ZOHO_CLIENT_ID?.trim();
  const clientSecret = process.env.ZOHO_CLIENT_SECRET?.trim();
  const refreshToken = process.env.ZOHO_ANALYTICS_REFRESH_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken) {
    throw new AppError(
      503,
      'Configure ZOHO_CLIENT_ID, ZOHO_CLIENT_SECRET, and ZOHO_ANALYTICS_REFRESH_TOKEN in backend/.env with Forms and Creator read scopes.'
    );
  }

  const dataCenter = (process.env.ZOHO_DATA_CENTER?.trim().toLowerCase() || 'com').replace(/^\./, '');
  if (!DATA_CENTERS.has(dataCenter)) {
    throw new AppError(500, `ZOHO_DATA_CENTER must be one of: ${[...DATA_CENTERS].join(', ')}`);
  }
  return {
    clientId,
    clientSecret,
    refreshToken,
    dataCenter,
    formsId: process.env.ZOHO_FORMS_FORM_ID?.trim() || '',
  };
}

async function getZohoAccess() {
  const config = readConfig();
  const now = Date.now();
  if (cachedToken
    && cachedToken.clientId === config.clientId
    && cachedToken.refreshToken === config.refreshToken
    && cachedToken.dataCenter === config.dataCenter
    && cachedToken.expiresAt > now + 60_000) {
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
  } catch (error) {
    throw new AppError(502, `Could not reach Zoho accounts to authenticate (${error.name || 'network error'})`);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.access_token) {
    const reason = data?.error === 'invalid_code' || data?.error === 'invalid_client'
      ? 'the Zoho refresh token or client credentials are invalid'
      : data?.error || `HTTP ${response.status}`;
    throw new AppError(502, `Could not authenticate with Zoho APIs: ${reason}`);
  }

  cachedToken = {
    clientId: config.clientId,
    refreshToken: config.refreshToken,
    dataCenter: config.dataCenter,
    token: data.access_token,
    expiresAt: now + Number(data.expires_in || 3600) * 1000,
  };
  return { token: cachedToken.token, dataCenter: config.dataCenter };
}

async function requestJson(url, { token, provider, headers: extraHeaders = {} }) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Zoho-oauthtoken ${token}`,
        Accept: 'application/json',
        ...extraHeaders,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    throw new AppError(502, `${provider} ${reason}`);
  }

  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    if (response.status === 401) throw new AppError(502, `Zoho ${provider} rejected the access token; check the configured OAuth scopes`);
    if (response.status === 403) throw new AppError(403, `Zoho ${provider} access denied; authorize the connected account for this report`);
    if (response.status === 404) throw new AppError(404, `Zoho ${provider} report or form was not found`);
    throw new AppError(502, `Zoho ${provider} request failed (HTTP ${response.status})`);
  }
  return { data, headers: response.headers };
}

function parseFormsReportUrl(value) {
  if (!isZohoFormsUrl(value)) throw new AppError(400, 'The saved Zoho Forms link is not a valid HTTPS public report URL');
  const segments = new URL(value).pathname.split('/').filter(Boolean);
  if (segments.length < 5 || segments[1] !== 'report' || segments[3] !== 'reportperma') {
    throw new AppError(400, 'The Zoho Forms link must use the public report permalink format');
  }
  return { reportName: decodeURIComponent(segments[2]) };
}

function parseCreatorReportUrl(value) {
  if (!isZohoCreatorReportUrl(value)) throw new AppError(400, 'The saved Zoho Creator link is not a valid HTTPS public report URL');
  const segments = new URL(value).pathname.split('/').filter(Boolean);
  if (segments.length < 5 || segments[2] !== 'report-perma') {
    throw new AppError(400, 'The Zoho Creator link must use the public report permalink format');
  }
  return {
    owner: decodeURIComponent(segments[0]),
    app: decodeURIComponent(segments[1]),
    report: decodeURIComponent(segments[3]),
    key: segments[4],
  };
}

// Public ("zohopublic") report links serve their data without OAuth, the same way the
// report page in a browser loads it. Private links still go through the OAuth APIs below.
const isPublicFormsReport = (value) => /^forms\.zohopublic\./i.test(new URL(value).hostname);
const isPublicCreatorReport = (value) => /^creatorapp\.zohopublic\./i.test(new URL(value).hostname);
const PUBLIC_PAGE_SIZE = 100;
const SYSTEM_FORMS_KEYS = new Set(['ADDED_USER', 'RECORD_OWNER', 'ASSIGNEE_COMMENT']);

async function requestPublicJson(url, { provider, referer, body }) {
  let response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Referer: referer,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? 'timed out' : 'could not be reached';
    throw new AppError(502, `Zoho ${provider} public report ${reason}`);
  }
  const data = await response.json().catch(() => null);
  if (response.status === 404) throw new AppError(404, `Zoho ${provider} public report was not found; check that the link is still published`);
  if (!response.ok || !data) throw new AppError(502, `Zoho ${provider} public report request failed (HTTP ${response.status})`);
  return data;
}

function formsNameValue(value, field) {
  const order = field?.name_seq_no?.length ? ['Name_Salutation', 'Name_First', 'Name_Middle', 'Name_Last'] : Object.keys(value);
  return order.map((key) => String(value[key] ?? '').trim()).filter(Boolean).join(' ');
}

// Public Forms records are keyed by internal link names (SingleLine1, Formula3, ...);
// re-key them by the labels shown in the report (Coupon Code, Discounted Registration Fee, ...).
function labelFormsRecord(record, fieldsByLink) {
  const out = {};
  for (const [link, value] of Object.entries(record)) {
    if (SYSTEM_FORMS_KEYS.has(link) || link.endsWith('_country_code') || link.endsWith('_country_iso_code')) continue;
    if (link === 'RECORD_LINK_ID') { out['Entry ID'] = value; continue; }
    const field = fieldsByLink.get(link);
    const label = field?.display_name || link;
    const isName = value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).some((key) => key.startsWith('Name_'));
    out[label] = isName ? formsNameValue(value, field) : value;
    if (/accom+odation/i.test(label) && !out['Need Accommodation']) out['Need Accommodation'] = value;
  }
  return out;
}

async function fetchPublicFormsRecords(reportUrl) {
  parseFormsReportUrl(reportUrl);
  const page = new URL(reportUrl);
  const recordsUrl = `${page.origin}${page.pathname.replace(/\/+$/, '')}/records`;
  const first = await requestPublicJson(recordsUrl, { provider: 'Forms', referer: reportUrl });
  const total = Number(first?.report?.total_records);
  if (!Number.isFinite(total)) throw new AppError(502, 'Zoho Forms public report returned an unexpected response');
  if (total > MAX_FORMS_RECORDS) throw new AppError(502, `Zoho Forms reports more than ${MAX_FORMS_RECORDS} records; reduce the report scope before analyzing`);
  const fieldsByLink = new Map(Object.values(first.report.fields || {}).map((field) => [field.link_name, field]));

  const byId = new Map();
  const add = (batch) => {
    for (const record of batch || []) {
      const id = record.RECORD_LINK_ID || JSON.stringify(record);
      if (!byId.has(id)) byId.set(id, record);
    }
  };
  add(first.records);
  for (let start = 1; byId.size < total && start <= total; ) {
    const data = await requestPublicJson(recordsUrl, {
      provider: 'Forms',
      referer: reportUrl,
      body: { entries: { range: { startindex: start, pagesize: PUBLIC_PAGE_SIZE } } },
    });
    const batch = Array.isArray(data?.records) ? data.records : [];
    if (!batch.length) break;
    add(batch);
    start += batch.length;
  }
  if (byId.size !== total) {
    throw new AppError(502, `Zoho Forms public report returned ${byId.size} of ${total} entries; refusing to analyse a partial download`);
  }
  return [...byId.values()].map((record) => labelFormsRecord(record, fieldsByLink));
}

async function fetchPublicCreatorRecords(reportUrl) {
  const { owner, app, report, key } = parseCreatorReportUrl(reportUrl);
  const page = new URL(reportUrl);
  const exportUrl = `${page.origin}/${encodeURIComponent(owner)}/${encodeURIComponent(app)}/json/${encodeURIComponent(report)}/${key}`;
  const data = await requestPublicJson(exportUrl, { provider: 'Creator', referer: reportUrl });
  const records = data?.[report] ?? Object.values(data || {}).find(Array.isArray);
  if (!Array.isArray(records)) throw new AppError(502, 'Zoho Creator public report returned an unexpected response');
  return records;
}

const normalizeIdentifier = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');

async function listForms(token, dataCenter, search = '') {
  const forms = [];
  for (let page = 1; page <= 10_000; page += 1) {
    const url = new URL(`https://www.zohoapis.${dataCenter}/forms/v1/forms`);
    url.searchParams.set('page', String(page));
    url.searchParams.set('limit', '100');
    if (search) url.searchParams.set('search', search);
    const { data } = await requestJson(url, { token, provider: 'Forms' });
    if (data.status !== 'success' || !Array.isArray(data.data?.forms)) {
      throw new AppError(502, 'Zoho Forms returned an unexpected forms-list response');
    }
    forms.push(...data.data.forms);
    if (!data.data.info?.has_more) return forms;
  }
  throw new AppError(502, 'Zoho Forms returned too many forms to resolve the registration source');
}

async function resolveFormId(reportUrl, token, dataCenter, configuredFormId) {
  if (configuredFormId) {
    if (!/^[0-9]+$/.test(configuredFormId)) throw new AppError(500, 'ZOHO_FORMS_FORM_ID must contain only digits');
    return configuredFormId;
  }

  const { reportName } = parseFormsReportUrl(reportUrl);
  const key = normalizeIdentifier(reportName);
  let forms = await listForms(token, dataCenter, reportName);
  let matches = forms.filter((form) => [form.api_name, form.display_name].some((name) => normalizeIdentifier(name) === key));
  if (matches.length !== 1) {
    forms = await listForms(token, dataCenter);
    matches = forms.filter((form) => [form.api_name, form.display_name].some((name) => normalizeIdentifier(name) === key));
  }
  if (matches.length !== 1) {
    throw new AppError(
      400,
      `Could not uniquely match Zoho Forms report "${reportName}" to an owned form. Set ZOHO_FORMS_FORM_ID in backend/.env.`
    );
  }
  return matches[0].id;
}

async function fetchFormsRecords(reportUrl, access) {
  const config = readConfig();
  const formId = await resolveFormId(reportUrl, access.token, access.dataCenter, config.formsId);
  const records = [];
  for (let page = 1; page <= 1000; page += 1) {
    const url = new URL(`https://www.zohoapis.${access.dataCenter}/forms/v1/forms/${encodeURIComponent(formId)}/records`);
    url.searchParams.set('page', String(page));
    url.searchParams.set('limit', '100');
    const { data } = await requestJson(url, { token: access.token, provider: 'Forms' });
    if (data.status !== 'success' || !Array.isArray(data.data?.records)) {
      throw new AppError(502, 'Zoho Forms returned an unexpected records response');
    }
    records.push(...data.data.records);
    const hasMore = Boolean(data.data.info?.has_more);
    if (!hasMore) return records;
    if (records.length >= MAX_FORMS_RECORDS) {
      throw new AppError(502, `Zoho Forms reports more than ${MAX_FORMS_RECORDS} records; reduce the report scope before analyzing`);
    }
  }
  throw new AppError(502, 'Zoho Forms pagination exceeded its documented page limit');
}

async function fetchCreatorRecords(reportUrl, access) {
  const { owner, app, report } = parseCreatorReportUrl(reportUrl);
  const base = `https://www.zohoapis.${access.dataCenter}/creator/v2.1/data/${encodeURIComponent(owner)}/${encodeURIComponent(app)}/report/${encodeURIComponent(report)}`;
  const records = [];
  let cursor = '';
  for (let page = 0; page < MAX_CREATOR_PAGES; page += 1) {
    const url = new URL(base);
    url.searchParams.set('max_records', '1000');
    url.searchParams.set('field_config', 'all');
    const { data, headers } = await requestJson(url, {
      token: access.token,
      provider: 'Creator',
      headers: cursor ? { record_cursor: cursor } : {},
    });
    if (data.code !== 3000 || !Array.isArray(data.data)) {
      throw new AppError(502, 'Zoho Creator returned an unexpected records response');
    }
    records.push(...data.data);
    const nextCursor = headers.get('record_cursor') || '';
    if (!nextCursor) return records;
    if (nextCursor === cursor) throw new AppError(502, 'Zoho Creator repeated a pagination cursor');
    cursor = nextCursor;
  }
  throw new AppError(502, 'Zoho Creator pagination exceeded the configured safety limit');
}

function cellValue(value) {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return value.map(cellValue).filter(Boolean).join(', ');
  if (typeof value !== 'object') return String(value);

  const display = value.display_value || value.zc_display_value || value.displayValue;
  if (display) return String(display);
  const nameParts = Object.entries(value)
    .filter(([key]) => /^(name_)?(prefix|salutation|first|middle|last|suffix|given|family)(_|$)/i.test(key))
    .map(([, part]) => cellValue(part))
    .filter(Boolean);
  if (nameParts.length) return nameParts.join(' ');
  return Object.values(value).map(cellValue).filter(Boolean).join(', ');
}

function flattenZohoRecord(record) {
  const flat = {};
  for (const [key, value] of Object.entries(record)) {
    flat[key] = cellValue(value);
    if (value && typeof value === 'object' && !Array.isArray(value) && /address/i.test(key)) {
      for (const [nestedKey, nestedValue] of Object.entries(value)) {
        if (/city/i.test(nestedKey) && !flat.City) flat.City = cellValue(nestedValue);
        if (/state|region|province/i.test(nestedKey) && !flat.State) flat.State = cellValue(nestedValue);
        if (/country/i.test(nestedKey) && !flat.Country) flat.Country = cellValue(nestedValue);
      }
    }
  }
  return flat;
}


// ---- Uploaded files (CSV / Excel imports stored in form_entries) as a third source ----
const normKey = (key) => String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function pick(record, test) {
  const key = Object.keys(record).find((k) => test(normKey(k)));
  const value = key ? record[key] : '';
  return value == null ? '' : String(value).trim();
}

/** "2026-12-03T08:20:29.000Z", "2026-12-03 08:20:29" and "03-Dec-2026 08:20:29" all -> "2026-12-03 08:20". */
function timeKey(value) {
  const raw = String(value || '');
  let m = raw.match(/(20\d{2})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')} ${m[4].padStart(2, '0')}:${m[5]}`;
  m = raw.match(/(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](20\d{2})\s+(\d{1,2}):(\d{2})/);
  if (m && MONTHS[m[2].toLowerCase()]) {
    return `${m[3]}-${String(MONTHS[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')} ${m[4].padStart(2, '0')}:${m[5]}`;
  }
  return '';
}

function recordIdentity(record) {
  const email = pick(record, (k) => k === 'email' || k === 'emailaddress' || k === 'emailid' || k.endsWith('email')).toLowerCase();
  if (email) return `email:${email}`;
  const phone = pick(record, (k) => /phone|mobile|contactnumber/.test(k) && !/countrycode|isocode/.test(k)).replace(/\D/g, '').slice(-10);
  if (phone) return `phone:${phone}`;
  const name = pick(record, (k) => k === 'name' || k === 'fullname').toLowerCase().replace(/[^a-z]/g, '');
  return name ? `name:${name}` : '';
}
const recordTime = (record) => timeKey(pick(record, (k) => ['addedtime', 'addedat', 'checkintime', 'submittedtime', 'submittedat', 'createdtime'].includes(k)));
const recordId = (record) => pick(record, (k) => ['entryid', 'id', 'recordid', 'zfentryid'].includes(k));

/** Check-in exports carry check-in-only columns; everything else is treated as a registration. */
const isCheckInEntry = (record) => Object.keys(record).some((k) => ['verifiedby', 'welcomekitgiven', 'welcomekit', 'checkindescription'].includes(normKey(k)));

/** Adds uploaded rows that the live report does not already contain. A row is a duplicate when it has the
 * same entry ID, or the same person (email, else phone, else name) at the same minute; when either side has
 * no time, the same person counts as the same record. */
function mergeUploaded(liveRecords, uploadedRecords) {
  const ids = new Set(liveRecords.map(recordId).filter(Boolean));
  const times = new Map();
  const add = (record) => {
    const who = recordIdentity(record);
    if (!who) return;
    if (!times.has(who)) times.set(who, new Set());
    times.get(who).add(recordTime(record));
  };
  liveRecords.forEach(add);
  const added = [];
  let duplicates = 0;
  for (const record of uploadedRecords) {
    const who = recordIdentity(record);
    const when = recordTime(record);
    const seen = times.get(who);
    const duplicate = (recordId(record) && ids.has(recordId(record)))
      || (who && seen && (!when || seen.has(when) || seen.has('')));
    if (duplicate) duplicates += 1;
    else {
      added.push(record);
      add(record);
    }
  }
  return { records: [...liveRecords, ...added], added: added.length, duplicates };
}

async function loadUploadedEntries(eventId) {
  const { rows } = await db.query('SELECT data FROM form_entries WHERE event_id = $1 ORDER BY id', [eventId]);
  const entries = rows.map((row) => row.data).filter((data) => data && typeof data === 'object');
  return {
    checkIns: entries.filter(isCheckInEntry),
    registrations: entries.filter((entry) => !isCheckInEntry(entry)),
  };
}


// Zoho shows times in the organisation's timezone (India). Used to turn "03-Dec-2026 08:20:29" into an instant.
const ZOHO_UTC_OFFSET = process.env.ZOHO_UTC_OFFSET || '+05:30';
const offsetMinutes = (() => {
  const m = ZOHO_UTC_OFFSET.match(/^([+-])(\d{2}):?(\d{2})$/);
  return m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 330;
})();
const localDate = (date) => new Date(new Date(date).getTime() + offsetMinutes * 60_000).toISOString().slice(0, 10);

/** Marks guests as checked in when the Zoho check-in data (link or uploaded file) has their email.
 * Only check-ins dated within the event's days count; the earliest one sets checked_in_at.
 * Guests already checked in (e.g. by the ScanNode scanner) are left unchanged. */
async function markZohoCheckIns(event, checkInRecords) {
  const firstDay = localDate(event.starts_at);
  const lastDay = localDate(event.ends_at);
  const earliest = new Map();
  for (const record of checkInRecords) {
    const who = recordIdentity(record);
    if (!who.startsWith('email:')) continue;
    const when = recordTime(record); // "YYYY-MM-DD HH:mm" in Zoho local time, or ''
    if (!when) continue;
    const day = when.slice(0, 10);
    if (day < firstDay || day > lastDay) continue;
    const at = new Date(`${when.replace(' ', 'T')}:00${ZOHO_UTC_OFFSET}`).toISOString();
    const email = who.slice(6);
    if (!earliest.has(email) || at < earliest.get(email)) earliest.set(email, at);
  }
  if (!earliest.size) return 0;
  const { rowCount } = await db.query(
    `UPDATE attendees AS a SET checked_in = TRUE, checked_in_at = c.at::timestamptz
     FROM UNNEST($2::text[], $3::text[]) AS c(email, at)
     WHERE a.event_id = $1 AND a.checked_in = FALSE AND lower(a.email::text) = c.email`,
    [event.id, [...earliest.keys()], [...earliest.values()]]
  );
  return rowCount;
}


/** Puts every registrant from the Zoho registration link on the guest list (with a QR pass), so the
 * event's "checked in / guests" reads against total registrations. Only new emails are inserted. */
async function syncRegistrantsAsGuests(event, requester, registrationRecords) {
  // Lazy require: zohoForms.service lazily requires this module too.
  const { extractGuest } = require('./zohoForms.service');
  const { importGuestRows } = require('./guestImport.service');
  const byEmail = new Map();
  for (const record of registrationRecords) {
    const guest = extractGuest(record);
    if (guest && !byEmail.has(guest.email)) byEmail.set(guest.email, guest);
  }
  if (!byEmail.size) return 0;
  const { rows } = await db.query(
    'SELECT lower(email::text) AS email FROM attendees WHERE event_id = $1 AND lower(email::text) = ANY($2::text[])',
    [event.id, [...byEmail.keys()]]
  );
  const existing = new Set(rows.map((row) => row.email));
  const guests = [...byEmail.values()].filter((guest) => !existing.has(guest.email));
  if (!guests.length) return 0;
  const result = await importGuestRows({ eventId: event.id, requester, guests });
  return result.imported;
}


/** Some registrants typed their PIN code into the City box (and the street into ZIP). For those rows the
 * city is taken from their own address text, but only when it names a city that other registrants entered
 * properly; otherwise the row is labelled "PIN 500039" rather than guessing. The PIN is kept as "PIN Code". */
function repairCities(records) {
  const isPin = (value) => /^\d{6}$/.test(value);
  const spelling = new Map(); // lower-case city -> most used spelling
  const counts = new Map();
  for (const record of records) {
    const city = String(record.City || '').trim();
    if (!city || /\d/.test(city)) continue;
    const key = city.toLowerCase();
    counts.set(`${key}|${city}`, (counts.get(`${key}|${city}`) || 0) + 1);
  }
  for (const [pair, n] of counts) {
    const [key, city] = pair.split('|');
    if (!spelling.has(key) || n > spelling.get(key).n) spelling.set(key, { city, n });
  }
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [...spelling.keys()].sort((a, b) => b.length - a.length)
    .map((key) => ({ key, re: new RegExp(`(^|[^a-z])${escape(key)}([^a-z]|$)`) }));
  // PIN -> city, from registrants who filled both boxes correctly (only when they all agree).
  const pinCities = new Map();
  for (const record of records) {
    const city = String(record.City || '').trim();
    const pin = String(record.Address || '').match(/(^|\D)(\d{6})(\D|$)/)?.[2];
    if (!pin || !city || /\d/.test(city)) continue;
    if (!pinCities.has(pin)) pinCities.set(pin, new Set());
    pinCities.get(pin).add(spelling.get(city.toLowerCase())?.city || city);
  }
  return records.map((record) => {
    const city = String(record.City || '').trim();
    if (!isPin(city)) return record;
    const address = String(record.Address || '').toLowerCase();
    const match = patterns.find(({ re }) => re.test(address));
    const samePin = pinCities.get(city);
    const resolved = match ? spelling.get(match.key).city : samePin?.size === 1 ? [...samePin][0] : null;
    return { ...record, City: resolved || `PIN ${city}`, 'PIN Code': city };
  });
}

async function getLeadershipAnalyticsData({ eventId, requester }) {
  const event = await getManagedEvent(eventId, requester);
  const formsUrl = event.zoho_forms_report_url;
  const creatorUrl = event.zoho_creator_report_url;
  const uploaded = await loadUploadedEntries(eventId);
  if (!formsUrl && !creatorUrl && !uploaded.registrations.length && !uploaded.checkIns.length) {
    throw new AppError(400, 'Add the Zoho registration link, the Zoho check-in link or an .xlsx file first');
  }
  // Each source is optional: the dashboard analyses whatever has been provided.
  const formsPublic = !formsUrl || isPublicFormsReport(formsUrl);
  const creatorPublic = !creatorUrl || isPublicCreatorReport(creatorUrl);
  const access = formsPublic && creatorPublic ? null : await getZohoAccess();
  const [registrationRecords, checkInRecords] = await Promise.all([
    !formsUrl ? [] : isPublicFormsReport(formsUrl) ? fetchPublicFormsRecords(formsUrl) : fetchFormsRecords(formsUrl, access),
    !creatorUrl ? [] : isPublicCreatorReport(creatorUrl) ? fetchPublicCreatorRecords(creatorUrl) : fetchCreatorRecords(creatorUrl, access),
  ]);
  const tag = (records, label) => records.map((record) => ({ ...record, 'Data Source': label }));
  const registrations = mergeUploaded(
    tag(repairCities(registrationRecords.map(flattenZohoRecord)), 'Zoho Forms link'),
    tag(uploaded.registrations, 'Uploaded file'),
  );
  const checkIns = mergeUploaded(
    tag(checkInRecords.map(flattenZohoRecord), 'Zoho Creator link'),
    tag(uploaded.checkIns, 'Uploaded file'),
  );
  // Guest list = registrations; checked in = registrants found in the check-in link or uploaded check-in files.
  const registrantsAdded = await syncRegistrantsAsGuests(event, requester, registrations.records);
  const guestsMarkedCheckedIn = await markZohoCheckIns(event, checkIns.records);
  return {
    guestsMarkedCheckedIn,
    registrantsAdded,
    registrationRecords: registrations.records,
    checkInRecords: checkIns.records,
    sources: {
      registrationLink: registrationRecords.length,
      checkInLink: checkInRecords.length,
      uploadedRegistrations: { rows: uploaded.registrations.length, added: registrations.added, duplicates: registrations.duplicates },
      uploadedCheckIns: { rows: uploaded.checkIns.length, added: checkIns.added, duplicates: checkIns.duplicates },
    },
    fetchedAt: new Date().toISOString(),
  };
}

module.exports = {
  getLeadershipAnalyticsData,
  parseFormsReportUrl,
  parseCreatorReportUrl,
  flattenZohoRecord,
  resolveFormId,
  labelFormsRecord,
  fetchPublicFormsRecords,
  fetchPublicCreatorRecords,
  mergeUploaded,
  repairCities,
  markZohoCheckIns,
  syncRegistrantsAsGuests,
  loadUploadedEntries,
  isCheckInEntry,
  timeKey,
};
