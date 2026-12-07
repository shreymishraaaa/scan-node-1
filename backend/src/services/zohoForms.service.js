const crypto = require('crypto');
const { uploadAsCsv } = require('../utils/spreadsheetUpload');
const { Readable } = require('stream');
const csv = require('csv-parser');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const { getManagedEvent } = require('./event.service');
const { importGuestRows, guestSchema, MAX_GUEST_ROWS } = require('./guestImport.service');

// Zoho Forms has no API to read entries, so entries arrive by webhook (Zoho Forms →
// Integrations → Webhooks) or from an uploaded Zoho Forms CSV export. Each event gets its
// own secret webhook URL; every entry is stored and, when it has a name and email, added as a guest.

const SOURCE = 'zoho_forms';
const MAX_ENTRIES_RETURNED = 10000;
// Internal requester for webhook calls: the URL token already proves access to this event.
const WEBHOOK_REQUESTER = Object.freeze({ id: null, role: 'super_admin' });

function webhookSecret() {
  const secret = process.env.FORMS_WEBHOOK_SECRET?.trim() || process.env.JWT_SECRET?.trim();
  if (!secret) throw new AppError(500, 'Set FORMS_WEBHOOK_SECRET (or JWT_SECRET) to use Zoho Forms webhooks');
  return secret;
}

function webhookToken(eventId) {
  return crypto.createHmac('sha256', webhookSecret()).update(`zoho-forms:${eventId}`).digest('base64url').slice(0, 32);
}

function isValidWebhookToken(eventId, token) {
  const expected = Buffer.from(webhookToken(eventId));
  const given = Buffer.from(String(token || ''));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cellText = (value) => (value === null || value === undefined ? '' : String(value).trim());

// Turns a Zoho Forms payload into flat "Field label" -> text pairs.
// Name fields may arrive as { first_name, last_name } and addresses as nested objects.
function flattenEntry(payload) {
  let source = payload;
  // Unwrap { data: {...} } / { entry: {...} } wrappers and a single JSON-string parameter.
  if (isPlainObject(source)) {
    const keys = Object.keys(source);
    if (keys.length === 1 && isPlainObject(source[keys[0]])) source = source[keys[0]];
    else if (keys.length === 1 && typeof source[keys[0]] === 'string' && /^\s*\{/.test(source[keys[0]])) {
      try { source = JSON.parse(source[keys[0]]); } catch { /* keep as-is */ }
    }
  }
  if (!isPlainObject(source)) throw new AppError(400, 'Expected the form entry as JSON or form fields');

  const flat = {};
  const add = (key, value) => {
    if (!key) return;
    if (Array.isArray(value)) {
      add(key, value.map((item) => (isPlainObject(item) ? Object.values(item).map(cellText).filter(Boolean).join(' ') : cellText(item))).filter(Boolean).join(', '));
      return;
    }
    if (isPlainObject(value)) {
      const lowerKeys = Object.keys(value).map((k) => k.toLowerCase().replace(/[\s_-]/g, ''));
      const looksLikeName = lowerKeys.some((k) => /^(first|last|middle)name$|^(prefix|suffix|salutation)$/.test(k));
      if (looksLikeName) {
        add(key, Object.values(value).map(cellText).filter(Boolean).join(' '));
        return;
      }
      for (const [subKey, subValue] of Object.entries(value)) add(`${key} ${subKey}`.trim(), subValue);
      return;
    }
    flat[String(key).replace(/^﻿/, '').trim()] = cellText(value);
  };
  for (const [key, value] of Object.entries(source)) add(key, value);
  return flat;
}

const normaliseKey = (key) => key.toLowerCase().replace(/[^a-z0-9]/g, '');

// Finds the attendee's name and email among the entry's fields, whatever the form calls them.
function extractGuest(entry) {
  const keys = Object.keys(entry);
  const emailKey = keys.find((key) => /^(e)?mail(address|id)?$/.test(normaliseKey(key)))
    || keys.find((key) => normaliseKey(key).includes('email') && /@/.test(entry[key]));
  const nameKey = keys.find((key) => /^(full)?name$|^(attendee|participant|your|candidate|student)name$/.test(normaliseKey(key)));
  let name = nameKey ? entry[nameKey] : '';
  if (!name) {
    const first = keys.find((key) => /^firstname$/.test(normaliseKey(key)));
    const last = keys.find((key) => /^(last|sur)name$/.test(normaliseKey(key)));
    name = [first && entry[first], last && entry[last]].filter(Boolean).join(' ');
  }
  const parsed = guestSchema.safeParse({ name: name || '', email: emailKey ? entry[emailKey] : '' });
  return parsed.success ? parsed.data : null;
}

function entryExternalId(entry, guest) {
  const idKey = Object.keys(entry).find((key) => /^(entry|record|submission|response)?id$|^zfentryid$/.test(normaliseKey(key)));
  if (idKey && entry[idKey]) return `id:${entry[idKey]}`.slice(0, 300);
  if (guest) {
    // Check-in exports list the same person once per scan: keep scans at different times apart.
    const timeKey = Object.keys(entry).find((key) => ['addedtime', 'checkintime'].includes(normaliseKey(key)));
    return timeKey && entry[timeKey] ? `email:${guest.email}@${entry[timeKey]}`.slice(0, 300) : `email:${guest.email}`;
  }
  const canonical = JSON.stringify(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)));
  return `hash:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

async function storeEntries(eventId, entries) {
  if (!entries.length) return { stored: 0, guests: [] };
  const guests = [];
  const externalIds = [];
  const payloads = [];
  const seen = new Map();
  for (const entry of entries) {
    const guest = extractGuest(entry);
    const externalId = entryExternalId(entry, guest);
    // Same entry twice in one batch: keep the latest.
    if (seen.has(externalId)) payloads[seen.get(externalId)] = JSON.stringify(entry);
    else {
      seen.set(externalId, externalIds.length);
      externalIds.push(externalId);
      payloads.push(JSON.stringify(entry));
    }
    if (guest) guests.push(guest);
  }
  const { rowCount } = await db.query(
    `INSERT INTO form_entries (event_id, source, external_id, data)
     SELECT $1, $2, entry.external_id, entry.data::json
     FROM UNNEST($3::text[], $4::text[]) AS entry(external_id, data)
     ON CONFLICT (event_id, source, external_id)
     DO UPDATE SET data = EXCLUDED.data, received_at = now()`,
    [eventId, SOURCE, externalIds, payloads]
  );
  const uniqueGuests = [...new Map(guests.map((guest) => [guest.email, guest])).values()];
  return { stored: rowCount, guests: uniqueGuests };
}

async function receiveWebhook({ eventId, token, body }) {
  if (!isValidWebhookToken(eventId, token)) throw new AppError(404, 'Not found');
  const { rows } = await db.query('SELECT id FROM events WHERE id = $1', [eventId]);
  if (!rows[0]) throw new AppError(404, 'Not found');

  const entry = flattenEntry(body);
  if (!Object.values(entry).some(Boolean)) throw new AppError(400, 'The form entry is empty');
  const { guests } = await storeEntries(eventId, [entry]);
  let guestAdded = false;
  if (guests.length) {
    const result = await importGuestRows({ eventId, requester: WEBHOOK_REQUESTER, guests });
    guestAdded = result.imported > 0;
  }
  return { received: true, guestAdded };
}

function parseCsvBuffer(buffer) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const parser = csv({ mapHeaders: ({ header }) => header.replace(/^﻿/, '').trim() });
    parser.on('data', (row) => {
      if (rows.length >= MAX_GUEST_ROWS) {
        parser.destroy(new AppError(400, `The CSV may contain at most ${MAX_GUEST_ROWS} entries`));
        return;
      }
      if (Object.values(row).some((value) => cellText(value))) rows.push(row);
    });
    parser.on('error', reject);
    parser.on('end', () => resolve(rows));
    Readable.from([buffer]).pipe(parser);
  });
}

async function importEntriesCsv({ eventId, requester, file }) {
  const event = await getManagedEvent(eventId, requester);
  if (!file) throw new AppError(400, 'Attach the Zoho Forms export (CSV or .xlsx) in the field named "file"');
  const rows = (await parseCsvBuffer(await uploadAsCsv(file))).map(flattenEntry);
  if (!rows.length) throw new AppError(400, 'The file has no entries');

  // Lazy require: leadershipAnalytics.service is not needed elsewhere in this module.
  const { markZohoCheckIns, isCheckInEntry } = require('./leadershipAnalytics.service');
  const { stored, guests: allGuests } = await storeEntries(eventId, rows);
  // Check-in files only mark registered guests as checked in; they never add people to the guest list.
  const registrationEmails = new Set(rows.filter((row) => !isCheckInEntry(row)).map(extractGuest).filter(Boolean).map((g) => g.email));
  const guests = allGuests.filter((guest) => registrationEmails.has(guest.email));
  const guestResult = guests.length
    ? await importGuestRows({ eventId, requester, guests })
    : { imported: 0, alreadyExisting: 0 };
  const guestsCheckedIn = await markZohoCheckIns(event, rows.filter(isCheckInEntry));
  return {
    entries: rows.length,
    stored,
    guestsCheckedIn,
    guestsImported: guestResult.imported,
    guestsAlreadyExisting: guestResult.alreadyExisting,
    withoutNameOrEmail: rows.length - rows.filter((row) => extractGuest(row)).length,
  };
}

function webhookUrlFor(eventId, apiBaseUrl) {
  return `${apiBaseUrl.replace(/\/+$/, '')}/webhooks/zoho-forms/${eventId}/${webhookToken(eventId)}`;
}

async function getFormsStatus({ eventId, requester, apiBaseUrl }) {
  await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS count, MAX(received_at) AS last_received_at
     FROM form_entries WHERE event_id = $1 AND source = $2`,
    [eventId, SOURCE]
  );
  return {
    webhookUrl: webhookUrlFor(eventId, apiBaseUrl),
    entryCount: rows[0].count,
    lastReceivedAt: rows[0].last_received_at,
  };
}

async function listEntries({ eventId, requester }) {
  await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `SELECT data, received_at FROM form_entries
     WHERE event_id = $1 AND source = $2
     ORDER BY received_at DESC, id DESC
     LIMIT $3`,
    [eventId, SOURCE, MAX_ENTRIES_RETURNED]
  );
  const columns = [];
  const seenColumns = new Set();
  for (const { data } of [...rows].reverse()) {
    for (const key of Object.keys(data)) {
      if (!seenColumns.has(key)) { seenColumns.add(key); columns.push(key); }
    }
  }
  return {
    columns: [...columns, 'Received At'],
    rows: rows.map(({ data, received_at: receivedAt }) => ({ ...data, 'Received At': new Date(receivedAt).toISOString() })),
    fetchedAt: new Date().toISOString(),
  };
}

async function clearEntries({ eventId, requester }) {
  await getManagedEvent(eventId, requester);
  const { rowCount } = await db.query('DELETE FROM form_entries WHERE event_id = $1 AND source = $2', [eventId, SOURCE]);
  return { deleted: rowCount };
}

module.exports = {
  webhookToken,
  isValidWebhookToken,
  flattenEntry,
  extractGuest,
  entryExternalId,
  receiveWebhook,
  importEntriesCsv,
  getFormsStatus,
  listEntries,
  clearEntries,
};
