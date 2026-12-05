'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, jsonBody } from '../lib/api';

const emptyForm = { name: '', venue: '', startsAt: '', endsAt: '' };
const SHEET_URL_PATTERN = /docs\.google\.com\/spreadsheets\/d\/[A-Za-z0-9-_]{10,}|sheet\.zoho\.[a-z.]+\/sheet\/(open|ownerview|editor)\/[A-Za-z0-9-_]{10,}|^[A-Za-z0-9-_]{25,}$/i;
const isZohoLink = (value) => /sheet\.zoho\./i.test(value);

function isZohoFormsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && /^(forms\.zoho(public)?\.[a-z.]+|zfrmz\.[a-z.]+)$/i.test(url.hostname)
      && url.pathname !== '/';
  } catch {
    return false;
  }
}

function isZohoCreatorReportUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:'
      && /^(creatorapp\.zoho(public)?|creator\.zoho)\.[a-z]{2,3}(?:\.[a-z]{2,3})?$/i.test(url.hostname)
      && url.pathname !== '/';
  } catch {
    return false;
  }
}

function SheetLinkField({ value, onChange, sheet, setSheet, importTab, setImportTab, importNow, setImportNow }) {
  const [serviceEmail, setServiceEmail] = useState('');
  const [copied, setCopied] = useState(false);
  const requestId = useRef(0);

  useEffect(() => {
    api('/events/google-sheets/status').then((data) => setServiceEmail(data.serviceAccountEmail || '')).catch(() => {});
  }, []);

  // Check access automatically shortly after a link is pasted or typed.
  useEffect(() => {
    const input = value.trim();
    if (!input) { setSheet({ state: 'idle' }); return undefined; }
    if (isZohoFormsUrl(input)) { setSheet({ state: 'zohoForms' }); return undefined; }
    if (isZohoCreatorReportUrl(input)) { setSheet({ state: 'zohoCreator' }); return undefined; }
    if (!SHEET_URL_PATTERN.test(input)) { setSheet({ state: 'error', error: 'Paste a Google Sheets link, a Zoho Sheet link, or a public Zoho Forms/Creator report link.' }); return undefined; }
    const id = ++requestId.current;
    setSheet({ state: 'checking' });
    const timer = setTimeout(async () => {
      try {
        const info = await api('/events/google-sheets/check', { method: 'POST', body: jsonBody({ sheetUrlOrId: input }) });
        if (id !== requestId.current) return;
        setSheet({ state: 'ok', info });
        setImportTab(info.tabs[0] || '');
      } catch (caught) {
        if (id === requestId.current) setSheet({ state: 'error', error: caught.message });
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [value, setSheet, setImportTab]);

  async function copyEmail() {
    try { await navigator.clipboard.writeText(serviceEmail); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked */ }
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
      <div>
        <label className="label" htmlFor="event-sheet">Google Sheet, Zoho Sheet, or Zoho Forms/Creator report link <span className="font-normal text-slate-400">(optional)</span></label>
        <input
          id="event-sheet"
          className="input"
          type="url"
          inputMode="url"
          placeholder="Sheet link or public Zoho Forms/Creator report permalink"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </div>

      {serviceEmail && !isZohoLink(value) && !['zohoForms', 'zohoCreator'].includes(sheet.state) && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
          <span>Share the sheet as <strong>Editor</strong> with</span>
          <code className="break-all rounded bg-slate-100 px-1.5 py-0.5 text-ink">{serviceEmail}</code>
          <button type="button" onClick={copyEmail} className="font-semibold text-brand hover:underline">{copied ? 'Copied' : 'Copy'}</button>
        </div>
      )}

      {sheet.state === 'zohoForms' && (
        <div className="space-y-1 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900" role="status">
          <p>✓ <strong>Zoho Forms link detected.</strong></p>
          <p>
            After you create the event, its page opens with a <strong>webhook URL</strong> to paste into Zoho Forms → Integrations → Webhooks,
            so every new registration arrives automatically and becomes a guest. Existing entries can be added by uploading the form&apos;s CSV export there.
          </p>
        </div>
      )}

      {sheet.state === 'zohoCreator' && (
        <div className="space-y-1 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900" role="status">
          <p>✓ <strong>Zoho Creator report link detected.</strong></p>
          <p>This public report will be saved on the event and embedded on its page. To import records into ScanNode, use the event&apos;s CSV import.</p>
        </div>
      )}

      {sheet.state === 'checking' && <p className="text-sm text-slate-500" role="status">Checking access to the sheet…</p>}

      {sheet.state === 'error' && (
        <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700" role="alert">{sheet.error}</p>
      )}

      {sheet.state === 'ok' && (
        <div className="space-y-3 rounded-lg bg-emerald-50 p-3 text-sm" role="status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-emerald-800">✓ Connected to <strong>{sheet.info.title}</strong></p>
            <a href={sheet.info.url} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline">Open sheet ↗</a>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
            <div>
              <label className="label" htmlFor="event-sheet-tab">Guest tab</label>
              <select id="event-sheet-tab" className="input" value={importTab} onChange={(event) => setImportTab(event.target.value)}>
                {sheet.info.tabs.map((tab) => <option key={tab} value={tab}>{tab}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 pb-2 text-slate-700">
              <input type="checkbox" checked={importNow} onChange={(event) => setImportNow(event.target.checked)} />
              Import guests now (needs <code>name</code> and <code>email</code> columns)
            </label>
          </div>
        </div>
      )}
    </div>
  );
}

export function CreateEventForm({ onCreated, onCancel, title = 'Create event', className = 'card', withSheet = true }) {
  const router = useRouter();
  const [form, setForm] = useState(emptyForm);
  const [sheetLink, setSheetLink] = useState('');
  const [sheet, setSheet] = useState({ state: 'idle' });
  const [importTab, setImportTab] = useState('');
  const [importNow, setImportNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const update = (field) => (event) => setForm({ ...form, [field]: event.target.value });

  async function submit(event) {
    event.preventDefault();
    setError('');
    setNotice('');
    if (form.startsAt && form.endsAt && new Date(form.endsAt) <= new Date(form.startsAt)) {
      setError('End time must be after the start time.');
      return;
    }
    const useZohoForms = withSheet && sheet.state === 'zohoForms';
    const useZohoCreator = withSheet && sheet.state === 'zohoCreator';
    const useZohoReport = useZohoForms || useZohoCreator;
    const linkSheet = withSheet && sheetLink.trim() && !useZohoReport;
    if (linkSheet && sheet.state !== 'ok') {
      setError(sheet.state === 'checking'
        ? 'Still checking the Google Sheet — try again in a moment.'
        : 'Fix the Google Sheet link (or clear it) before creating the event.');
      return;
    }

    setBusy(true);
    let created = null;
    try {
      const data = await api('/events', {
        method: 'POST',
        body: jsonBody({
          ...form,
          startsAt: new Date(form.startsAt).toISOString(),
          endsAt: new Date(form.endsAt).toISOString(),
          ...(useZohoForms ? { zohoFormsReportUrl: sheetLink.trim() } : {}),
          ...(useZohoCreator ? { zohoCreatorReportUrl: sheetLink.trim() } : {}),
        }),
      });
      created = data?.event;

      if (useZohoReport && created?.id) {
        router.push(`/events/${created.id}?setup=zoho-forms#zoho-forms`);
        return;
      }

      let summary = '';
      if (linkSheet && created?.id) {
        await api(`/events/${created.id}/google-sheet`, {
          method: 'PUT',
          body: jsonBody({ sheetUrlOrId: sheet.info.spreadsheetId, ...(importTab ? { importTab } : {}) }),
        });
        summary = `Linked to “${sheet.info.title}”.`;
        if (importNow) {
          const result = await api(`/events/${created.id}/google-sheet/import`, {
            method: 'POST',
            body: jsonBody(importTab ? { tabName: importTab } : {}),
          });
          summary += ` Imported ${result.imported} guest${result.imported === 1 ? '' : 's'}`
            + (result.rejectedCount ? `, ${result.rejectedCount} row${result.rejectedCount === 1 ? '' : 's'} skipped (missing/invalid name or email).` : '.');
        }
      }

      setForm(emptyForm);
      setSheetLink('');
      setSheet({ state: 'idle' });
      setNotice(summary ? `Event created. ${summary}` : 'Event created.');
      onCreated?.(created, summary);
    } catch (caught) {
      if (created) {
        // The event exists; only the sheet step failed. Hand it back so it is shown, and explain.
        setForm(emptyForm);
        setSheetLink('');
        setSheet({ state: 'idle' });
        setError(`Event created, but the Google Sheet step failed: ${caught.message} Open the event to retry.`);
        onCreated?.(created, `Event created, but the Google Sheet step failed: ${caught.message} Open the event to retry.`);
      } else {
        setError(caught.message);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className={`${className} space-y-4`}>
      <h2 className="font-semibold">{title}</h2>
      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700" role="alert">{error}</p>}
      {notice && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <div><label className="label" htmlFor="event-name">Name</label><input id="event-name" className="input" required value={form.name} onChange={update('name')} /></div>
        <div><label className="label" htmlFor="event-venue">Venue</label><input id="event-venue" className="input" required value={form.venue} onChange={update('venue')} /></div>
        <div><label className="label" htmlFor="event-starts">Starts at</label><input id="event-starts" className="input" type="datetime-local" required value={form.startsAt} onChange={update('startsAt')} /></div>
        <div><label className="label" htmlFor="event-ends">Ends at</label><input id="event-ends" className="input" type="datetime-local" required min={form.startsAt || undefined} value={form.endsAt} onChange={update('endsAt')} /></div>
      </div>
      {withSheet && (
        <SheetLinkField
          value={sheetLink}
          onChange={setSheetLink}
          sheet={sheet}
          setSheet={setSheet}
          importTab={importTab}
          setImportTab={setImportTab}
          importNow={importNow}
          setImportNow={setImportNow}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <button className="button" disabled={busy || sheet.state === 'checking'}>
          {busy ? (sheetLink.trim() ? 'Creating & linking sheet…' : 'Creating…') : 'Create event'}
        </button>
        {onCancel && <button type="button" className="button-secondary" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
    </form>
  );
}
