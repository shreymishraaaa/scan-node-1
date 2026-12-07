'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, jsonBody } from '../lib/api';

/** The three inputs of the leadership dashboard: Zoho registration link, Zoho check-in link, .xlsx file. */
export function DataSourcesPanel({ event, onChanged }) {
  const eventId = event.id;
  const fileRef = useRef(null);
  const [registrationUrl, setRegistrationUrl] = useState(event.zohoFormsReportUrl || '');
  const [checkInUrl, setCheckInUrl] = useState(event.zohoCreatorReportUrl || '');
  const [fileName, setFileName] = useState('');
  const [uploadedRows, setUploadedRows] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    setRegistrationUrl(event.zohoFormsReportUrl || '');
    setCheckInUrl(event.zohoCreatorReportUrl || '');
  }, [event.id, event.zohoFormsReportUrl, event.zohoCreatorReportUrl]);

  const loadCount = useCallback(async () => {
    try {
      const status = await api(`/events/${eventId}/zoho-forms`);
      setUploadedRows(status.entryCount);
      return status.entryCount;
    } catch {
      return null;
    }
  }, [eventId]);
  useEffect(() => { loadCount(); }, [loadCount]);

  async function run(key, task) {
    setBusy(key);
    setError('');
    setNotice('');
    try {
      setNotice(await task());
      onChanged?.({ uploadedRows: await loadCount() });
    } catch (caught) {
      setError(caught.message);
    } finally {
      setBusy('');
    }
  }

  const saveLink = (field, value) => run(field, async () => {
    const result = await api(`/events/${eventId}`, { method: 'PATCH', body: jsonBody({ [field]: value.trim() || null }) });
    return result.event[field] ? 'Link saved. The dashboard is updating.' : 'Link removed.';
  });

  const upload = (submitEvent) => {
    submitEvent.preventDefault();
    const file = fileRef.current?.files?.[0];
    if (!file) return setError('Choose an .xlsx file first.');
    if (!/\.xlsx$/i.test(file.name)) return setError('Only .xlsx files can be imported here.');
    return run('upload', async () => {
      const body = new FormData();
      body.append('file', file);
      const result = await api(`/events/${eventId}/zoho-forms/import`, { method: 'POST', body });
      if (fileRef.current) fileRef.current.value = '';
      setFileName('');
      return `Imported ${result.entries} row${result.entries === 1 ? '' : 's'} from ${file.name}; ${result.guestsImported} new guest${result.guestsImported === 1 ? '' : 's'} added`
        + (result.guestsCheckedIn ? `; ${result.guestsCheckedIn} guest${result.guestsCheckedIn === 1 ? '' : 's'} marked as checked in.` : '.');
    });
  };

  const removeUploads = () => {
    if (!window.confirm('Remove all rows imported from .xlsx files for this event? Guests already added stay on the guest list.')) return;
    run('clear', async () => {
      const result = await api(`/events/${eventId}/zoho-forms/entries`, { method: 'DELETE' });
      return `Removed ${result.deleted} imported rows.`;
    });
  };

  const linkForm = ({ step, title, field, value, setValue, saved, placeholder }) => (
    <form
      onSubmit={(submitEvent) => { submitEvent.preventDefault(); saveLink(field, value); }}
      className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm"
    >
      <p className="font-semibold text-ink"><span className="text-brand">{step}.</span> {title}</p>
      <input
        className="input py-2 text-sm"
        type="url"
        inputMode="url"
        aria-label={title}
        placeholder={placeholder}
        value={value}
        onChange={(inputEvent) => setValue(inputEvent.target.value)}
      />
      <div className="mt-auto flex items-center justify-between gap-2">
        <span className={`text-xs ${saved ? 'text-emerald-700' : 'text-slate-500'}`}>{saved ? '● Connected' : 'Not connected'}</span>
        <button className="button px-3 py-2 text-sm" disabled={Boolean(busy) || value.trim() === (saved || '')}>
          {busy === field ? 'Saving…' : 'Save link'}
        </button>
      </div>
    </form>
  );

  return (
    <section className="card space-y-3">
      <div>
        <h2 className="text-lg font-semibold text-ink">Data sources</h2>
        <p className="text-sm text-slate-500">Add any of these three. The dashboard below analyses them together and removes duplicates.</p>
      </div>
      {error && <p className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700" role="alert">{error}</p>}
      {notice && <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800" role="status">{notice}</p>}
      <div className="grid gap-3 lg:grid-cols-3">
        {linkForm({
          step: 1, title: 'Zoho registration link', field: 'zohoFormsReportUrl',
          value: registrationUrl, setValue: setRegistrationUrl, saved: event.zohoFormsReportUrl,
          placeholder: 'https://forms.zohopublic.com/…/reportperma/…',
        })}
        {linkForm({
          step: 2, title: 'Zoho check-in link', field: 'zohoCreatorReportUrl',
          value: checkInUrl, setValue: setCheckInUrl, saved: event.zohoCreatorReportUrl,
          placeholder: 'https://creatorapp.zohopublic.com/…/report-perma/…',
        })}
        <form onSubmit={upload} className="flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          <p className="font-semibold text-ink"><span className="text-brand">3.</span> Excel file (.xlsx)</p>
          <input
            ref={fileRef}
            className="block max-w-full text-sm"
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            aria-label="Excel file (.xlsx)"
            onChange={(inputEvent) => setFileName(inputEvent.target.files?.[0]?.name || '')}
          />
          <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-500">
              {uploadedRows ? `${uploadedRows.toLocaleString('en-IN')} rows imported` : 'No file imported'}
              {uploadedRows > 0 && (
                <> · <button type="button" className="text-rose-700 hover:underline" onClick={removeUploads} disabled={Boolean(busy)}>{busy === 'clear' ? 'Removing…' : 'Remove'}</button></>
              )}
            </span>
            <button className="button px-3 py-2 text-sm" disabled={Boolean(busy) || !fileName}>
              {busy === 'upload' ? 'Importing…' : 'Import .xlsx'}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
