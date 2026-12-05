'use client';

import { useEffect, useState } from 'react';
import { api, jsonBody } from '../lib/api';

export function GoogleSheetCard({ event, onRefresh, onNotice, onError }) {
  const [status, setStatus] = useState(null);
  const [sheetUrlOrId, setSheetUrlOrId] = useState(event.googleSheet?.spreadsheetId || '');
  const [importTab, setImportTab] = useState(event.googleSheet?.importTab || '');
  const [syncTab, setSyncTab] = useState(event.googleSheet?.syncTab || '');
  const [busyAction, setBusyAction] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setSheetUrlOrId(event.googleSheet?.spreadsheetId || '');
    setImportTab(event.googleSheet?.importTab || '');
    setSyncTab(event.googleSheet?.syncTab || '');
  }, [event.googleSheet]);

  useEffect(() => {
    let active = true;
    api('/events/google-sheets/status')
      .then((data) => { if (active) setStatus(data); })
      .catch(() => { if (active) setStatus({ configured: false, serviceAccountEmail: null }); });
    return () => { active = false; };
  }, []);

  async function copyServiceEmail() {
    if (!status?.serviceAccountEmail) return;
    try {
      await navigator.clipboard.writeText(status.serviceAccountEmail);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  }

  async function handleSaveLink(e) {
    e.preventDefault();
    if (!sheetUrlOrId.trim()) return onError('Enter a Google Sheet URL or spreadsheet ID.');
    setBusyAction('save');
    onError('');
    onNotice('');
    try {
      await api(`/events/${event.id}/google-sheet`, {
        method: 'PUT',
        body: jsonBody({
          sheetUrlOrId: sheetUrlOrId.trim(),
          ...(importTab.trim() ? { importTab: importTab.trim() } : {}),
          ...(syncTab.trim() ? { syncTab: syncTab.trim() } : {}),
        }),
      });
      onNotice('Google Sheet linked to this event.');
      await onRefresh();
    } catch (caught) {
      onError(caught.message);
    } finally {
      setBusyAction('');
    }
  }

  async function handleImport() {
    setBusyAction('import');
    onError('');
    onNotice('');
    try {
      const payload = {};
      if (sheetUrlOrId.trim()) payload.sheetUrlOrId = sheetUrlOrId.trim();
      if (importTab.trim()) payload.tabName = importTab.trim();
      const result = await api(`/events/${event.id}/google-sheet/import`, {
        method: 'POST',
        body: jsonBody(payload),
      });
      onNotice(
        `Sheet "${result.tabName}": imported ${result.imported}; already existed ${result.alreadyExisting}; rejected ${result.rejectedCount}.`
      );
      if (result.rejectedCount) {
        onError(result.rejected.map((row) => `Row ${row.row}: ${row.reason}`).join(' · '));
      }
      await onRefresh();
    } catch (caught) {
      onError(caught.message);
    } finally {
      setBusyAction('');
    }
  }

  async function handleSync() {
    setBusyAction('sync');
    onError('');
    onNotice('');
    try {
      const payload = {};
      if (sheetUrlOrId.trim()) payload.sheetUrlOrId = sheetUrlOrId.trim();
      if (syncTab.trim()) payload.tabName = syncTab.trim();
      const result = await api(`/events/${event.id}/google-sheet/sync`, {
        method: 'POST',
        body: jsonBody(payload),
      });
      onNotice(
        `Synced ${result.syncedGuests} guests (${result.checkedInCount} checked in) to tab "${result.tabName}".`
      );
      await onRefresh();
    } catch (caught) {
      onError(caught.message);
    } finally {
      setBusyAction('');
    }
  }

  async function handleUnlink() {
    setBusyAction('unlink');
    onError('');
    onNotice('');
    try {
      await api(`/events/${event.id}/google-sheet`, { method: 'DELETE' });
      setSheetUrlOrId('');
      setImportTab('');
      setSyncTab('');
      onNotice('Google Sheet unlinked from this event.');
      await onRefresh();
    } catch (caught) {
      onError(caught.message);
    } finally {
      setBusyAction('');
    }
  }

  const busy = Boolean(busyAction);
  const canRunSheetOps = Boolean(sheetUrlOrId.trim() || event.googleSheet?.spreadsheetId);
  const isZoho = /sheet\.zoho\.|^zoho:/i.test(sheetUrlOrId.trim()) || (!sheetUrlOrId.trim() && event.googleSheet?.provider === 'zoho');
  const providerReady = isZoho ? Boolean(status?.zoho?.configured) : Boolean(status?.configured);

  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Google / Zoho Sheet sync</h2>
          <p className="mt-1 text-sm text-slate-500">
            Import guests from a sheet with <code>name</code> and <code>email</code> columns. For Google Sheets, volunteer scans are automatically appended to the <code>ScanNode Scan Log</code> tab. Zoho Sheet links are read-only (import + live analytics).
          </p>
        </div>
        {event.googleSheet?.spreadsheetId && (
          <a
            href={event.googleSheet.url || `https://docs.google.com/spreadsheets/d/${event.googleSheet.spreadsheetId}/edit`}
            target="_blank"
            rel="noreferrer"
            className="text-sm font-medium text-brand hover:underline"
          >
            Open linked sheet
          </a>
        )}
      </div>

      {status && !isZoho && !status.configured && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Google Service Account is not configured yet. Set{' '}
          <code>GOOGLE_SERVICE_ACCOUNT_EMAIL</code> and <code>GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY</code>{' '}
          (or <code>GOOGLE_SERVICE_ACCOUNT_KEY_FILE</code>) in <code>backend/.env</code> to enable import and sync.
        </p>
      )}

      {isZoho && status && !status.zoho?.configured && (
        <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Zoho Sheet is not configured yet. Set <code>ZOHO_CLIENT_ID</code>, <code>ZOHO_CLIENT_SECRET</code>,{' '}
          <code>ZOHO_REFRESH_TOKEN</code> and <code>ZOHO_DATA_CENTER</code> in <code>backend/.env</code>.
        </p>
      )}

      {!isZoho && status?.configured && status.serviceAccountEmail && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-mist px-3 py-2 text-sm">
          <span>
            Share your sheet (Editor) with:{' '}
            <code className="break-all font-mono font-semibold text-ink">{status.serviceAccountEmail}</code>
          </span>
          <button type="button" onClick={copyServiceEmail} className="font-semibold text-brand hover:underline">
            {copied ? 'Copied' : 'Copy email'}
          </button>
        </div>
      )}

      <form onSubmit={handleSaveLink} className="space-y-3">
        <div>
          <label className="label">Google Sheet / Zoho Sheet URL</label>
          <input
            className="input text-sm"
            placeholder="https://docs.google.com/spreadsheets/d/... or https://sheet.zoho.in/sheet/open/..."
            value={sheetUrlOrId}
            onChange={(e) => setSheetUrlOrId(e.target.value)}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label">Import tab (optional)</label>
            <input
              className="input text-sm"
              placeholder="Defaults to first tab"
              value={importTab}
              onChange={(e) => setImportTab(e.target.value)}
            />
          </div>
          <div>
            <label className="label">Check-in sync tab (optional)</label>
            <input
              className="input text-sm"
              placeholder={status?.defaultSyncTab || 'ScanNode Check-ins'}
              value={syncTab}
              onChange={(e) => setSyncTab(e.target.value)}
            />
          </div>
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          <button type="submit" className="button-secondary text-sm" disabled={busy || !sheetUrlOrId.trim()}>
            {busyAction === 'save' ? 'Saving…' : 'Save link'}
          </button>
          <button
            type="button"
            className="button text-sm"
            onClick={handleImport}
            disabled={busy || !canRunSheetOps || !providerReady}
          >
            {busyAction === 'import' ? 'Importing…' : 'Import from Sheet'}
          </button>
          <button
            type="button"
            className="button text-sm"
            onClick={handleSync}
            disabled={busy || !canRunSheetOps || !providerReady || isZoho}
            title={isZoho ? 'Syncing back is only supported for Google Sheets' : undefined}
          >
            {busyAction === 'sync' ? 'Syncing…' : 'Sync check-ins to Sheet'}
          </button>
          {event.googleSheet && (
            <button
              type="button"
              className="button-danger text-sm"
              onClick={handleUnlink}
              disabled={busy}
            >
              {busyAction === 'unlink' ? 'Removing…' : 'Unlink'}
            </button>
          )}
        </div>
      </form>

      {event.googleSheet?.lastSyncedAt && (
        <p className="text-xs text-slate-500">
          Last synced: {new Date(event.googleSheet.lastSyncedAt).toLocaleString()}
        </p>
      )}
    </section>
  );
}
