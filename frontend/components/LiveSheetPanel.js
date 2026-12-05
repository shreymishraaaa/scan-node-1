'use client';

import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/api';
import { SheetCharts } from './SheetCharts';

// The backend shares one upstream read across viewers and rate-limits it, so 1s polling is safe.
const POLL_MS = 1000;

export function LiveSheetPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    let inFlight = false;

    const load = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const result = await api('/sheet-live');
        if (active) {
          setData(result);
          setError('');
        }
      } catch (caught) {
        if (active) setError(caught.message);
      } finally {
        inFlight = false;
      }
    };

    load();
    const timer = setInterval(load, POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, []);

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!data?.rows || !term) return data?.rows || [];
    return data.rows.filter((row) => Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(term)));
  }, [data, search]);

  if (data && !data.configured) {
    return (
      <section className="card">
        <h2 className="font-semibold">Live sheet</h2>
        <p className="mt-2 text-sm text-slate-500">Set <code>ZOHO_LIVE_SHEET_URL</code> (Zoho Sheet), <code>GOOGLE_LIVE_SHEET_ID</code> (Google Sheet) or <code>N8N_SHEET_DATA_URL</code> in <code>backend/.env</code> to show live sheet data.</p>
      </section>
    );
  }

  return (
    <section className="card">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            {data?.source === 'zoho' ? 'Live Zoho Sheet' : 'Live Google Sheet'}
            <span className={`inline-block h-2 w-2 rounded-full ${error ? 'bg-rose-500' : 'animate-pulse bg-emerald-500'}`} aria-hidden="true" />
          </h2>
          <p className="text-xs text-slate-500">
            {{ google: 'Via Google service account', zoho: 'Via Zoho Sheet API', n8n: 'Via n8n' }[data?.source] || 'Via n8n'} · refreshes every {POLL_MS / 1000}s
            {data?.fetchedAt && ` · updated ${new Date(data.fetchedAt).toLocaleTimeString()}`}
            {data?.rows && ` · ${data.rows.length} rows`}
          </p>
        </div>
        {data?.rows?.length > 0 && (
          <input
            className="input max-w-64"
            type="search"
            placeholder="Search rows…"
            aria-label="Search sheet rows"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
      </div>

      {error && <p className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{error}</p>}
      {!data && !error && <p className="mt-4 text-sm text-slate-500">Loading sheet…</p>}

      {data?.rows?.length > 0 && <SheetCharts rows={data.rows} columns={data.columns} />}

      {data?.rows && (data.rows.length === 0 ? (
        <p className="mt-4 text-sm text-slate-500">The sheet has no rows yet.</p>
      ) : (
        <div className="mt-4 max-h-[28rem] overflow-auto rounded-xl border border-slate-200">
          <table className="min-w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500">
              <tr>{data.columns.map((column) => <th key={column} className="whitespace-nowrap px-3 py-2 font-medium">{column}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row, index) => (
                <tr key={index} className="hover:bg-slate-50">
                  {data.columns.map((column) => <td key={column} className="whitespace-nowrap px-3 py-2">{String(row[column] ?? '')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length === 0 && <p className="p-3 text-sm text-slate-500">No rows match “{search}”.</p>}
        </div>
      ))}
    </section>
  );
}
