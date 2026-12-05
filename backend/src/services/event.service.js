const db = require('../config/db');
const AppError = require('../utils/AppError');
const { isZohoRef, zohoResourceIdFromRef, zohoSheetUrl } = require('./zohoSheets.service');

const eventColumns = `id, name, venue, starts_at, ends_at,
  google_sheet_id, google_sheet_import_tab, google_sheet_sync_tab, google_sheet_last_synced_at,
  zoho_forms_report_url, zoho_creator_report_url,
  created_by, created_at`;

const eventSelect = `
  SELECT ${eventColumns}
  FROM events`;

function publicEvent(event) {
  return {
    id: event.id,
    name: event.name,
    venue: event.venue,
    startsAt: event.starts_at,
    endsAt: event.ends_at,
    zohoFormsReportUrl: event.zoho_forms_report_url,
    zohoCreatorReportUrl: event.zoho_creator_report_url,
    googleSheet: event.google_sheet_id ? {
      spreadsheetId: event.google_sheet_id,
      provider: isZohoRef(event.google_sheet_id) ? 'zoho' : 'google',
      url: isZohoRef(event.google_sheet_id)
        ? zohoSheetUrl(zohoResourceIdFromRef(event.google_sheet_id))
        : `https://docs.google.com/spreadsheets/d/${event.google_sheet_id}/edit`,
      importTab: event.google_sheet_import_tab,
      syncTab: event.google_sheet_sync_tab,
      lastSyncedAt: event.google_sheet_last_synced_at,
    } : null,
    createdBy: event.created_by,
    createdAt: event.created_at,
  };
}

function ownershipClause(requester, parameters) {
  if (requester.role === 'super_admin') return '';
  parameters.push(requester.id);
  return ` AND created_by = $${parameters.length}`;
}

async function getManagedEvent(eventId, requester, { client = db, lock = false } = {}) {
  const parameters = [eventId];
  const ownership = ownershipClause(requester, parameters);
  const { rows } = await client.query(
    `${eventSelect} WHERE id = $1${ownership}${lock ? ' FOR UPDATE' : ''}`,
    parameters
  );
  if (!rows[0]) throw new AppError(404, 'Event not found');
  return rows[0];
}

async function createEvent(input, requester) {
  const { rows } = await db.query(
    `INSERT INTO events (name, venue, starts_at, ends_at, zoho_forms_report_url, zoho_creator_report_url, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${eventColumns}`,
    [input.name, input.venue, input.startsAt, input.endsAt, input.zohoFormsReportUrl || null, input.zohoCreatorReportUrl || null, requester.id]
  );
  return publicEvent(rows[0]);
}

async function listEvents(requester) {
  const parameters = [];
  const ownership = ownershipClause(requester, parameters);
  const { rows } = await db.query(
    `SELECT e.*, creator.name AS creator_name, creator.role AS creator_role,
            COALESCE(counts.guest_count, 0)::int AS guest_count,
            COALESCE(counts.checked_in_count, 0)::int AS checked_in_count
     FROM (${eventSelect} WHERE TRUE${ownership}) e
     LEFT JOIN users creator ON creator.id = e.created_by
     LEFT JOIN (
       SELECT event_id, COUNT(*) AS guest_count, COUNT(*) FILTER (WHERE checked_in) AS checked_in_count
       FROM attendees GROUP BY event_id
     ) counts ON counts.event_id = e.id
     ORDER BY e.starts_at DESC`,
    parameters
  );
  return rows.map((row) => ({
    ...publicEvent(row),
    creator: row.creator_name ? { name: row.creator_name, role: row.creator_role } : null,
    guestCount: row.guest_count,
    checkedInCount: row.checked_in_count,
  }));
}

async function getEventDetail(eventId, requester) {
  const event = await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `SELECT
       (SELECT COUNT(*)::int FROM attendees WHERE event_id = $1) AS guest_count,
       (SELECT COUNT(*)::int FROM attendees WHERE event_id = $1 AND checked_in = TRUE) AS checked_in_count,
       (SELECT COUNT(*)::int FROM event_volunteers WHERE event_id = $1) AS volunteer_count`,
    [eventId]
  );
  return { ...publicEvent(event), ...rows[0] };
}

async function updateEvent(eventId, input, requester) {
  const current = await getManagedEvent(eventId, requester);
  const effectiveStartsAt = input.startsAt || current.starts_at;
  const effectiveEndsAt = input.endsAt || current.ends_at;
  if (new Date(effectiveEndsAt) <= new Date(effectiveStartsAt)) {
    throw new AppError(400, 'endsAt must be after startsAt');
  }

  const fields = [];
  const parameters = [eventId];
  const propertyToColumn = {
    name: 'name',
    venue: 'venue',
    startsAt: 'starts_at',
    endsAt: 'ends_at',
    zohoFormsReportUrl: 'zoho_forms_report_url',
    zohoCreatorReportUrl: 'zoho_creator_report_url',
  };

  for (const [property, column] of Object.entries(propertyToColumn)) {
    if (input[property] !== undefined) {
      parameters.push(input[property]);
      fields.push(`${column} = $${parameters.length}`);
    }
  }

  if (!fields.length) throw new AppError(400, 'At least one event field is required');
  const ownership = ownershipClause(requester, parameters);
  const { rows } = await db.query(
    `UPDATE events
     SET ${fields.join(', ')}
     WHERE id = $1${ownership}
     RETURNING ${eventColumns}`,
    parameters
  );
  if (!rows[0]) throw new AppError(404, 'Event not found');
  return publicEvent(rows[0]);
}

// Permanently deletes an event with its guests, volunteer assignments and scan history.
// Admins may delete only their own events; super admins may delete any.
async function deleteEvent(eventId, requester) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const event = await getManagedEvent(eventId, requester, { client, lock: true });
    // scan_logs reference events with ON DELETE RESTRICT, so remove them first;
    // attendees and event_volunteers are removed by ON DELETE CASCADE.
    const scans = await client.query('DELETE FROM scan_logs WHERE event_id = $1', [eventId]);
    const guests = await client.query('SELECT COUNT(*)::int AS count FROM attendees WHERE event_id = $1', [eventId]);
    await client.query('DELETE FROM events WHERE id = $1', [eventId]);
    await client.query('COMMIT');
    return { id: event.id, name: event.name, deletedGuests: guests.rows[0].count, deletedScans: scans.rowCount };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function listGuests(eventId, requester, { page, pageSize, search }) {
  await getManagedEvent(eventId, requester);
  const parameters = [eventId];
  let searchClause = '';
  if (search) {
    parameters.push(`%${search}%`);
    searchClause = ` AND (a.name ILIKE $${parameters.length} OR a.email::text ILIKE $${parameters.length})`;
  }

  const countResult = await db.query(
    `SELECT COUNT(*)::int AS total FROM attendees a WHERE a.event_id = $1${searchClause}`,
    parameters
  );
  parameters.push(pageSize, (page - 1) * pageSize);
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.email, a.virtual_id, a.checked_in, a.checked_in_at,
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
     WHERE a.event_id = $1${searchClause}
     ORDER BY a.name ASC, a.id ASC
     LIMIT $${parameters.length - 1} OFFSET $${parameters.length}`,
    parameters
  );
  return {
    guests: rows.map((guest) => ({
      id: guest.id,
      name: guest.name,
      email: guest.email,
      virtualId: guest.virtual_id,
      checkedIn: guest.checked_in,
      checkedInAt: guest.checked_in_at,
      checkedInBy: guest.volunteer_name,
      scannedAt: guest.scanned_at,
    })),
    page,
    pageSize,
    total: countResult.rows[0].total,
  };
}

async function listGuestsForExport(eventId, requester) {
  const event = await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.email, a.virtual_id, a.checked_in, a.checked_in_at,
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
  return { eventName: event.name, guests: rows };
}

async function listAssignedVolunteers(eventId, requester) {
  await getManagedEvent(eventId, requester);
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, u.is_active, u.created_by, u.created_at
     FROM event_volunteers ev
     JOIN users u ON u.id = ev.user_id
     WHERE ev.event_id = $1
     ORDER BY u.name ASC`,
    [eventId]
  );
  return rows.map((volunteer) => ({
    id: volunteer.id,
    name: volunteer.name,
    email: volunteer.email,
    isActive: volunteer.is_active,
    createdBy: volunteer.created_by,
    createdAt: volunteer.created_at,
  }));
}

async function assignVolunteer(eventId, volunteer, requester) {
  await getManagedEvent(eventId, requester);
  if (!volunteer.is_active) throw new AppError(409, 'Cannot assign an inactive volunteer');
  const { rows } = await db.query(
    `INSERT INTO event_volunteers (event_id, user_id)
     VALUES ($1, $2)
     ON CONFLICT (event_id, user_id) DO NOTHING
     RETURNING event_id`,
    [eventId, volunteer.id]
  );
  return { assigned: rows.length === 1 };
}

async function unassignVolunteer(eventId, volunteerId, requester) {
  await getManagedEvent(eventId, requester);
  const { rowCount } = await db.query(
    'DELETE FROM event_volunteers WHERE event_id = $1 AND user_id = $2',
    [eventId, volunteerId]
  );
  if (!rowCount) throw new AppError(404, 'Volunteer is not assigned to this event');
}

module.exports = {
  publicEvent,
  getManagedEvent,
  createEvent,
  listEvents,
  getEventDetail,
  updateEvent,
  deleteEvent,
  listGuests,
  listGuestsForExport,
  listAssignedVolunteers,
  assignVolunteer,
  unassignVolunteer,
};
