'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../../lib/api';
import { formatINR, downloadText } from '../../lib/eventAnalytics';
import { analyzeLeadershipData, filterLeadershipData } from '../../lib/leadershipAnalytics';
import { COLORS, Columns, Donut, HBars, Legend, LineChart } from './Charts';

// Columns draws no legend; this wraps it with one so 2-series charts never rely on colour alone.
function LegendColumns(props) {
  return (
    <div className="space-y-3">
      <Columns {...props} />
      {props.series.length > 1 && <Legend items={props.series.map((item) => ({ label: item.label, color: item.color }))} />}
    </div>
  );
}

const REFRESH_MS = 60_000;
const number = (value) => Number(value || 0).toLocaleString('en-IN');
const percent = (value) => `${(Number(value || 0) * 100).toFixed(1)}%`;
const initialFilters = {
  organization: 'all',
  designation: 'all',
  city: 'all',
  paymentStatus: 'all',
  paymentMode: 'all',
  startDate: '',
  endDate: '',
  day: 'all',
};

function Kpi({ label, value, note }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold tabular-nums text-ink">{value}</p>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
    </div>
  );
}

function ChartCard({ title, children }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <h3 className="font-semibold text-ink">{title}</h3>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function DataTable({ title, headers, rows, empty = 'No matching records.' }) {
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  useEffect(() => setPage(1), [rows]);
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-ink">{title}</h3>
        {rows.length > pageSize && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span>{number((page - 1) * pageSize + 1)}–{number(Math.min(page * pageSize, rows.length))} of {number(rows.length)}</span>
            <button type="button" className="button-secondary px-2 py-1 text-xs" onClick={() => setPage((current) => Math.max(1, current - 1))} disabled={page === 1}>Previous</button>
            <button type="button" className="button-secondary px-2 py-1 text-xs" onClick={() => setPage((current) => Math.min(pageCount, current + 1))} disabled={page === pageCount}>Next</button>
          </div>
        )}
      </div>
      {!rows.length ? <p className="text-sm text-slate-500">{empty}</p> : (
        <div className="max-h-[28rem] overflow-auto rounded-lg border border-slate-100">
          <table className="min-w-full text-left text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500">
              <tr>{headers.map((header) => <th key={header} className="whitespace-nowrap px-3 py-2 font-medium">{header}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visibleRows.map((row, index) => (
                <tr key={row.id || `${row.label || row.name || 'row'}-${index}`} className="hover:bg-slate-50">
                  {row.cells.map((cell, cellIndex) => (
                    <td key={`${cellIndex}-${String(cell)}`} className="whitespace-nowrap px-3 py-2">{cell ?? '—'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const top = (list, n) => list.filter((group) => group.label !== '(not recorded)').slice(0, n);
const bars = (list, color, value = (group) => group.count, sub) => list.map((group) => ({
  key: group.label, label: group.label, value: value(group), color, sub: sub?.(group),
}));
const noData = <p className="text-sm text-slate-500">No data for the current filters.</p>;

function SelectFilter({ label, value, onChange, options }) {
  return (
    <label className="min-w-36 flex-1 text-xs text-slate-600">
      {label}
      <select className="input mt-1 py-2 text-sm" value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="all">All</option>
        {options.map((option) => <option key={option} value={option}>{option}</option>)}
      </select>
    </label>
  );
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function exportCsv(headers, rows, filename) {
  const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  downloadText(csv, filename, 'text/csv;charset=utf-8');
}

const yesNo = (value) => {
  const v = String(value ?? '').trim().toLowerCase();
  if (['true', 'yes', 'y', '1'].includes(v)) return true;
  if (['false', 'no', 'n', '0'].includes(v)) return false;
  return null;
};

const REGISTRATION_COLUMNS = [
  ['Name', (row) => row.name || '—'], ['Email', (row) => row.email || '—'], ['Phone', (row) => row.phone || '—'],
  ['Organisation', (row) => row.organization], ['Designation', (row) => row.designation], ['City', (row) => row.city],
  ['State', (row) => row.state], ['Coupon', (row) => row.coupon], ['Payment status', (row) => row.paymentStatusRaw],
  ['Payment mode', (row) => row.paymentMode], ['Expected', (row) => formatINR(row.expectedPayable)],
  ['Collected', (row) => formatINR(row.collected)], ['Outstanding', (row) => formatINR(row.outstanding)],
  ['Discount', (row) => formatINR(row.discount)], ['Accommodation', (row) => ({ true: 'Yes', false: 'No' })[yesNo(row.accommodation)] || '—'],
  ['Registered on', (row) => row.registrationDate || '—'], ['Attendance', (row) => row.attendance],
];
const CHECKIN_COLUMNS = [
  ['Name', (row) => row.name || '—'], ['Email', (row) => row.email || '—'], ['Phone', (row) => row.phone || '—'],
  ['Organisation', (row) => row.organization], ['Designation', (row) => row.designation], ['City', (row) => row.city],
  ['Day', (row) => (row.day ? `Day ${row.day}` : '—')], ['Checked in at', (row) => row.addedTime || '—'],
  ['Registered?', (row) => (row.registrationId ? `Yes (${row.matchMethod})` : 'No match')],
  ['Verified by', (row) => row.verifiedBy], ['Welcome kit', (row) => ({ true: 'Given', false: 'Not given' })[yesNo(row.welcomeKit)] || '—'],
];

// Side panel listing the people behind a clicked bar / slice / point.
function PeopleDrawer({ selection, onClose }) {
  const [query, setQuery] = useState('');
  useEffect(() => {
    setQuery('');
    if (!selection) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection, onClose]);
  if (!selection) return null;
  const columns = selection.kind === 'checkins' ? CHECKIN_COLUMNS : REGISTRATION_COLUMNS;
  const term = query.trim().toLowerCase();
  const rows = selection.rows.filter((row) => !term || columns.some(([, get]) => String(get(row)).toLowerCase().includes(term)));
  const noun = selection.kind === 'checkins' ? 'check-in record' : 'registration';
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/30" onClick={onClose} role="presentation">
      <aside
        className="flex h-full w-full max-w-5xl flex-col bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        role="dialog" aria-modal="true" aria-label={selection.title}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-5">
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">{selection.kind === 'checkins' ? 'Check-ins' : 'Registrations'}</p>
            <h3 className="text-lg font-semibold text-ink">{selection.title}</h3>
            <p className="text-sm text-slate-500">{number(selection.rows.length)} {noun}{selection.rows.length === 1 ? '' : 's'}{term ? ` · ${number(rows.length)} match the search` : ''}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <input className="input max-w-56 py-2 text-sm" type="search" placeholder="Search…" aria-label="Search people" value={query} onChange={(event) => setQuery(event.target.value)} />
            <button
              type="button" className="button-secondary px-3 py-2 text-sm" disabled={!rows.length}
              onClick={() => exportCsv(columns.map(([label]) => label), rows.map((row) => columns.map(([, get]) => get(row))), `${selection.title.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`)}
            >Export CSV</button>
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={onClose}>Close</button>
          </div>
        </div>
        <div className="flex-1 overflow-auto p-5">
          {rows.length ? (
            <table className="min-w-full text-left text-sm">
              <thead className="sticky top-0 bg-slate-50 text-xs uppercase text-slate-500">
                <tr>{columns.map(([label]) => <th key={label} className="whitespace-nowrap px-3 py-2">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50">
                    {columns.map(([label, get]) => <td key={label} className="whitespace-nowrap px-3 py-2">{get(row)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="text-sm text-slate-500">No people match.</p>}
        </div>
      </aside>
    </div>
  );
}

function uniqueOptions(rows, key) {
  return [...new Set(rows.map((row) => row[key]).filter((value) => value && value !== '(not recorded)'))]
    .sort((a, b) => a.localeCompare(b));
}

export function LeadershipAnalytics({ eventId, eventName }) {
  const [source, setSource] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [filters, setFilters] = useState(initialFilters);
  const [search, setSearch] = useState('');
  const [selection, setSelection] = useState(null);
  const closeSelection = useCallback(() => setSelection(null), []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setSource(await api(`/events/${eventId}/leadership-analytics`));
      setError('');
    } catch (caught) {
      setError(caught.message);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    load();
    const timer = setInterval(() => {
      if (!document.hidden) load();
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const analysis = useMemo(() => (
    source ? analyzeLeadershipData(source.registrationRecords, source.checkInRecords) : null
  ), [source]);
  const filtered = useMemo(() => (
    analysis ? filterLeadershipData(analysis, filters) : null
  ), [analysis, filters]);
  const setFilter = (key, value) => setFilters((current) => ({ ...current, [key]: value }));

  if (error && !source) {
    return (
      <section className="card border-rose-200 bg-rose-50 text-rose-800">
        <h2 className="font-semibold">Could not load Zoho leadership analytics</h2>
        <p className="mt-1 text-sm">{error}</p>
        <button type="button" className="button-danger mt-3" onClick={load}>Try again</button>
      </section>
    );
  }
  if (!analysis || !filtered) {
    return <section className="card text-center text-slate-500">{loading ? 'Loading analytics from Zoho…' : 'No analytics data is available.'}</section>;
  }

  const metrics = filtered.summary;
  const payment = filtered.payments;
  const paymentMismatchIds = new Set(payment.mismatches.map((row) => row.id));
  const paymentExceptions = filtered.registrations.filter((row) => (
    row.paymentStatus !== 'voided'
    && row.paymentStatus !== 'failed'
    && (row.outstanding > 0 || row.reconciliation === 'overpaid' || paymentMismatchIds.has(row.id))
  ));
  const term = search.trim().toLowerCase();
  const registrationRows = filtered.registrations.filter((row) => (
    [row.name, row.email, row.phone, row.organization, row.designation, row.city, row.paymentStatusRaw]
      .some((value) => String(value || '').toLowerCase().includes(term))
  ));
  const checkInRows = filtered.checkIns.filter((row) => (
    [row.name, row.email, row.phone, row.verifiedBy, row.organization]
      .some((value) => String(value || '').toLowerCase().includes(term))
  ));
  const checkInByRegistration = new Map(filtered.visitors.filter((visitor) => visitor.registrationId)
    .map((visitor) => [visitor.registrationId, visitor]));
  const filteredDayVisitors = filtered.byDayRows;
  const financeChart = filtered.paymentModes.map((group, index) => ({
    key: group.label,
    label: group.label,
    value: group.revenue,
    color: [COLORS.s1, COLORS.s2, COLORS.s3, COLORS.s7, COLORS.s5][index % 5],
  }));
  const statusChart = filtered.statusGroups.map((group, index) => ({
    key: group.label,
    label: group.label,
    value: group.count,
    color: [COLORS.s3, COLORS.s4, COLORS.muted, COLORS.s8, COLORS.s2, COLORS.s7, COLORS.s5][index % 7],
  }));
  const dailyRegistrations = filtered.registrationDates.map((group) => ({ label: group.label, value: group.count }));
  // Event days with no check-in records at all (e.g. Day 4) are left out of every attendance chart.
  const daysWithData = [1, 2, 3, 4].filter((day) => analysis.checkIns.some((row) => row.day === day));
  const dailyCheckIns = filteredDayVisitors.filter((group) => daysWithData.includes(group.day)).map((group) => ({
    dayNumber: group.day,
    day: `Day ${group.day}`,
    registered: group.registered,
    unregistered: group.unregistered,
  }));
  const showError = error && source;

  // ---- click-through: every chart opens the people behind the clicked mark
  const regs = filtered.registrations.map((row) => ({
    ...row,
    attendance: checkInByRegistration.get(row.id)?.days.map((day) => `Day ${day}`).join(', ') || (checkInByRegistration.has(row.id) ? 'Checked in' : 'Not checked in'),
  }));
  const came = (row) => checkInByRegistration.has(row.id);
  const pickRegs = (title, test) => setSelection({ title, kind: 'registrations', rows: regs.filter(test) });
  const pickChecks = (title, test) => setSelection({ title, kind: 'checkins', rows: filtered.checkIns.filter(test) });
  // ---- combined view: the three sources analysed together
  const sourceOf = (row) => row.raw?.['Data Source'] || 'Zoho link';
  const fromUpload = (row) => sourceOf(row) === 'Uploaded file';
  const src = source.sources || { uploadedRegistrations: { duplicates: 0 }, uploadedCheckIns: { duplicates: 0 } };
  const sourceSeries = [
    { key: 'link', label: 'From Zoho links', color: COLORS.s1, values: [regs.filter((r) => !fromUpload(r)).length, filtered.checkIns.filter((r) => !fromUpload(r)).length] },
    { key: 'upload', label: 'New from uploaded files', color: COLORS.s2, values: [regs.filter(fromUpload).length, filtered.checkIns.filter(fromUpload).length] },
    { key: 'dup', label: 'Uploaded rows already in links (not counted again)', color: COLORS.muted, values: [src.uploadedRegistrations.duplicates, src.uploadedCheckIns.duplicates] },
  ];
  const multiDay = regs.filter((row) => (checkInByRegistration.get(row.id)?.days.length || 0) >= 2);
  const journey = [
    { key: 'registered', label: 'Registered', value: regs.length, test: () => true },
    { key: 'once', label: 'Checked in at least once', value: regs.filter(came).length, test: came },
    { key: 'multi', label: 'Checked in on 2+ days', value: multiDay.length, test: (row) => (checkInByRegistration.get(row.id)?.days.length || 0) >= 2 },
    { key: 'never', label: 'Registered but never checked in', value: regs.filter((row) => !came(row)).length, test: (row) => !came(row) },
  ];
  const dayAttendance = daysWithData.map((day) => {
    const present = regs.filter((row) => checkInByRegistration.get(row.id)?.days.includes(day)).length;
    return { in: present, out: regs.length - present };
  });
  const accYes = new Set(filtered.accommodation.yes.map((row) => row.id));
  const accNo = new Set(filtered.accommodation.no.map((row) => row.id));
  const matchLabel = (row) => (row.registrationId ? `Matched by ${row.matchMethod}` : 'No registration found');

  // ---- extra chart data (all derived from the same filtered analysis)
  const attendanceDonut = [
    { key: 'attended', label: 'Attended', value: metrics.registeredAttended, color: COLORS.s1 },
    { key: 'absent', label: 'Not checked in', value: metrics.registeredAbsent, color: COLORS.s2 },
  ];
  const visitorDonut = [
    { key: 'registered', label: 'Registered visitors', value: metrics.registeredAttended, color: COLORS.s1 },
    { key: 'unregistered', label: 'Unregistered visitors', value: metrics.unregisteredVisitors, color: COLORS.s4 },
  ];
  const moneyBars = [
    { key: 'expected', label: 'Expected', value: payment.expectedRevenue, color: COLORS.s7 },
    { key: 'collected', label: 'Collected (Completed only)', value: payment.actualCollected, color: COLORS.s3 },
    { key: 'outstanding', label: 'Outstanding', value: payment.outstanding, color: COLORS.s8 },
    { key: 'discount', label: 'Discounts given', value: payment.totalDiscount, color: COLORS.s4 },
  ];
  const reconciliationOrder = [
    ['fully paid', 'Fully paid', COLORS.s3], ['zero payable', 'Nothing due', COLORS.muted], ['outstanding', 'Amount due', COLORS.s8],
    ['partially paid', 'Partially paid', COLORS.s4], ['overpaid', 'Overpaid', COLORS.s7], ['excluded', 'Voided / failed', COLORS.s5],
    ['not reconciled', 'Unknown fee', COLORS.s6],
  ];
  const reconciliationDonut = reconciliationOrder.map(([key, label, color]) => ({
    key, label, color, value: filtered.registrations.filter((row) => row.reconciliation === key).length,
  }));
  const couponCountBars = bars(filtered.coupons, COLORS.s7, (group) => group.count, (group) => `${formatINR(group.discount)} discount`);
  const couponCols = filtered.coupons.slice(0, 6);
  const designationCols = top(filtered.designationGroups, 8);
  const orgCols = top(filtered.orgGroups, 10);
  const dailyRevenue = filtered.registrationDates.map((group) => ({ label: group.label, value: group.revenue }));
  let running = 0;
  const cumulativeRegistrations = filtered.registrationDates.map((group) => ({ label: group.label, value: (running += group.count) }));
  const accommodationDonut = [
    { key: 'yes', label: 'Needs accommodation', value: filtered.accommodation.yes.length, color: COLORS.s1 },
    { key: 'no', label: 'Does not need', value: filtered.accommodation.no.length, color: COLORS.muted },
    { key: 'unknown', label: 'Not answered', value: filtered.accommodation.unknown, color: COLORS.s4 },
  ];
  const accommodationAttended = filtered.accommodation.yes.filter((row) => checkInByRegistration.has(row.id)).length;
  const accommodationUse = [
    { key: 'came', label: 'Requested & checked in', value: accommodationAttended, color: COLORS.s3 },
    { key: 'notyet', label: 'Requested, not checked in', value: filtered.accommodation.yes.length - accommodationAttended, color: COLORS.s8 },
  ];
  const kitDonut = [
    { key: 'given', label: 'Kit given', value: filtered.welcomeKitStatus.given, color: COLORS.s3 },
    { key: 'not', label: 'Kit not given', value: filtered.welcomeKitStatus.notGiven, color: COLORS.s8 },
    { key: 'unknown', label: 'Not recorded', value: filtered.welcomeKitStatus.unknown, color: COLORS.muted },
  ];
  const matchCounts = new Map();
  for (const row of filtered.checkIns) {
    const label = row.registrationId ? `Matched by ${row.matchMethod}` : 'No registration found';
    matchCounts.set(label, (matchCounts.get(label) || 0) + 1);
  }
  const matchDonut = [...matchCounts.entries()].sort((a, b) => b[1] - a[1])
    .map(([label, value], index) => ({ key: label, label, value, color: label.startsWith('No') ? COLORS.s2 : [COLORS.s1, COLORS.s3, COLORS.s7, COLORS.s4][index % 4] }));
  const payingRows = filtered.registrations.filter((row) => row.expectedPayable > 0 || row.collected > 0);
  const paidAttended = payingRows.filter((row) => row.collected > 0 && checkInByRegistration.has(row.id)).length;
  const paidAbsent = payingRows.filter((row) => row.collected > 0 && !checkInByRegistration.has(row.id)).length;
  const freeAttended = filtered.registrations.filter((row) => !(row.collected > 0) && checkInByRegistration.has(row.id)).length;
  const freeAbsent = filtered.registrations.filter((row) => !(row.collected > 0) && !checkInByRegistration.has(row.id)).length;

  return (
    <div className="space-y-6">
      <section className="card space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-ink">Leadership Circle analytics</h2>
            <p className="text-sm text-slate-500">
              Combined data for <strong className="text-ink">{eventName}</strong>: the Zoho Forms registration link, the Zoho Creator check-in link and any uploaded CSV / Excel files, with duplicates removed.
            </p>
            {source.sources && (
              <ul className="mt-2 grid gap-1 text-xs text-slate-600 sm:grid-cols-3">
                <li className="rounded-lg bg-slate-50 px-2 py-1"><strong className="text-ink">Registration link:</strong> {number(source.sources.registrationLink)} rows</li>
                <li className="rounded-lg bg-slate-50 px-2 py-1"><strong className="text-ink">Check-in link:</strong> {number(source.sources.checkInLink)} rows</li>
                <li className="rounded-lg bg-slate-50 px-2 py-1">
                  <strong className="text-ink">Uploaded files:</strong>{' '}
                  {source.sources.uploadedRegistrations.rows + source.sources.uploadedCheckIns.rows === 0 ? 'none' : (
                    <>
                      {[
                        source.sources.uploadedRegistrations.rows ? `${number(source.sources.uploadedRegistrations.rows)} registration rows (+${number(source.sources.uploadedRegistrations.added)} new)` : null,
                        source.sources.uploadedCheckIns.rows ? `${number(source.sources.uploadedCheckIns.rows)} check-in rows (+${number(source.sources.uploadedCheckIns.added)} new)` : null,
                      ].filter(Boolean).join(' · ')}
                      {source.sources.uploadedRegistrations.duplicates + source.sources.uploadedCheckIns.duplicates > 0
                        && `; ${number(source.sources.uploadedRegistrations.duplicates + source.sources.uploadedCheckIns.duplicates)} already in the links`}
                    </>
                  )}
                </li>
              </ul>
            )}
            <p className="mt-1 text-xs text-slate-500">
              Updated {new Date(source.fetchedAt).toLocaleString()} · refreshes every {REFRESH_MS / 1000}s · combined: {number(analysis.summary.rawRegistrations)} registration rows · {number(analysis.checkIns.length)} check-in rows
            </p>
            {showError && <p className="mt-1 text-xs text-rose-700">Refresh failed: {error}. Showing the last successful data.</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={load} disabled={loading}>
              {loading ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              className="button-secondary px-3 py-2 text-sm"
              onClick={() => exportCsv(
                ['Name', 'Email', 'Phone', 'Organization', 'Designation', 'City', 'Payment status', 'Expected payable', 'Collected', 'Outstanding', 'Attendance days'],
                filtered.registrations.map((row) => [
                  row.name, row.email, row.phone, row.organization, row.designation, row.city, row.paymentStatusRaw,
                  row.expectedPayable, row.collected, row.outstanding, checkInByRegistration.get(row.id)?.days.join('|') || '',
                ]),
                'leadership-registrations.csv'
              )}
            >Export registrations</button>
            <button
              type="button"
              className="button-secondary px-3 py-2 text-sm"
              onClick={() => exportCsv(
                ['Name', 'Email', 'Phone', 'Day', 'Registration match', 'Match method', 'Verified by', 'Welcome kit'],
                filtered.checkIns.map((row) => [row.name, row.email, row.phone, row.day ? `Day ${row.day}` : '', row.registrationId ? 'Registered' : 'Unregistered', row.matchMethod, row.verifiedBy, row.welcomeKit]),
                'leadership-checkins.csv'
              )}
            >Export check-ins</button>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <SelectFilter label="Organization" value={filters.organization} onChange={(value) => setFilter('organization', value)} options={uniqueOptions(analysis.registrations, 'organization')} />
          <SelectFilter label="Designation" value={filters.designation} onChange={(value) => setFilter('designation', value)} options={uniqueOptions(analysis.registrations, 'designation')} />
          <SelectFilter label="City" value={filters.city} onChange={(value) => setFilter('city', value)} options={uniqueOptions(analysis.registrations, 'city')} />
          <SelectFilter label="Payment status" value={filters.paymentStatus} onChange={(value) => setFilter('paymentStatus', value)} options={uniqueOptions(analysis.registrations.map((row) => ({ paymentStatus: row.paymentStatus })), 'paymentStatus')} />
          <SelectFilter label="Payment mode" value={filters.paymentMode} onChange={(value) => setFilter('paymentMode', value)} options={uniqueOptions(analysis.registrations, 'paymentMode')} />
          <SelectFilter label="Attendance day" value={filters.day} onChange={(value) => setFilter('day', value)} options={daysWithData.map(String)} />
          <label className="text-xs text-slate-600">Registration from<input className="input mt-1 py-2 text-sm" type="date" value={filters.startDate} onChange={(event) => setFilter('startDate', event.target.value)} /></label>
          <label className="text-xs text-slate-600">Registration to<input className="input mt-1 py-2 text-sm" type="date" value={filters.endDate} onChange={(event) => setFilter('endDate', event.target.value)} /></label>
        </div>
        <button type="button" className="text-sm font-semibold text-brand hover:underline" onClick={() => setFilters(initialFilters)}>Clear filters</button>
      </section>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Unique registrations" value={number(metrics.totalRegistrations)} note={`${number(metrics.duplicateRegistrations)} duplicate rows removed`} />
        <Kpi label="Registered attendees" value={number(metrics.registeredAttended)} note={`${percent(metrics.attendanceRate)} registration attendance`} />
        <Kpi label="Registered absent" value={number(metrics.registeredAbsent)} />
        <Kpi label="Unregistered visitors" value={number(metrics.unregisteredVisitors)} />
        <Kpi label="Expected revenue" value={formatINR(payment.expectedRevenue)} note={`${number(payment.expectedRows)} eligible registrations`} />
        <Kpi label="Actual collected" value={formatINR(payment.actualCollected)} note="Completed payments only" />
        <Kpi label="Outstanding" value={formatINR(payment.outstanding)} />
        <Kpi label="Discounts" value={formatINR(payment.totalDiscount)} />
        <Kpi label="Accommodation required" value={number(metrics.accommodationRequired)} note={`${percent(metrics.accommodationPercent)} of registrations`} />
        <Kpi label="Welcome kits given" value={number(metrics.totalWelcomeKitsGiven)} note={`${percent(metrics.welcomeKitPercent)} of check-in rows with known kit status`} />
        <Kpi label="Unique checked-in visitors" value={number(metrics.uniqueCheckedInVisitors)} />
        <Kpi label="All first 3 days" value={number(metrics.allThreeDays.length)} note={daysWithData.includes(4) ? `Day 4 visitors: ${number(metrics.dayFourVisitors.length)}` : undefined} />
      </section>

      <h3 className="pt-2 text-lg font-semibold text-ink">Combined view: registrations + check-ins + uploaded files</h3>
      <section className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Rows contributed by each source">
          <LegendColumns
            categories={['Registrations', 'Check-ins']}
            stacked
            onSelect={(i, key) => {
              if (key === 'dup') return;
              const test = key === 'upload' ? fromUpload : (row) => !fromUpload(row);
              const label = key === 'upload' ? 'new from uploaded files' : 'from Zoho links';
              if (i === 0) pickRegs(`Registrations ${label}`, test);
              else pickChecks(`Check-ins ${label}`, test);
            }}
            series={sourceSeries}
          />
        </ChartCard>
        <ChartCard title="Registration to check-in journey">
          <HBars
            data={journey}
            total={regs.length}
            onSelect={(d) => pickRegs(d.label, d.test)}
          />
        </ChartCard>
        <ChartCard title="Registered members per day: checked in vs not checked in">
          <LegendColumns
            categories={daysWithData.map((day) => `Day ${day}`)}
            stacked
            onSelect={(i, key) => {
              const day = daysWithData[i];
              const cameThatDay = (row) => checkInByRegistration.get(row.id)?.days.includes(day);
              if (key === 'in') pickRegs(`Day ${day}: checked in`, cameThatDay);
              else pickRegs(`Day ${day}: not checked in`, (row) => !cameThatDay(row));
            }}
            series={[
              { key: 'in', label: 'Checked in', color: COLORS.s1, values: dayAttendance.map((d) => d.in) },
              { key: 'out', label: 'Not checked in', color: COLORS.s2, values: dayAttendance.map((d) => d.out) },
            ]}
          />
          <p className="mt-2 text-xs text-slate-500">Out of {number(regs.length)} registered members each day. Walk-ins without a registration are not included.</p>
        </ChartCard>
      </section>

      <section className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Attendance by event day">
          <LegendColumns
            categories={dailyCheckIns.map((row) => row.day)}
            stacked
            onSelect={(i, key) => {
              const day = dailyCheckIns[i].dayNumber;
              if (key === 'registered') pickRegs(`Day ${day}: registered members who checked in`, (row) => checkInByRegistration.get(row.id)?.days.includes(day));
              else pickChecks(`Day ${day}: unregistered visitors`, (row) => !row.registrationId && row.day === day);
            }}
            series={[
              { key: 'registered', label: 'Registered', color: COLORS.s1, values: dailyCheckIns.map((row) => row.registered) },
              { key: 'unregistered', label: 'Unregistered', color: COLORS.s2, values: dailyCheckIns.map((row) => row.unregistered) },
            ]}
          />
        </ChartCard>
        <ChartCard title="Payment status mix">
          <Donut data={statusChart} centerValue={number(metrics.totalRegistrations)} centerLabel="registrations" ariaLabel="Registration count by payment status" onSelect={(d) => pickRegs(`Payment status: ${d.label}`, (row) => row.paymentStatus === d.key)} />
        </ChartCard>
        <ChartCard title="Completed revenue by payment mode">
          {financeChart.length
            ? <HBars data={financeChart} format={formatINR} onSelect={(d) => pickRegs(`Completed payments via ${d.label}`, (row) => row.paymentStatus === 'completed' && row.paymentMode === d.key)} />
            : <p className="text-sm text-slate-500">No completed payment amounts are available.</p>}
        </ChartCard>
        <ChartCard title="Registrations by date">
          {dailyRegistrations.length
            ? <LineChart points={dailyRegistrations} format={number} total={metrics.totalRegistrations} onSelect={(i) => pickRegs(`Registered on ${dailyRegistrations[i].label}`, (row) => row.registrationDate === dailyRegistrations[i].label)} />
            : <p className="text-sm text-slate-500">No registration dates were present in the source records.</p>}
        </ChartCard>
      </section>

      <p className="text-sm text-slate-500">Tip: click any bar, slice or point to see the people behind it.</p>
      <h3 className="pt-2 text-lg font-semibold text-ink">Attendance</h3>
      <section className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Registered members: present vs absent">
          <Donut data={attendanceDonut} centerValue={percent(metrics.attendanceRate)} centerLabel="attended" ariaLabel="Registered members who attended" onSelect={(d) => pickRegs(d.key === 'attended' ? 'Registered members who attended' : 'Registered members not checked in', (row) => came(row) === (d.key === 'attended'))} />
        </ChartCard>
        <ChartCard title="Who checked in">
          <Donut data={visitorDonut} centerValue={number(metrics.uniqueCheckedInVisitors)} centerLabel="visitors" ariaLabel="Checked-in visitors, registered vs not" onSelect={(d) => (d.key === 'registered'
            ? pickRegs('Registered visitors', came)
            : pickChecks('Unregistered visitors', (row) => !row.registrationId))} />
        </ChartCard>
        <ChartCard title="How check-ins matched registrations">
          {matchDonut.length ? <Donut data={matchDonut} centerValue={number(filtered.checkIns.length)} centerLabel="check-ins" unit="records" ariaLabel="Check-in match method" onSelect={(d) => pickChecks(d.label, (row) => matchLabel(row) === d.key)} /> : noData}
        </ChartCard>
      </section>
      <section className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Attendance by designation">
          {designationCols.length ? (
            <LegendColumns
              categories={designationCols.map((group) => group.label)}
              stacked
              onSelect={(i, key) => pickRegs(`${designationCols[i].label}: ${key === 'attended' ? 'attended' : 'not checked in'}`, (row) => row.designation === designationCols[i].label && came(row) === (key === 'attended'))}
              series={[
                { key: 'attended', label: 'Attended', color: COLORS.s1, values: designationCols.map((group) => group.attendees) },
                { key: 'absent', label: 'Not checked in', color: COLORS.s2, values: designationCols.map((group) => group.absent) },
              ]}
            />
          ) : noData}
        </ChartCard>
        <ChartCard title="Top organisations: registrations vs attended">
          {orgCols.length ? (
            <LegendColumns
              categories={orgCols.map((group) => group.label)}
              onSelect={(i, key) => pickRegs(`${orgCols[i].label}: ${key === 'attended' ? 'attended' : 'all registrations'}`, (row) => row.organization === orgCols[i].label && (key !== 'attended' || came(row)))}
              series={[
                { key: 'registered', label: 'Registered', color: COLORS.s7, values: orgCols.map((group) => group.count) },
                { key: 'attended', label: 'Attended', color: COLORS.s1, values: orgCols.map((group) => group.attendees) },
              ]}
            />
          ) : noData}
        </ChartCard>
        <ChartCard title="Attendance rate by designation">
          {designationCols.length ? <HBars data={bars(designationCols, COLORS.s1, (group) => Math.round((group.attendanceRate || 0) * 1000) / 10, (group) => `${group.attendees} of ${group.count} attended`)} format={(v) => `${v}%`} total={0} onSelect={(d) => pickRegs(`${d.label}: all registrations`, (row) => row.designation === d.key)} /> : noData}
        </ChartCard>
        <ChartCard title="Paid vs free registrations: who came">
          <LegendColumns
            categories={['Paid', 'Free / nothing collected']}
            stacked
            onSelect={(i, key) => pickRegs(`${i === 0 ? 'Paid' : 'Free'} registrations: ${key === 'attended' ? 'attended' : 'not checked in'}`, (row) => (row.collected > 0) === (i === 0) && came(row) === (key === 'attended'))}
            series={[
              { key: 'attended', label: 'Attended', color: COLORS.s1, values: [paidAttended, freeAttended] },
              { key: 'absent', label: 'Not checked in', color: COLORS.s2, values: [paidAbsent, freeAbsent] },
            ]}
          />
        </ChartCard>
      </section>

      <h3 className="pt-2 text-lg font-semibold text-ink">Finance</h3>
      <section className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Expected vs collected vs outstanding">
          <HBars
            data={moneyBars} format={formatINR} total={0}
            onSelect={(d) => pickRegs(d.label, {
              expected: (row) => row.expectedPayable > 0,
              collected: (row) => row.collected > 0,
              outstanding: (row) => row.outstanding > 0,
              discount: (row) => row.discount > 0,
            }[d.key])}
          />
        </ChartCard>
        <ChartCard title="Payment reconciliation">
          <Donut data={reconciliationDonut} centerValue={number(metrics.totalRegistrations)} centerLabel="registrations" ariaLabel="Payment reconciliation status" onSelect={(d) => pickRegs(`Reconciliation: ${d.label}`, (row) => row.reconciliation === d.key)} />
        </ChartCard>
        <ChartCard title="Revenue collected by registration date">
          {dailyRevenue.length ? <LineChart points={dailyRevenue} color={COLORS.s3} format={formatINR} onSelect={(i) => pickRegs(`Paid registrations on ${dailyRevenue[i].label}`, (row) => row.registrationDate === dailyRevenue[i].label && row.collected > 0)} /> : noData}
        </ChartCard>
        <ChartCard title="Cumulative registrations">
          {cumulativeRegistrations.length ? <LineChart points={cumulativeRegistrations} color={COLORS.s7} format={number} onSelect={(i) => pickRegs(`Registered up to ${cumulativeRegistrations[i].label}`, (row) => row.registrationDate && row.registrationDate <= cumulativeRegistrations[i].label)} /> : noData}
        </ChartCard>
        <ChartCard title="Coupon usage">
          {couponCountBars.length ? <HBars data={couponCountBars} format={number} onSelect={(d) => pickRegs(`Coupon ${d.label}`, (row) => row.coupon === d.key)} /> : noData}
        </ChartCard>
        <ChartCard title="Coupons: discount given vs money collected">
          {couponCols.length ? (
            <LegendColumns
              categories={couponCols.map((group) => group.label)}
              onSelect={(i, key) => pickRegs(`Coupon ${couponCols[i].label}: ${key === 'discount' ? 'got a discount' : 'paid'}`, (row) => row.coupon === couponCols[i].label && (key === 'discount' ? row.discount > 0 : row.collected > 0))}
              format={formatINR}
              series={[
                { key: 'discount', label: 'Discount', color: COLORS.s4, values: couponCols.map((group) => group.discount) },
                { key: 'collected', label: 'Collected', color: COLORS.s3, values: couponCols.map((group) => group.revenue) },
              ]}
            />
          ) : noData}
        </ChartCard>
        <ChartCard title="Revenue collected by organisation (top 10)">
          {(() => {
            const list = [...filtered.orgGroups].filter((group) => group.revenue > 0).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
            return list.length ? <HBars data={bars(list, COLORS.s3, (group) => group.revenue)} format={formatINR} onSelect={(d) => pickRegs(`${d.label}: paid registrations`, (row) => row.organization === d.key && row.collected > 0)} /> : noData;
          })()}
        </ChartCard>
        <ChartCard title="Revenue collected by designation">
          {(() => {
            const list = [...filtered.designationGroups].filter((group) => group.revenue > 0).sort((a, b) => b.revenue - a.revenue);
            return list.length ? <HBars data={bars(list, COLORS.s3, (group) => group.revenue)} format={formatINR} onSelect={(d) => pickRegs(`${d.label}: paid registrations`, (row) => row.designation === d.key && row.collected > 0)} /> : noData;
          })()}
        </ChartCard>
      </section>

      <h3 className="pt-2 text-lg font-semibold text-ink">Accommodation, kits &amp; desk</h3>
      <section className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Accommodation requests">
          <Donut data={accommodationDonut} centerValue={percent(metrics.accommodationPercent)} centerLabel="need rooms" ariaLabel="Accommodation requests" onSelect={(d) => pickRegs(d.label, { yes: (row) => accYes.has(row.id), no: (row) => accNo.has(row.id), unknown: (row) => !accYes.has(row.id) && !accNo.has(row.id) }[d.key])} />
        </ChartCard>
        <ChartCard title="Rooms requested: checked in yet?">
          <Donut data={accommodationUse} centerValue={number(filtered.accommodation.yes.length)} centerLabel="requested" ariaLabel="Accommodation requested vs checked in" onSelect={(d) => pickRegs(d.label, (row) => accYes.has(row.id) && came(row) === (d.key === 'came'))} />
        </ChartCard>
        <ChartCard title="Welcome kits">
          <Donut data={kitDonut} centerValue={percent(metrics.welcomeKitPercent)} centerLabel="given" unit="check-ins" ariaLabel="Welcome kit status" onSelect={(d) => pickChecks(d.label, (row) => yesNo(row.welcomeKit) === { given: true, not: false, unknown: null }[d.key])} />
        </ChartCard>
      </section>
      <section className="grid gap-4 lg:grid-cols-3">
        <ChartCard title="Accommodation by designation">
          {filtered.accommodation.byDesignation.length ? <HBars data={bars(top(filtered.accommodation.byDesignation, 10), COLORS.s1)} format={number} onSelect={(d) => pickRegs(`Needs accommodation: ${d.label}`, (row) => accYes.has(row.id) && row.designation === d.key)} /> : noData}
        </ChartCard>
        <ChartCard title="Accommodation by city (top 10)">
          {filtered.accommodation.byCity.length ? <HBars data={bars(top(filtered.accommodation.byCity, 10), COLORS.s1)} format={number} onSelect={(d) => pickRegs(`Needs accommodation: ${d.label}`, (row) => accYes.has(row.id) && row.city === d.key)} /> : noData}
        </ChartCard>
        <ChartCard title="Check-ins verified by staff">
          {filtered.staff.length ? <HBars data={bars(filtered.staff, COLORS.s7, (group) => group.count, (group) => `${group.kitsGiven} kits given`)} format={number} onSelect={(d) => pickChecks(`Verified by ${d.label}`, (row) => row.verifiedBy === d.key)} /> : noData}
        </ChartCard>
      </section>

      <h3 className="pt-2 text-lg font-semibold text-ink">Geography</h3>
      <section className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Registrations by state">
          {filtered.regions.states.length ? <HBars data={bars(top(filtered.regions.states, 12), COLORS.s2)} format={number} onSelect={(d) => pickRegs(`State: ${d.label}`, (row) => row.state === d.key)} /> : noData}
        </ChartCard>
        <ChartCard title="Registrations by city (top 12)">
          {filtered.regions.cities.length ? <HBars data={bars(top(filtered.regions.cities, 12), COLORS.s2)} format={number} onSelect={(d) => pickRegs(`City: ${d.label}`, (row) => row.city === d.key)} /> : noData}
        </ChartCard>
      </section>

      <details className="card">
        <summary className="cursor-pointer font-semibold text-ink">Show detailed tables</summary>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <DataTable
          title="Organization overview"
          headers={['Organization', 'Registrations', 'Attended', 'Absent', 'Attendance', 'Collected']}
          rows={filtered.orgGroups.map((group) => ({ label: group.label, cells: [group.label, number(group.count), number(group.attendees), number(group.absent), percent(group.attendanceRate), formatINR(group.revenue)] }))}
        />
        <DataTable
          title="Designation overview"
          headers={['Designation', 'Registrations', 'Attended', 'Absent', 'Attendance', 'Collected']}
          rows={filtered.designationGroups.map((group) => ({ label: group.label, cells: [group.label, number(group.count), number(group.attendees), number(group.absent), percent(group.attendanceRate), formatINR(group.revenue)] }))}
        />
        <DataTable
          title="Accommodation by organization"
          headers={['Organization', 'Requests']}
          rows={filtered.accommodation.byOrganization.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        <DataTable
          title="Accommodation by city"
          headers={['City', 'Requests']}
          rows={filtered.accommodation.byCity.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        <DataTable
          title="Accommodation by designation"
          headers={['Designation', 'Requests']}
          rows={filtered.accommodation.byDesignation.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        <DataTable
          title="Coupon performance"
          headers={['Coupon', 'Uses', 'Completed', 'Completion', 'Discount', 'Collected']}
          rows={filtered.coupons.map((group) => ({ label: group.label, cells: [group.label, number(group.count), number(group.completed), percent(group.completionRate), formatINR(group.discount), formatINR(group.revenue)] }))}
        />
        <DataTable
          title="Payment reconciliation exceptions"
          headers={['Name', 'Email', 'Status', 'Reconciliation', 'Expected', 'Recorded amount', 'Outstanding']}
          rows={paymentExceptions.map((row) => ({
            id: row.id,
            cells: [row.name || '—', row.email || '—', row.paymentStatusRaw, paymentMismatchIds.has(row.id) ? 'Status/amount mismatch' : row.reconciliation, formatINR(row.expectedPayable), formatINR(row.paymentAmount), formatINR(row.outstanding)],
          }))}
        />
        <DataTable
          title="Check-in operations by staff"
          headers={['Verified by', 'Check-ins', 'Kits given']}
          rows={filtered.staff.map((group) => ({ label: group.label, cells: [group.label, number(group.count), number(group.kitsGiven)] }))}
        />
        <DataTable
          title="Registrations by city"
          headers={['City', 'Registrations']}
          rows={filtered.regions.cities.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        <DataTable
          title="Registrations by state"
          headers={['State', 'Registrations']}
          rows={filtered.regions.states.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        <DataTable
          title="Registrations by country"
          headers={['Country', 'Registrations']}
          rows={filtered.regions.countries.map((group) => ({ label: group.label, cells: [group.label, number(group.count)] }))}
        />
        </div>
      </details>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-ink">Registration and check-in records</h3>
            <p className="text-xs text-slate-500">Fuzzy name matches are accepted only when the closest candidate is unambiguous. Check the match method before relying on an individual match.</p>
          </div>
          <input className="input max-w-64" type="search" placeholder="Search records…" aria-label="Search leadership records" value={search} onChange={(event) => setSearch(event.target.value)} />
        </div>
        <DataTable
          title={`Registrations (${number(registrationRows.length)})`}
          headers={['Name', 'Email', 'Organization', 'Designation', 'City', 'Payment status', 'Expected', 'Collected', 'Outstanding', 'Attendance days']}
          rows={registrationRows.map((row) => ({
            id: row.id,
            cells: [row.name || '—', row.email || '—', row.organization, row.designation, row.city, row.paymentStatusRaw, formatINR(row.expectedPayable), formatINR(row.collected), formatINR(row.outstanding), checkInByRegistration.get(row.id)?.days.map((day) => `Day ${day}`).join(', ') || 'Absent'],
          }))}
        />
        <DataTable
          title={`Check-in records (${number(checkInRows.length)})`}
          headers={['Name', 'Email', 'Day', 'Registration match', 'Match method', 'Verified by', 'Welcome kit']}
          rows={checkInRows.map((row) => ({
            id: row.id,
            cells: [row.name || '—', row.email || '—', row.day ? `Day ${row.day}` : 'Unassigned', row.registrationId ? 'Registered' : 'Unregistered', row.matchMethod, row.verifiedBy, row.welcomeKit || 'Not recorded'],
          }))}
        />
      </section>
      <PeopleDrawer selection={selection} onClose={closeSelection} />
      <p className="text-xs text-slate-500">
        Financial totals exclude failed and voided records; actual collected includes only completed records with a recorded payment amount. This report has one row per registration, so separate gateway retry attempts cannot be reconciled unless Zoho exposes them as transaction records. Name-only matches are heuristic; unregistered counts may include visitors whose identity fields were incomplete.
      </p>
    </div>
  );
}
