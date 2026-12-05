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

async function getLeadershipAnalyticsData({ eventId, requester }) {
  const event = await getManagedEvent(eventId, requester);
  if (!event.zoho_forms_report_url || !event.zoho_creator_report_url) {
    throw new AppError(400, 'Save both the Zoho Forms registration report and Zoho Creator check-in report on this event first');
  }
  const formsPublic = isPublicFormsReport(event.zoho_forms_report_url);
  const creatorPublic = isPublicCreatorReport(event.zoho_creator_report_url);
  const access = formsPublic && creatorPublic ? null : await getZohoAccess();
  const [registrationRecords, checkInRecords] = await Promise.all([
    formsPublic ? fetchPublicFormsRecords(event.zoho_forms_report_url) : fetchFormsRecords(event.zoho_forms_report_url, access),
    creatorPublic ? fetchPublicCreatorRecords(event.zoho_creator_report_url) : fetchCreatorRecords(event.zoho_creator_report_url, access),
  ]);
  return {
    registrationRecords: registrationRecords.map(flattenZohoRecord),
    checkInRecords: checkInRecords.map(flattenZohoRecord),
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
};
