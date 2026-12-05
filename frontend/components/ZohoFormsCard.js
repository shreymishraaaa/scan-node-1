'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, jsonBody } from '../lib/api';
import { SheetCharts } from './SheetCharts';

// New Zoho Forms entries arrive by webhook, so a 10s refresh shows them almost live.
const REFRESH_MS = 10_000;

export function ZohoFormsCard({ event, onGuestsChanged }) {
  const eventId = event.id;
  const fileRef = useRef(null);
  const [status, setStatus] = useState(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [copied, setCopied] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [search, setSearch] = useState('');
  const [reportUrl, setReportUrl] = useState(event.zohoFormsReportUrl || '');
  const [savedReportUrl, setSavedReportUrl] = useState(event.zohoFormsReportUrl || '');
  const [creatorReportUrl, setCreatorReportUrl] = useState(event.zohoCreatorReportUrl || '');
  const [savedCreatorReportUrl, setSavedCreatorReportUrl] = useState(event.zohoCreatorReportUrl || '');
  const lastCount = useRef(null);
  // Kept in a ref so a new callback from the page (e.g. on guest search) doesn't restart polling.
  const guestsChanged = useRef(onGuestsChanged);
  useEffect(() => { guestsChanged.current = onGuestsChanged; }, [onGuestsChanged]);
  useEffect(() => {
    setReportUrl(event.zohoFormsReportUrl || '');
    setSavedReportUrl(event.zohoFormsReportUrl || '');
    setCreatorReportUrl(event.zohoCreatorReportUrl || '');
    setSavedCreatorReportUrl(event.zohoCreatorReportUrl || '');
  }, [event.id, event.zohoFormsReportUrl, event.zohoCreatorReportUrl]);

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextData] = await Promise.all([
        api(`/events/${eventId}/zoho-forms`),
        api(`/events/${eventId}/zoho-forms/entries`),
      ]);
      setStatus(nextStatus);
      setData(nextData);
      setError('');
      // New entries may have created guests: let the page refresh its guest list.
      if (lastCount.current !== null && nextStatus.entryCount !== lastCount.current) guestsChanged.current?.();
      lastCount.current = nextStatus.entryCount;
    } catch (caught) {
      setError(caught.message);
    }
  }, [eventId]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (status && status.entryCount === 0) setShowSetup(true);
  }, [status]);

  // Arriving from "create event" with a Zoho Forms link: open setup and scroll to this card.
  const sectionRef = useRef(null);
  useEffect(() => {
    if (window.location.hash === '#zoho-forms' || new URLSearchParams(window.location.search).get('setup') === 'zoho-forms') {
      setShowSetup(true);
      setTimeout(() => sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
    }
  }, []);

  async function copyUrl() {
    try {
      await navigator.clipboard.writeText(status.webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch { /* clipboard blocked */ }
  }

  async function uploadCsv(event) {
    event.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return setError('Choose the CSV file exported from Zoho Forms.');
    const body = new FormData();
    body.append('file', file);
    setBusy('upload');
    setError('');
    setNotice('');
    try {
      const result = await api(`/events/${eventId}/zoho-forms/import`, { method: 'POST', body });
      setNotice(
        `Imported ${result.entries} entr${result.entries === 1 ? 'y' : 'ies'}. `
        + `${result.guestsImported} new guest${result.guestsImported === 1 ? '' : 's'} added`
        + (result.guestsAlreadyExisting ? `, ${result.guestsAlreadyExisting} already on the list` : '')
        + (result.withoutNameOrEmail ? `; ${result.withoutNameOrEmail} without a valid name/email (kept for analytics only).` : '.')
      );
      if (fileRef.current) fileRef.current.value = '';
      await load();
      guestsChanged.current?.();
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy('');
    }
  }

  async function saveReportUrl(submitEvent, provider) {
    submitEvent.preventDefault();
    const isCreator = provider === 'creator';
    const field = isCreator ? 'zohoCreatorReportUrl' : 'zohoFormsReportUrl';
    const value = (isCreator ? creatorReportUrl : reportUrl).trim();
    setBusy('report');
    setError('');
    setNotice('');
    try {
      const result = await api(`/events/${eventId}`, {
        method: 'PATCH',
        body: jsonBody({ [field]: value || null }),
      });
      const savedUrl = result.event[field] || '';
      if (isCreator) {
        setCreatorReportUrl(savedUrl);
        setSavedCreatorReportUrl(savedUrl);
      } else {
        setReportUrl(savedUrl);
        setSavedReportUrl(savedUrl);
      }
      setNotice(savedUrl ? 'Zoho report linked.' : 'Zoho report link removed.');
      await guestsChanged.current?.();
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy('');
    }
  }

  async function clearAll() {
    if (!window.confirm('Remove all stored Zoho Forms entries for this event? Guests already added stay on the guest list.')) return;
    setBusy('clear');
    try {
      const result = await api(`/events/${eventId}/zoho-forms/entries`, { method: 'DELETE' });
      setNotice(`Removed ${result.deleted} entries.`);
      await load();
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy('');
    }
  }

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!data?.rows || !term) return data?.rows || [];
    return data.rows.filter((row) => Object.values(row).some((value) => String(value ?? '').toLowerCase().includes(term)));
  }, [data, search]);

  const isLocalUrl = status?.webhookUrl && /\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)[:/]/.test(status.webhookUrl);

  return (
    <section id="zoho-forms" ref={sectionRef} className="card scroll-mt-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-semibold">
            Zoho Forms & Reports
            {status?.entryCount > 0 && <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />}
          </h2>
          <p className="mt-1 text-sm text-slate-500">
            New form submissions arrive instantly by webhook. Entries with a name and email are added as guests automatically.
          </p>
          {status && (
            <p className="mt-1 text-xs text-slate-500">
              {status.entryCount} entr{status.entryCount === 1 ? 'y' : 'ies'}
              {status.lastReceivedAt && ` · last received ${new Date(status.lastReceivedAt).toLocaleString()}`}
              {` · refreshes every ${REFRESH_MS / 1000}s`}
            </p>
          )}
        </div>
        <button type="button" className="text-sm font-semibold text-brand hover:underline" onClick={() => setShowSetup((value) => !value)}>
          {showSetup ? 'Hide setup' : 'Setup / import'}
        </button>
      </div>

      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700" role="alert">{error}</p>}
      {notice && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice}</p>}

      <form onSubmit={(submitEvent) => saveReportUrl(submitEvent, 'forms')} className="space-y-3 rounded-xl border border-slate-200 p-4 text-sm">
        <div>
          <label className="label" htmlFor="zoho-report-url">Public Zoho Forms registration report link</label>
          <input
            id="zoho-report-url"
            className="input"
            type="url"
            inputMode="url"
            placeholder="https://forms.zohopublic.com/…/report/…/reportperma/…"
            value={reportUrl}
            onChange={(inputEvent) => setReportUrl(inputEvent.target.value)}
          />
        </div>
        <button className="button text-sm" disabled={Boolean(busy) || reportUrl.trim() === savedReportUrl}>
          {busy === 'report' ? 'Saving…' : 'Save report link'}
        </button>
      </form>

      <form onSubmit={(submitEvent) => saveReportUrl(submitEvent, 'creator')} className="space-y-3 rounded-xl border border-slate-200 p-4 text-sm">
        <div>
          <label className="label" htmlFor="zoho-creator-report-url">Public Zoho Creator check-in report link</label>
          <input
            id="zoho-creator-report-url"
            className="input"
            type="url"
            inputMode="url"
            placeholder="https://creatorapp.zohopublic.com/…/report-perma/…"
            value={creatorReportUrl}
            onChange={(inputEvent) => setCreatorReportUrl(inputEvent.target.value)}
          />
        </div>
        <button className="button text-sm" disabled={Boolean(busy) || creatorReportUrl.trim() === savedCreatorReportUrl}>
          {busy === 'report' ? 'Saving…' : 'Save report link'}
        </button>
      </form>

      <p className="text-xs text-slate-500">
        Embedded reports are read-only and do not import rows into ScanNode. Use CSV import or webhooks to add attendees.
      </p>

      {[
        { url: savedReportUrl, title: 'Zoho Forms registration report', embeddable: true },
        // Zoho Creator sends X-Frame-Options: DENY on public reports, so a frame would always be blank.
        { url: savedCreatorReportUrl, title: 'Zoho Creator check-in report', embeddable: false },
      ].filter((report) => report.url).map((report) => (
        <div key={report.title} className="overflow-hidden rounded-xl border border-slate-200">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 text-sm">
            <h3 className="font-semibold">{report.title}</h3>
            <a href={report.url} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline">
              Open report in new tab ↗
            </a>
          </div>
          {report.embeddable ? (
            <>
              <iframe
                title={report.title}
                src={report.url}
                className="h-[42rem] w-full bg-white"
                loading="lazy"
                sandbox="allow-forms allow-scripts allow-same-origin allow-popups"
              />
              <p className="border-t border-slate-200 p-3 text-xs text-slate-500">
                If the report is blank here, Zoho may restrict embedding for this report. Use “Open report in new tab”.
              </p>
            </>
          ) : (
            <p className="p-4 text-sm text-slate-600">
              Zoho does not allow this report to be shown inside other websites. Use “Open report in new tab” to view it;
              its data is still read into the leadership analytics below.
            </p>
          )}
        </div>
      ))}

      {showSetup && status && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2 rounded-xl border border-slate-200 p-4 text-sm">
            <p className="font-semibold text-ink">1. Live entries (webhook)</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-slate-100 px-2 py-1 text-xs text-ink" title={status.webhookUrl}>{status.webhookUrl}</code>
              <button type="button" onClick={copyUrl} className="shrink-0 font-semibold text-brand hover:underline">{copied ? 'Copied' : 'Copy'}</button>
            </div>
            <ol className="list-decimal space-y-1 pl-5 text-slate-600">
              <li>In Zoho Forms open your form → <strong>Integrations</strong> → <strong>Webhooks</strong>.</li>
              <li>Paste this URL, method <strong>POST</strong>, payload <strong>JSON</strong> (or form parameters) with all fields.</li>
              <li>Save. Each new submission appears here within seconds.</li>
            </ol>
            {isLocalUrl && (
              <p className="rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
                This URL points to <code>localhost</code>, which Zoho cannot reach. Use the deployed backend (set <code>PUBLIC_API_URL</code>) or a tunnel such as ngrok.
              </p>
            )}
            <p className="text-xs text-slate-500">Keep this URL private: anyone with it can add entries to this event.</p>
          </div>

          <form onSubmit={uploadCsv} className="space-y-2 rounded-xl border border-slate-200 p-4 text-sm">
            <p className="font-semibold text-ink">2. Existing entries (CSV export)</p>
            <p className="text-slate-600">
              In Zoho Forms open the report → <strong>Download</strong> / <strong>Export</strong> → CSV, then upload it here. Re-uploading is safe: entries are matched by entry ID or email.
            </p>
            <input ref={fileRef} className="block max-w-full text-sm" type="file" accept=".csv,text/csv" />
            <div className="flex flex-wrap gap-2">
              <button className="button text-sm" disabled={Boolean(busy)}>{busy === 'upload' ? 'Importing…' : 'Import CSV'}</button>
              {status.entryCount > 0 && (
                <button type="button" className="button-secondary text-sm" onClick={clearAll} disabled={Boolean(busy)}>
                  {busy === 'clear' ? 'Removing…' : 'Remove all entries'}
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {data?.rows?.length > 0 && (
        <>
          <SheetCharts rows={data.rows} columns={data.columns} />
          <div className="flex justify-end">
            <input
              className="input max-w-64"
              type="search"
              placeholder="Search entries…"
              aria-label="Search Zoho Forms entries"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          <div className="max-h-[28rem] overflow-auto rounded-xl border border-slate-200">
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
            {rows.length === 0 && <p className="p-3 text-sm text-slate-500">No entries match “{search}”.</p>}
          </div>
        </>
      )}
    </section>
  );
}
