'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Empty, ErrorState, Loading } from './States';

export function EventSheetOverview() {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const data = await api('/events');
      setEvents(data.events);
    } catch (caught) {
      setError(caught.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (error && !events) return <ErrorState error={error} retry={load} />;
  if (!events) return <Loading label="Loading event spreadsheets…" />;

  return (
    <section className="card">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">Guest spreadsheets</h2>
          <p className="mt-1 text-sm text-slate-500">Manage guest imports and check-in sync for each event.</p>
        </div>
        <Link href="/events" className="text-sm font-semibold text-brand hover:underline">Manage events</Link>
      </div>
      {events.length ? (
        <ul className="mt-3 divide-y">
          {events.map((event) => (
            <li key={event.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div>
                <Link href={`/events/${event.id}`} className="font-medium text-ink hover:text-brand">
                  {event.name}
                </Link>
                <p className="text-sm text-slate-500">{event.venue}</p>
              </div>
              <div className="flex items-center gap-3 text-sm">
                {event.googleSheet?.spreadsheetId ? (
                  <>
                    <span className="text-emerald-700">
                      Sheet linked
                      {event.googleSheet.lastSyncedAt && (
                        <span className="block text-xs text-slate-500">
                          Synced {new Date(event.googleSheet.lastSyncedAt).toLocaleString()}
                        </span>
                      )}
                    </span>
                    <a
                      href={event.googleSheet.url || `https://docs.google.com/spreadsheets/d/${event.googleSheet.spreadsheetId}/edit`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold text-brand hover:underline"
                    >
                      Open sheet
                    </a>
                  </>
                ) : (
                  <Link href={`/events/${event.id}`} className="text-slate-500 hover:text-brand">
                    Link a sheet
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      ) : <Empty>Create an event before linking a guest spreadsheet.</Empty>}
    </section>
  );
}
