'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { CreateEventForm } from './CreateEventForm';
import { ErrorState, Loading } from './States';

const FILTERS = [['all', 'All'], ['live', 'Live'], ['upcoming', 'Upcoming'], ['ended', 'Ended']];

function eventStatus(event, now) {
  if (now < new Date(event.startsAt).getTime()) return 'upcoming';
  if (now > new Date(event.endsAt).getTime()) return 'ended';
  return 'live';
}

const statusBadge = {
  live: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  upcoming: 'bg-sky-50 text-sky-700 ring-sky-200',
  ended: 'bg-slate-100 text-slate-600 ring-slate-200',
};

function formatRange(startsAt, endsAt) {
  const start = new Date(startsAt);
  const end = new Date(endsAt);
  const date = { day: 'numeric', month: 'short', year: 'numeric' };
  const time = { hour: 'numeric', minute: '2-digit' };
  const sameDay = start.toDateString() === end.toDateString();
  return sameDay
    ? `${start.toLocaleDateString(undefined, date)} · ${start.toLocaleTimeString(undefined, time)} – ${end.toLocaleTimeString(undefined, time)}`
    : `${start.toLocaleDateString(undefined, date)} – ${end.toLocaleDateString(undefined, date)}`;
}

export function AllEventsPanel() {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [newEventId, setNewEventId] = useState('');
  const [banner, setBanner] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [deletingId, setDeletingId] = useState('');

  async function deleteEvent(event) {
    setDeletingId(event.id);
    try {
      const { deleted } = await api(`/events/${event.id}`, { method: 'DELETE' });
      setEvents((current) => (current || []).filter((item) => item.id !== event.id));
      setBanner(`Deleted “${deleted.name}” (${deleted.deletedGuests} guest${deleted.deletedGuests === 1 ? '' : 's'}, ${deleted.deletedScans} scan${deleted.deletedScans === 1 ? '' : 's'} removed).`);
      setError('');
    } catch (caught) {
      setError(caught.message);
    } finally {
      setDeletingId('');
      setConfirmDeleteId('');
    }
  }

  const load = useCallback(async () => {
    try {
      const data = await api('/events');
      setEvents(data.events);
      setError('');
    } catch (caught) {
      setError(caught.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const now = Date.now();
  const withStatus = useMemo(
    () => (events || []).map((event) => ({ ...event, status: eventStatus(event, now) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events]
  );
  const counts = useMemo(() => {
    const result = { all: withStatus.length, live: 0, upcoming: 0, ended: 0 };
    for (const event of withStatus) result[event.status] += 1;
    return result;
  }, [withStatus]);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return withStatus.filter((event) => (filter === 'all' || event.status === filter)
      && (!term || [event.name, event.venue, event.creator?.name].some((value) => value?.toLowerCase().includes(term))));
  }, [withStatus, filter, search]);

  if (error && !events) return <ErrorState error={error} retry={load} />;
  if (!events) return <Loading label="Loading events…" />;

  return (
    <section className="card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">All events</h2>
          <p className="text-sm text-slate-500">Every event across all admins · {counts.all} total</p>
        </div>
        {!creating && <button type="button" className="button" onClick={() => setCreating(true)}>+ New event</button>}
      </div>

      {creating && (
        <CreateEventForm
          title="New event"
          className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4"
          onCancel={() => setCreating(false)}
          onCreated={(event, summary) => {
            setCreating(false);
            setBanner(summary ? `“${event?.name}” created. ${summary}` : `“${event?.name}” created.`);
            setFilter('all');
            setSearch('');
            if (event?.id) setNewEventId(event.id);
            load();
          }}
        />
      )}

      {banner && (
        <div className={`mt-3 flex items-start justify-between gap-3 rounded-xl p-3 text-sm ${banner.includes('failed') ? 'bg-amber-50 text-amber-800' : 'bg-emerald-50 text-emerald-800'}`} role="status">
          <span>{banner}</span>
          <button type="button" className="text-xs font-semibold hover:underline" onClick={() => setBanner('')}>Dismiss</button>
        </div>
      )}

      {error && <p className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}

      {counts.all > 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-1" role="tablist" aria-label="Filter events by status">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                onClick={() => setFilter(key)}
                className={`rounded-lg px-3 py-1.5 text-sm font-medium ${filter === key ? 'bg-mist text-brand' : 'text-slate-600 hover:bg-slate-100'}`}
              >
                {label} <span className="tabular-nums text-slate-400">{counts[key]}</span>
              </button>
            ))}
          </div>
          <input
            className="input max-w-64"
            type="search"
            placeholder="Search name, venue, admin…"
            aria-label="Search events"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
      )}

      {counts.all === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-8 text-center">
          <p className="font-medium text-ink">No events yet</p>
          <p className="mt-1 text-sm text-slate-500">Create the first event, then import guests or link a Google Sheet.</p>
          {!creating && <button type="button" className="button mt-4" onClick={() => setCreating(true)}>+ Create first event</button>}
        </div>
      ) : visible.length === 0 ? (
        <p className="mt-4 rounded-xl bg-slate-50 p-4 text-center text-sm text-slate-500">No events match this filter.</p>
      ) : (
        <ul className="mt-4 divide-y divide-slate-100 rounded-xl border border-slate-200">
          {visible.map((event) => {
            const rate = event.guestCount ? Math.round((event.checkedInCount / event.guestCount) * 100) : 0;
            return (
              <li key={event.id} className={`grid gap-3 p-4 transition hover:bg-slate-50 md:grid-cols-[minmax(0,1fr)_auto] md:items-center ${newEventId === event.id ? 'bg-mist/60' : ''}`}>
                <Link
                  href={`/events/${event.id}`}
                  className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] md:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-semibold text-ink">{event.name}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ring-1 ${statusBadge[event.status]}`}>{event.status}</span>
                      {newEventId === event.id && <span className="text-xs font-medium text-brand">New</span>}
                    </div>
                    <p className="mt-0.5 truncate text-sm text-slate-600">{event.venue}</p>
                    <p className="text-xs text-slate-500">{formatRange(event.startsAt, event.endsAt)}</p>
                  </div>
                  <div className="text-sm">
                    <p className="text-xs text-slate-500">Created by</p>
                    <p className="truncate">{event.creator?.name || '—'}{event.creator?.role === 'super_admin' && <span className="text-slate-400"> (super admin)</span>}</p>
                  </div>
                  <div className="text-sm">
                    <p className="text-xs text-slate-500">Checked in</p>
                    <p className="tabular-nums"><strong>{event.checkedInCount}</strong> / {event.guestCount} guests</p>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-label={`${event.name} check-in rate`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={rate}>
                      <div className="h-full rounded-full bg-brand" style={{ width: `${rate}%` }} />
                    </div>
                  </div>
                </Link>
                <div className="text-sm md:min-w-44 md:text-right">
                  {event.googleSheet?.spreadsheetId ? (
                    <>
                      <span className="text-emerald-700">Sheet linked</span>
                      {event.googleSheet.lastSyncedAt && <span className="block text-xs text-slate-500">Synced {new Date(event.googleSheet.lastSyncedAt).toLocaleString()}</span>}
                      <a
                        href={event.googleSheet.url || `https://docs.google.com/spreadsheets/d/${event.googleSheet.spreadsheetId}/edit`}
                        target="_blank"
                        rel="noreferrer"
                        className="block text-xs font-semibold text-brand hover:underline"
                      >
                        Open sheet ↗
                      </a>
                    </>
                  ) : (
                    <Link href={`/events/${event.id}`} className="text-slate-500 hover:text-brand">No sheet · link one</Link>
                  )}
                  {confirmDeleteId === event.id ? (
                    <div className="mt-2 rounded-lg bg-rose-50 p-2 text-left text-xs text-rose-800 md:text-right" role="alert">
                      <p>Delete “{event.name}” with {event.guestCount} guest{event.guestCount === 1 ? '' : 's'} and all scans? This cannot be undone.</p>
                      <div className="mt-1.5 flex gap-2 md:justify-end">
                        <button type="button" className="button-danger px-2 py-1 text-xs" onClick={() => deleteEvent(event)} disabled={deletingId === event.id}>
                          {deletingId === event.id ? 'Deleting…' : 'Yes, delete'}
                        </button>
                        <button type="button" className="button-secondary px-2 py-1 text-xs" onClick={() => setConfirmDeleteId('')} disabled={deletingId === event.id}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="mt-1 block text-xs font-semibold text-rose-600 hover:underline md:ml-auto"
                      onClick={() => setConfirmDeleteId(event.id)}
                      aria-label={`Delete event ${event.name}`}
                    >
                      Delete event
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
