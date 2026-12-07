const { Readable } = require('stream');
const crypto = require('crypto');
const csv = require('csv-parser');
const { z } = require('zod');
const db = require('../config/db');
const AppError = require('../utils/AppError');
const { getManagedEvent, publicEvent } = require('./event.service');
const { uploadAsCsv } = require('../utils/spreadsheetUpload');

const MAX_GUEST_ROWS = 10000;
const EXPECTED_HEADERS = ['name', 'email'];
const guestSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(150, 'Name is too long'),
  email: z.string().trim().toLowerCase().email('Email is invalid').max(255, 'Email is too long'),
}).strict();

function parseGuestCsv(buffer) {
  return new Promise((resolve, reject) => {
    const parser = csv({
      mapHeaders: ({ header }) => header.replace(/^\uFEFF/, '').trim().toLowerCase(),
    });
    const guests = [];
    const rejectedRows = [];
    const seenEmails = new Set();
    let headers;
    let recordNumber = 1;

    parser.on('headers', (parsedHeaders) => {
      headers = parsedHeaders;
      const validHeaders = headers.length === EXPECTED_HEADERS.length &&
        headers.every((header, index) => header === EXPECTED_HEADERS[index]);
      if (!validHeaders) {
        parser.destroy(new AppError(400, 'The header row must be exactly: name, email'));
      }
    });

    parser.on('data', (row) => {
      recordNumber += 1;
      if (recordNumber - 1 > MAX_GUEST_ROWS) {
        parser.destroy(new AppError(400, `The file may contain at most ${MAX_GUEST_ROWS} guest rows`));
        return;
      }

      if (Object.keys(row).some((key) => !EXPECTED_HEADERS.includes(key))) {
        rejectedRows.push({ row: recordNumber, reason: 'Expected exactly two columns: name and email' });
        return;
      }

      const parsed = guestSchema.safeParse(row);
      if (!parsed.success) {
        rejectedRows.push({
          row: recordNumber,
          reason: parsed.error.issues.map((issue) => issue.message).join('; '),
        });
        return;
      }
      if (seenEmails.has(parsed.data.email)) {
        rejectedRows.push({ row: recordNumber, reason: 'Duplicate email in the file' });
        return;
      }
      seenEmails.add(parsed.data.email);
      guests.push(parsed.data);
    });

    parser.on('error', reject);
    parser.on('end', () => {
      if (!headers) return reject(new AppError(400, 'The file is empty or has no header row'));
      return resolve({ guests, rejectedRows });
    });

    Readable.from([buffer]).pipe(parser);
  });
}

function eventPrefix(eventId) {
  return eventId.replace(/-/g, '').slice(0, 4).toUpperCase();
}

async function importGuestRows({ eventId, requester, guests, rejectedRows = [] }) {
  const client = await db.connect();

  try {
    await client.query('BEGIN');
    const event = await getManagedEvent(eventId, requester, { client, lock: true });
    const emails = guests.map((guest) => guest.email);
    const existingResult = emails.length
      ? await client.query(
        `SELECT lower(email::text) AS email
         FROM attendees
         WHERE event_id = $1 AND lower(email::text) = ANY($2::text[])`,
        [eventId, emails]
      )
      : { rows: [] };
    const existingEmails = new Set(existingResult.rows.map((row) => row.email));
    const newGuests = guests.filter((guest) => !existingEmails.has(guest.email));

    let imported = 0;
    if (newGuests.length) {
      const prefix = eventPrefix(event.id);
      // Event-row locking serializes imports for this event. This second lock also protects
      // the rare case of two UUIDs that share a four-character human-readable prefix.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [prefix]);
      const sequenceResult = await client.query(
        `SELECT COALESCE(MAX(CAST(split_part(virtual_id, '-', 2) AS INTEGER)), 0) AS last_sequence
         FROM attendees
         WHERE virtual_id LIKE $1`,
        [`${prefix}-%`]
      );
      const firstSequence = Number(sequenceResult.rows[0].last_sequence) + 1;
      if (firstSequence + newGuests.length - 1 > 99999) {
        throw new AppError(409, 'This event prefix has no remaining virtual ID capacity');
      }

      const names = newGuests.map((guest) => guest.name);
      const newEmails = newGuests.map((guest) => guest.email);
      const virtualIds = newGuests.map((_, index) =>
        `${prefix}-${String(firstSequence + index).padStart(5, '0')}`
      );
      const qrTokens = newGuests.map(() => crypto.randomBytes(24).toString('base64url'));
      const insertResult = await client.query(
        `INSERT INTO attendees (event_id, name, email, virtual_id, qr_token)
         SELECT $1, guest.name, guest.email, guest.virtual_id, guest.qr_token
         FROM UNNEST($2::text[], $3::text[], $4::text[], $5::text[])
           AS guest(name, email, virtual_id, qr_token)
         ON CONFLICT (event_id, email) DO NOTHING
         RETURNING id`,
        [eventId, names, newEmails, virtualIds, qrTokens]
      );
      imported = insertResult.rowCount;
    }

    await client.query('COMMIT');
    return {
      event: publicEvent(event),
      imported,
      alreadyExisting: existingEmails.size + (newGuests.length - imported),
      rejectedCount: rejectedRows.length,
      rejected: rejectedRows,
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function importGuests({ eventId, requester, file }) {
  if (!file) throw new AppError(400, 'Attach a CSV or Excel (.xlsx) file in the multipart field named "file"');
  const { guests, rejectedRows } = await parseGuestCsv(await uploadAsCsv(file));
  return importGuestRows({ eventId, requester, guests, rejectedRows });
}

module.exports = { importGuests, importGuestRows, parseGuestCsv, guestSchema, MAX_GUEST_ROWS };
