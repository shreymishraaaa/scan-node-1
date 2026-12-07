'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from 'next/navigation';
import { Protected } from '../../../components/Auth';
import { Shell } from '../../../components/Shell';
import { Empty, ErrorState, Loading } from '../../../components/States';
import { GoogleSheetCard } from '../../../components/GoogleSheetCard';
import { ZohoFormsCard } from '../../../components/ZohoFormsCard';
import { DataSourcesPanel } from '../../../components/DataSourcesPanel';
import { EventAnalytics } from '../../../components/analytics/EventAnalytics';
import { LeadershipAnalytics } from '../../../components/analytics/LeadershipAnalytics';
import { api, downloadFile, jsonBody } from '../../../lib/api';

const GUEST_PAGE_SIZE = 25;

function EventDetailContent() {
  const { id } = useParams();
  const fileRef = useRef(null);
  const [event, setEvent] = useState(null);
  const [guests, setGuests] = useState([]);
  const [guestTotal, setGuestTotal] = useState(0);
  const [guestPage, setGuestPage] = useState(1);
  const [guestSearch, setGuestSearch] = useState('');
  const [volunteers, setVolunteers] = useState([]);
  const [available, setAvailable] = useState([]);
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [importing, setImporting] = useState(false);
  const [uploadedRows, setUploadedRows] = useState(0);
  const [sourcesVersion, setSourcesVersion] = useState(0);
  const [exporting, setExporting] = useState(false);

  const load = useCallback(async () => {
    try {
      setError('');
      const guestQuery = new URLSearchParams({
        page: String(guestPage),
        pageSize: String(GUEST_PAGE_SIZE),
      });
      if (guestSearch.trim()) guestQuery.set('search', guestSearch.trim());

      const [eventData, guestData, assignedData, availableData] = await Promise.all([
        api(`/events/${id}`),
        api(`/events/${id}/guests?${guestQuery}`),
        api(`/events/${id}/volunteers`),
        api('/volunteers'),
      ]);
      setEvent(eventData.event);
      setGuests(guestData.guests);
      setGuestTotal(guestData.total);
      setVolunteers(assignedData.volunteers);
      setAvailable(availableData.volunteers.filter((volunteer) => volunteer.isActive));
    } catch (caught) {
      setError(caught.message);
    }
  }, [guestPage, guestSearch, id]);

  useEffect(() => {
    if (id) load();
  }, [id, load]);

  async function importCsv(event) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setError('Choose a CSV or Excel (.xlsx) file first.');
      return;
    }

    setImporting(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.append('file', file);
      const result = await api(`/events/${id}/guests/import`, { method: 'POST', body: form });
      setNotice(`Imported ${result.imported}; already existed ${result.alreadyExisting}; rejected ${result.rejectedCount}.`);
      if (result.rejectedCount) {
        setError(result.rejected.map((row) => `Row ${row.row}: ${row.reason}`).join(' · '));
      }
      fileRef.current.value = '';
      await load();
    } catch (caught) {
      setError(caught.message);
    } finally {
      setImporting(false);
    }
  }

  async function exportCsv() {
    setExporting(true);
    setError('');
    const filenameBase = (event?.name || 'event')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'event';
    try {
      await downloadFile(`/events/${id}/guests/export.csv`, `${filenameBase}-attendees.csv`);
    } catch (caught) {
      setError(caught.message);
    } finally {
      setExporting(false);
    }
  }

  async function assign() {
    if (!selected) return;
    try {
      await api(`/events/${id}/volunteers`, {
        method: 'POST',
        body: jsonBody({ volunteerId: selected }),
      });
      setSelected('');
      await load();
    } catch (caught) {
      setError(caught.message);
    }
  }

  async function unassign(volunteerId) {
    try {
      await api(`/events/${id}/volunteers/${volunteerId}`, { method: 'DELETE' });
      await load();
    } catch (caught) {
      setError(caught.message);
    }
  }

  if (error && !event) return <ErrorState error={error} retry={load} />;
  if (!event) return <Loading label="Loading event…" />;

  const pageCount = Math.max(1, Math.ceil(guestTotal / GUEST_PAGE_SIZE));

  return (
    <div className="space-y-6">
      {error && <p className="card border-rose-200 bg-rose-50 text-rose-800">{error}</p>}
      {notice && <p className="card border-emerald-200 bg-emerald-50 text-emerald-800">{notice}</p>}

      <section className="card">
        <div className="flex flex-wrap justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold">{event.name}</h2>
            <p className="mt-1 text-slate-600">{event.venue}</p>
            <p className="mt-2 text-sm text-slate-500">
              {[event.startsAt, event.endsAt].map((d) => new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })).join(' – ')}
            </p>
          </div>
          <div className="grid w-full grid-cols-3 gap-3 text-center text-sm sm:w-auto">
            <span><strong className="block text-xl">{event.guest_count}</strong>Guests</span>
            <span><strong className="block text-xl">{event.checked_in_count}</strong>Checked in</span>
            <span><strong className="block text-xl">{event.volunteer_count}</strong>Volunteers</span>
          </div>
        </div>
      </section>

      <DataSourcesPanel
        event={event}
        onChanged={({ uploadedRows: rows }) => {
          if (rows !== null && rows !== undefined) setUploadedRows(rows);
          setSourcesVersion((value) => value + 1);
          load();
        }}
      />

      {(event.zohoFormsReportUrl || event.zohoCreatorReportUrl || uploadedRows > 0) && (
        <LeadershipAnalytics
          key={`${event.id}-${event.zohoFormsReportUrl}-${event.zohoCreatorReportUrl}-${sourcesVersion}`}
          eventId={event.id}
          eventName={event.name}
        />
      )}

      {event.googleSheet?.spreadsheetId && <EventAnalytics key={`${event.id}-${event.googleSheet.spreadsheetId}`} eventId={event.id} eventName={event.name} />}

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card">
          <h2 className="font-semibold">Import guests</h2>
          <p className="mt-1 text-sm text-slate-500">
            CSV or Excel (.xlsx) with header row <code>name</code>, <code>email</code>; 10,000 rows / 2 MB maximum.
          </p>
          <form onSubmit={importCsv} className="mt-4 flex flex-wrap gap-3">
            <input ref={fileRef} className="block max-w-full text-sm" type="file" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
            <button className="button" disabled={importing}>
              {importing ? 'Importing…' : 'Import file'}
            </button>
          </form>
        </section>

        <section className="card">
          <h2 className="font-semibold">Assigned volunteers</h2>
          <div className="mt-3 flex gap-2">
            <select className="input" value={selected} onChange={(e) => setSelected(e.target.value)}>
              <option value="">Select a volunteer</option>
              {available.map((volunteer) => (
                <option key={volunteer.id} value={volunteer.id}>
                  {volunteer.name} — {volunteer.email}
                </option>
              ))}
            </select>
            <button className="button" onClick={assign} disabled={!selected}>Assign</button>
          </div>
          {volunteers.length ? (
            <ul className="mt-3 divide-y">
              {volunteers.map((volunteer) => (
                <li key={volunteer.id} className="flex justify-between gap-3 py-2 text-sm">
                  <span>{volunteer.name} <span className="text-slate-500">{volunteer.email}</span></span>
                  <button className="text-rose-700" onClick={() => unassign(volunteer.id)}>Remove</button>
                </li>
              ))}
            </ul>
          ) : <p className="mt-3 text-sm text-slate-500">No volunteers assigned.</p>}
        </section>
      </div>

      <GoogleSheetCard event={event} onRefresh={load} onNotice={setNotice} onError={setError} />

      <ZohoFormsCard event={event} onGuestsChanged={load} />

      <section className="card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-semibold">Attendees ({guestTotal})</h2>
            <p className="mt-1 text-sm text-slate-500">
              Check-in status, time, and volunteer are recorded for each attendee.
            </p>
          </div>
          <button className="button-secondary" onClick={exportCsv} disabled={exporting || guestTotal === 0}>
            {exporting ? 'Preparing CSV…' : 'Download attendee CSV'}
          </button>
        </div>

        <div className="mt-4 max-w-md">
          <label className="label" htmlFor="attendee-search">Search attendees</label>
          <input
            id="attendee-search"
            className="input"
            value={guestSearch}
            onChange={(e) => {
              setGuestPage(1);
              setGuestSearch(e.target.value);
            }}
            placeholder="Search by name or email"
          />
        </div>

        {guests.length ? (
          <>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[980px] text-left text-sm">
                <thead className="border-b text-slate-500">
                  <tr>
                    <th className="p-2">Name</th>
                    <th className="p-2">Email</th>
                    <th className="p-2">Virtual ID</th>
                    <th className="p-2">Status</th>
                    <th className="p-2">Checked in at</th>
                    <th className="p-2">Checked in by</th>
                    <th className="p-2">Scan time</th>
                  </tr>
                </thead>
                <tbody>
                  {guests.map((guest) => (
                    <tr className="border-b last:border-0" key={guest.id}>
                      <td className="p-2 font-medium">{guest.name}</td>
                      <td className="p-2">{guest.email}</td>
                      <td className="p-2 font-mono">{guest.virtualId}</td>
                      <td className="p-2">
                        {guest.checkedIn
                          ? <span className="text-emerald-700">Checked in</span>
                          : <span className="text-slate-500">Not checked in</span>}
                      </td>
                      <td className="p-2">{guest.checkedInAt ? new Date(guest.checkedInAt).toLocaleString() : '—'}</td>
                      <td className="p-2">{guest.checkedInBy || '—'}</td>
                      <td className="p-2">{guest.scannedAt ? new Date(guest.scannedAt).toLocaleString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="text-slate-500">
                Showing {(guestPage - 1) * GUEST_PAGE_SIZE + 1}–{Math.min(guestPage * GUEST_PAGE_SIZE, guestTotal)} of {guestTotal}
              </span>
              <div className="flex gap-2">
                <button
                  className="button-secondary"
                  disabled={guestPage <= 1}
                  onClick={() => setGuestPage((page) => page - 1)}
                >
                  Previous
                </button>
                <span className="self-center text-slate-500">Page {guestPage} of {pageCount}</span>
                <button
                  className="button-secondary"
                  disabled={guestPage >= pageCount}
                  onClick={() => setGuestPage((page) => page + 1)}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="mt-4">
            <Empty>{guestSearch ? 'No attendees match this search.' : 'No guests yet. Import a CSV or Excel file to issue passes.'}</Empty>
          </div>
        )}
      </section>
    </div>
  );
}

export default function EventDetailPage() {
  return (
    <Protected roles={['super_admin', 'admin']}>
      <Shell title="Event detail">
        <EventDetailContent />
      </Shell>
    </Protected>
  );
}
