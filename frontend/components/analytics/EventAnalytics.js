'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../lib/api';
import {
  COLUMN_LABELS, DAYS, SPEND_BINS, applyFilters, buildAnswers, buildInsights, buildMembers,
  buildReportHtml, computeMetrics, downloadText, formatINR, membersToCsv, pct, qualityLines, spendBin,
} from '../../lib/eventAnalytics';
import { locateHeader } from '../../lib/sheetProfiler';
import { exportDashboardPdf } from '../../lib/pdfExport';
import { AutoAnalytics } from './AutoAnalytics';
import { COLORS, Columns, Donut, HBars, Legend, LineChart, SERIES } from './Charts';

const REFRESH_MS = 30_000;
const DAY_COLORS = { 1: COLORS.s1, 2: COLORS.s3, 3: COLORS.s7 };
const ATT_COLORS = { Present: COLORS.s1, Absent: COLORS.s2, Unknown: COLORS.muted };
const MISSING_PATTERN = 'repeating-linear-gradient(45deg, #cbd5e1 0 2px, #f1f5f9 2px 6px)';
const count = (n) => n.toLocaleString('en-IN');
const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');

// ---------------------------------------------------------------- small building blocks

function Kpi({ label, value, sub, tone }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-xs text-slate-500">{label}</p>
      <p className={`mt-1 truncate text-2xl font-bold tabular-nums ${tone || 'text-ink'}`} title={typeof value === 'string' ? value : undefined}>{value}</p>
      {sub && <p className="mt-0.5 truncate text-xs text-slate-500" title={sub}>{sub}</p>}
    </div>
  );
}

function ChartCard({ title, question, insight, children, className = '' }) {
  return (
    <section data-pdf-block className={`rounded-xl border border-slate-200 bg-white p-4 ${className}`}>
      <h4 className="font-semibold text-ink">{title}</h4>
      {question && <p className="text-xs text-slate-500">{question}</p>}
      <div className="mt-4">{children}</div>
      {insight && <p className="mt-4 rounded-lg bg-slate-50 px-3 py-2 text-sm text-slate-700"><span className="font-semibold text-brand">Insight · </span>{insight}</p>}
    </section>
  );
}

function SectionHeader({ id, title, description }) {
  return (
    <div id={id} data-pdf-block data-pdf-keep-next className="scroll-mt-6 border-b border-slate-200 pb-2 pt-2">
      <h3 className="text-lg font-semibold text-ink">{title}</h3>
      {description && <p className="text-sm text-slate-500">{description}</p>}
    </div>
  );
}

function MemberTable({ members, compact = false, rank = false }) {
  if (!members.length) return <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No members.</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200">
      <table className="min-w-full text-left text-sm">
        <thead className="bg-slate-50 text-xs uppercase text-slate-500">
          <tr>
            {rank && <th className="px-3 py-2">#</th>}
            <th className="px-3 py-2">Name</th>
            {!compact && <th className="px-3 py-2">Email</th>}
            {!compact && <th className="px-3 py-2">Phone</th>}
            <th className="px-3 py-2">Attendance</th>
            <th className="px-3 py-2">Days</th>
            <th className="px-3 py-2 text-right">Spent</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {members.map((m, i) => (
            <tr key={m.id} className="hover:bg-slate-50">
              {rank && <td className="px-3 py-2 tabular-nums text-slate-400">{i + 1}</td>}
              <td className="whitespace-nowrap px-3 py-2 font-medium text-ink">{m.name}</td>
              {!compact && <td className="whitespace-nowrap px-3 py-2 text-slate-600">{m.email || '—'}</td>}
              {!compact && <td className="whitespace-nowrap px-3 py-2 tabular-nums text-slate-600">{m.phone || '—'}</td>}
              <td className="px-3 py-2">
                {m.attendance
                  ? <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${m.attendance === 'Present' ? 'bg-sky-50 text-sky-700' : 'bg-orange-50 text-orange-700'}`}>{m.attendance}</span>
                  : <span className="text-xs text-slate-400">Unknown</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-xs text-slate-600">
                {DAYS.map((d) => (
                  <span key={d} title={`Day ${d}: ${m.days[d] === true ? 'visited' : m.days[d] === false ? 'not visited' : 'no data'}`} className={`mr-1 inline-block w-6 rounded text-center ${m.days[d] === true ? 'bg-emerald-100 text-emerald-800' : m.days[d] === false ? 'bg-slate-100 text-slate-400' : 'bg-amber-50 text-amber-600'}`}>D{d}</span>
                ))}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                {m.spendStatus === 'ok' ? formatINR(m.spend) : <span className="text-xs text-amber-600">{m.spendStatus === 'invalid' ? 'invalid' : 'not recorded'}</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function MemberDrawer({ selection, onClose, eventName }) {
  useEffect(() => {
    if (!selection) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection, onClose]);
  if (!selection) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-ink/30" onClick={onClose} role="presentation">
      <aside
        className="flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl"
        onClick={(event) => event.stopPropagation()}
        role="dialog" aria-modal="true" aria-label={selection.title}
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 p-5">
          <div>
            <p className="text-xs uppercase tracking-wide text-slate-500">Members</p>
            <h3 className="text-lg font-semibold text-ink">{selection.title}</h3>
            <p className="text-sm text-slate-500">{count(selection.members.length)} member{selection.members.length === 1 ? '' : 's'}{selection.note ? ` · ${selection.note}` : ''}</p>
          </div>
          <div className="flex gap-2">
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={() => downloadText(membersToCsv(selection.members), `${slug(eventName)}-${slug(selection.title)}.csv`, 'text/csv;charset=utf-8')} disabled={!selection.members.length}>Export CSV</button>
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={onClose} aria-label="Close">Close</button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-5"><MemberTable members={selection.members} /></div>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- main

const EMPTY_FILTERS = { search: '', attendance: 'all', day: 'all', spendRange: 'all' };

function AttendanceView({ data, eventName }) {
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [selection, setSelection] = useState(null);
  const [showQuality, setShowQuality] = useState(false);
  const pdfRoot = useRef(null);
  const [pdfStatus, setPdfStatus] = useState('');

  const base = useMemo(() => (data ? buildMembers(data.headers, data.rows) : null), [data]);
  const filtered = useMemo(() => (base ? applyFilters(base.members, filters) : []), [base, filters]);
  const m = useMemo(() => (base ? computeMetrics(filtered, base.columns) : null), [base, filtered]);
  const insights = useMemo(() => (m ? buildInsights(m) : []), [m]);
  const answers = useMemo(() => (m ? buildAnswers(m) : []), [m]);
  const filterActive = JSON.stringify(filters) !== JSON.stringify(EMPTY_FILTERS);

  const filtersLabel = useMemo(() => {
    const parts = [];
    if (filters.search) parts.push(`search “${filters.search}”`);
    if (filters.attendance !== 'all') parts.push(filters.attendance === 'unknown' ? 'attendance unknown' : filters.attendance);
    if (filters.day !== 'all') parts.push(filters.day === 'all3' ? 'attended all 3 days' : filters.day === 'none' ? 'attended no day' : `visited Day ${filters.day}`);
    if (filters.spendRange !== 'all') parts.push(filters.spendRange === 'missing' ? 'spending not recorded' : SPEND_BINS.find((b) => b.key === filters.spendRange)?.label);
    return parts.join(', ');
  }, [filters]);

  if (!data || !m) return <section className="card text-center text-slate-500">Loading analytics from Google Sheets…</section>;

  const { columns, quality, members: allMembers } = base;
  const missingColumns = Object.keys(COLUMN_LABELS).filter((key) => columns[key] === null);
  const select = (title, members, note) => setSelection({ title, members, note });
  const issues = qualityLines(quality);
  const setFilter = (key) => (event) => setFilters((current) => ({ ...current, [key]: event.target.value }));

  async function downloadPdf() {
    if (!pdfRoot.current || pdfStatus) return;
    setPdfStatus('Preparing PDF…');
    try {
      const checks = issues.length ? `${issues.length} data check${issues.length === 1 ? '' : 's'} flagged` : 'all data checks passed';
      await exportDashboardPdf(pdfRoot.current, {
        filename: `${slug(eventName)}-event-analytics.pdf`,
        title: `${eventName} — event analytics`,
        subtitle: `${data.sheet.provider === 'zoho' ? 'Zoho Sheet' : 'Google Sheet'} “${data.sheet.title}” (tab “${data.sheet.tab}”) · ${quality.totalRows} rows read · ${quality.analyzedMembers} unique members analysed · ${checks}${filterActive ? ` · filters: ${filtersLabel}` : ''}`,
        onProgress: (done, total) => setPdfStatus(`Preparing PDF… ${Math.round((done / total) * 100)}%`),
      });
    } catch (caught) {
      window.alert(`Could not create the PDF: ${caught.message}`);
    } finally {
      setPdfStatus('');
    }
  }

  function downloadReport() {
    const html = buildReportHtml({ eventName, sheet: data.sheet, metrics: m, insights, quality, answers, filtersLabel });
    downloadText(html, `${slug(eventName)}-analytics-report.html`, 'text/html;charset=utf-8');
  }

  // ---- derived chart data
  const attendanceData = [
    { key: 'Present', label: 'Present', value: m.present.length, color: ATT_COLORS.Present, members: m.present },
    { key: 'Absent', label: 'Absent', value: m.absent.length, color: ATT_COLORS.Absent, members: m.absent },
    ...(m.unknownAttendance.length ? [{ key: 'Unknown', label: 'Unknown / invalid', value: m.unknownAttendance.length, color: ATT_COLORS.Unknown, members: m.unknownAttendance }] : []),
  ];
  const daysAttendedData = [
    { key: '3', label: 'All 3 days', value: m.byDaysAttended[3].length, color: COLORS.s1, members: m.byDaysAttended[3] },
    { key: '2', label: '2 days', value: m.byDaysAttended[2].length, color: COLORS.s3, members: m.byDaysAttended[2] },
    { key: '1', label: '1 day', value: m.byDaysAttended[1].length, color: COLORS.s4, members: m.byDaysAttended[1] },
    { key: '0', label: 'No day', value: m.byDaysAttended[0].length, color: COLORS.muted, members: m.byDaysAttended[0] },
  ];
  const hasMissingDays = DAYS.some((d) => m.dayMissing[d].length);
  const bestDay = m.rankedDays[0]; const worstDay = m.rankedDays[m.rankedDays.length - 1];
  const dayTrendDelta = m.dayCounts[0].count ? (m.dayCounts[2].count - m.dayCounts[0].count) / m.dayCounts[0].count : 0;
  const topBin = [...m.bins].sort((a, b) => b.members.length - a.members.length)[0];
  const topRevenueBin = [...m.bins].sort((a, b) => b.revenue - a.revenue)[0];
  const topParticipation = [...m.participation].sort((a, b) => b.members.length - a.members.length)[0];

  return (
    <div className="space-y-6" ref={pdfRoot}>
      {/* ---------------- header */}
      <section className="card space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-semibold text-ink">Attendance, participation & spending</h3>
            <p className="text-sm text-slate-500">Event-specific view: attendance status, Day 1–3 visits and money spent.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={() => downloadText(membersToCsv(filtered), `${slug(eventName)}-members${filterActive ? '-filtered' : ''}.csv`, 'text/csv;charset=utf-8')} disabled={!filtered.length}>Export {filterActive ? 'filtered ' : ''}CSV / Excel</button>
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={downloadReport}>Report (HTML)</button>
            <button type="button" className="button px-3 py-2 text-sm" onClick={downloadPdf} disabled={Boolean(pdfStatus) || !m.total}>{pdfStatus || 'Download PDF'}</button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-slate-50 px-4 py-3 text-sm">
          <span><strong className="tabular-nums">{count(quality.totalRows)}</strong> sheet rows read</span>
          <span><strong className="tabular-nums">{count(quality.analyzedMembers)}</strong> unique members analyzed</span>
          {quality.duplicateRows.length > 0 && <span className="text-amber-700">{quality.duplicateRows.length} duplicate rows excluded</span>}
          {quality.blankRows > 0 && <span className="text-slate-500">{quality.blankRows} blank rows skipped</span>}
          <button type="button" onClick={() => setShowQuality((v) => !v)} className={`ml-auto font-semibold ${issues.length ? 'text-amber-700' : 'text-emerald-700'} hover:underline`}>
            {issues.length ? `${issues.length} data check${issues.length === 1 ? '' : 's'} need attention` : '✓ All data checks passed'} {showQuality ? '▲' : '▼'}
          </button>
        </div>
        {showQuality && (
          <div className="rounded-xl border border-slate-200 p-4 text-sm">
            <p className="font-semibold text-ink">Data quality</p>
            <p className="mt-1 text-slate-500">Checked: duplicate emails (later rows excluded so nobody is double-counted), shared phone numbers, email format, attendance values (Present/Absent), day values (Yes/No), spending values (missing vs ₹0), negative amounts, and Absent-but-visited contradictions.</p>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
              {issues.length ? issues.map((line) => <li key={line}>{line}</li>) : <li className="text-emerald-700">No issues found in {quality.analyzedMembers} rows.</li>}
            </ul>
          </div>
        )}
        {missingColumns.length > 0 && (
          <p className="rounded-xl bg-amber-50 p-3 text-sm text-amber-800">
            Columns not found in the sheet: <strong>{missingColumns.map((key) => COLUMN_LABELS[key]).join(', ')}</strong>. Charts that need them are hidden. Found headers: {data.headers.filter(Boolean).join(', ') || 'none'}.
          </p>
        )}

        {/* ---------------- filters */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto] lg:items-end">
          <div>
            <label className="label" htmlFor="ea-search">Search members</label>
            <input id="ea-search" className="input" type="search" placeholder="Name, email or phone" value={filters.search} onChange={setFilter('search')} />
          </div>
          {m.has.attendance && (
            <div>
              <label className="label" htmlFor="ea-att">Attendance</label>
              <select id="ea-att" className="input" value={filters.attendance} onChange={setFilter('attendance')}>
                <option value="all">All</option><option value="Present">Present</option><option value="Absent">Absent</option>
                {quality.invalidAttendance.length + quality.missingAttendance > 0 && <option value="unknown">Unknown / invalid</option>}
              </select>
            </div>
          )}
          {m.has.days && (
            <div>
              <label className="label" htmlFor="ea-day">Attendance day</label>
              <select id="ea-day" className="input" value={filters.day} onChange={setFilter('day')}>
                <option value="all">All days</option>
                {DAYS.filter((d) => columns[`day${d}`] !== null).map((d) => <option key={d} value={String(d)}>Visited Day {d}</option>)}
                <option value="all3">Attended all 3 days</option><option value="none">Attended no day</option>
              </select>
            </div>
          )}
          {m.has.spend && (
            <div>
              <label className="label" htmlFor="ea-spend">Spending range</label>
              <select id="ea-spend" className="input" value={filters.spendRange} onChange={setFilter('spendRange')}>
                <option value="all">All ranges</option>
                {SPEND_BINS.map((bin) => <option key={bin.key} value={bin.key}>{bin.label}</option>)}
                <option value="missing">Not recorded / invalid</option>
              </select>
            </div>
          )}
          <button type="button" className="button-secondary h-[42px] px-3 text-sm" onClick={() => setFilters(EMPTY_FILTERS)} disabled={!filterActive}>Reset</button>
        </div>
        {filterActive && (
          <p className="text-sm text-slate-600">
            Showing <strong>{count(filtered.length)}</strong> of {count(allMembers.length)} members ({filtersLabel}). Every number and chart below reflects this filter.
          </p>
        )}

        <nav className="flex flex-wrap gap-2 text-sm" aria-label="Analytics sections">
          {[['ea-attendance', 'Attendance', m.has.attendance || m.has.days], ['ea-participation', 'Participation', m.has.days], ['ea-financial', 'Financial', m.has.spend], ['ea-advanced', 'Deeper analysis', true]]
            .filter(([, , show]) => show)
            .map(([id, label]) => <a key={id} href={`#${id}`} className="rounded-lg bg-mist px-3 py-1.5 font-medium text-brand hover:underline">{label}</a>)}
        </nav>
      </section>

      {!m.total ? (
        <section className="card text-center text-slate-500">No members match these filters. <button type="button" className="font-semibold text-brand hover:underline" onClick={() => setFilters(EMPTY_FILTERS)}>Reset filters</button></section>
      ) : (
        <>
          {/* ---------------- KPIs */}
          <section data-pdf-block className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Kpi label="Registered members" value={count(m.total)} sub={filterActive ? `of ${count(allMembers.length)} total` : 'unique by email'} />
            {m.has.attendance && <>
              <Kpi label="Present" value={count(m.present.length)} sub={pct(m.present.length, m.total, 1)} />
              <Kpi label="Absent" value={count(m.absent.length)} sub={pct(m.absent.length, m.total, 1)} />
              <Kpi label="Attendance rate" value={pct(m.present.length, m.total, 1)} sub={m.unknownAttendance.length ? `${m.unknownAttendance.length} unknown` : 'present ÷ registered'} />
            </>}
            {m.has.days && <>
              {DAYS.map((d) => <Kpi key={d} label={`Day ${d} visitors`} value={columns[`day${d}`] === null ? '—' : count(m.dayVisitors[d].length)} sub={columns[`day${d}`] === null ? 'column missing' : pct(m.dayVisitors[d].length, m.total, 1)} />)}
              <Kpi label="Attended all 3 days" value={count(m.byDaysAttended[3].length)} sub={pct(m.byDaysAttended[3].length, m.total, 1)} />
              <Kpi label="Attended only 1 day" value={count(m.byDaysAttended[1].length)} sub={pct(m.byDaysAttended[1].length, m.total, 1)} />
            </>}
            {m.has.spend && <>
              <Kpi label="Total money spent" value={formatINR(m.revenue)} sub={m.missingSpend.length ? `${m.missingSpend.length} not recorded` : `${m.withSpend.length} members`} />
              <Kpi label="Avg spend per member" value={formatINR(m.avgSpend)} sub={`median ${formatINR(m.medianSpend)}`} />
              <Kpi label="Highest spender" value={m.topSpenders[0]?.name || '—'} sub={m.topSpenders.length ? `${formatINR(m.maxSpend)}${m.topSpenders.length > 1 ? ` · tied with ${m.topSpenders.length - 1}` : ''}` : ''} />
            </>}
          </section>

          {/* ---------------- automated insights */}
          <section data-pdf-block className="card">
            <h3 className="font-semibold text-ink">What the data says</h3>
            <p className="text-xs text-slate-500">Generated from the current sheet data{filterActive ? ' and filters' : ''}.</p>
            <ul className="mt-3 space-y-2">
              {insights.map((line) => (
                <li key={line} className="flex gap-2 text-sm text-slate-700"><span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />{line}</li>
              ))}
            </ul>
          </section>

          {/* ---------------- attendance */}
          {(m.has.attendance || m.has.days) && (
            <section className="space-y-4">
              <SectionHeader id="ea-attendance" title="Attendance analytics" description="Who came, and on which days. Click any slice, bar or point to see the members behind it." />
              <div className="grid gap-4 lg:grid-cols-2">
                {m.has.attendance && (
                  <ChartCard
                    title="Present vs absent" question="How many registered members actually showed up?"
                    insight={`${pct(m.present.length, m.total)} of registered members were present (${m.present.length} of ${m.total}); ${m.absent.length} did not attend.`}
                  >
                    <Donut data={attendanceData} centerValue={pct(m.present.length, m.total)} centerLabel="present" ariaLabel="Present versus absent members" onSelect={(d) => select(`${d.label} members`, d.members)} />
                  </ChartCard>
                )}
                {m.has.days && (
                  <ChartCard
                    title="Day-wise attendance" question="How many were present and absent on each day?"
                    insight={bestDay && `${DAYS.map((d) => `Day ${d}: ${m.dayVisitors[d].length} present, ${m.dayNotVisited[d].length} absent`).join(' · ')}. ${bestDay.count === worstDay.count
                      ? `Every day had the same attendance (${bestDay.count}).`
                      : `Day ${m.rankedDays.filter((d) => d.count === bestDay.count).map((d) => d.day).join(' & Day ')} had the most present (${bestDay.count}); Day ${worstDay.day} had the most absent (${m.dayNotVisited[worstDay.day].length}).`}`}
                  >
                    <Columns
                      categories={DAYS.map((d) => `Day ${d}`)}
                      series={[
                        { key: 'visited', label: 'Present', color: ATT_COLORS.Present, values: DAYS.map((d) => m.dayVisitors[d].length) },
                        { key: 'not', label: 'Absent', color: ATT_COLORS.Absent, values: DAYS.map((d) => m.dayNotVisited[d].length) },
                      ]}
                      tipTotal={m.total}
                      onSelect={(i, key) => select(`Day ${DAYS[i]} · ${key === 'visited' ? 'present' : 'absent'}`, key === 'visited' ? m.dayVisitors[DAYS[i]] : m.dayNotVisited[DAYS[i]])}
                    />
                    <div className="mt-3"><Legend items={[{ label: 'Present (visited)', color: ATT_COLORS.Present }, { label: 'Absent (not visited)', color: ATT_COLORS.Absent }]} /></div>
                  </ChartCard>
                )}
                {m.has.days && (
                  <ChartCard
                    title="Visited vs not visited, per day" question="What share of members came each day?"
                    insight={`${DAYS.map((d) => `Day ${d}: ${pct(m.dayVisitors[d].length, m.total)} present, ${pct(m.dayNotVisited[d].length, m.total)} absent`).join(' · ')}.${hasMissingDays ? ' Hatched segments are blank cells in the sheet.' : ''}`}
                  >
                    <Columns
                      stacked
                      categories={DAYS.map((d) => `Day ${d}`)}
                      series={[
                        { key: 'visited', label: 'Present', color: ATT_COLORS.Present, values: DAYS.map((d) => m.dayVisitors[d].length) },
                        { key: 'not', label: 'Absent', color: ATT_COLORS.Absent, values: DAYS.map((d) => m.dayNotVisited[d].length) },
                        ...(hasMissingDays ? [{ key: 'missing', label: 'No data', color: '#f1f5f9', pattern: MISSING_PATTERN, textColor: '#475569', values: DAYS.map((d) => m.dayMissing[d].length) }] : []),
                      ]}
                      onSelect={(i, key) => {
                        const day = DAYS[i];
                        const list = key === 'visited' ? m.dayVisitors[day] : key === 'not' ? m.dayNotVisited[day] : m.dayMissing[day];
                        select(`Day ${day} · ${key === 'visited' ? 'present' : key === 'not' ? 'absent' : 'no data'}`, list);
                      }}
                    />
                    <div className="mt-3"><Legend items={[{ label: 'Present (visited)', color: ATT_COLORS.Present }, { label: 'Absent (not visited)', color: ATT_COLORS.Absent }, ...(hasMissingDays ? [{ label: 'No data', color: '#f1f5f9', pattern: MISSING_PATTERN }] : [])]} /></div>
                  </ChartCard>
                )}
                {m.has.days && (
                  <ChartCard
                    title="Days attended per member" question="How committed were members across the event?"
                    insight={`${m.byDaysAttended[3].length} member${m.byDaysAttended[3].length === 1 ? '' : 's'} (${pct(m.byDaysAttended[3].length, m.total)}) came all 3 days, ${m.byDaysAttended[2].length} came 2 days, ${m.byDaysAttended[1].length} came once and ${m.byDaysAttended[0].length} never came.`}
                  >
                    <Donut data={daysAttendedData} centerValue={(m.byDaysAttended.reduce((s, g, i) => s + g.length * i, 0) / m.total).toFixed(1)} centerLabel="avg days" ariaLabel="Members by number of days attended" onSelect={(d) => select(`Attended ${d.label.toLowerCase()}`, d.members)} />
                  </ChartCard>
                )}
                {m.has.days && (
                  <ChartCard
                    title="Attendance trend" question="Did attendance grow or fall over the event?" className="lg:col-span-2"
                    insight={dayTrendDelta === 0 ? 'Attendance was the same on Day 1 and Day 3.' : `Attendance ${dayTrendDelta < 0 ? 'fell' : 'rose'} ${Math.abs(dayTrendDelta * 100).toFixed(0)}% from Day 1 (${m.dayCounts[0].count}) to Day 3 (${m.dayCounts[2].count}).`}
                  >
                    <div className="mx-auto max-w-2xl">
                      <LineChart points={DAYS.map((d) => ({ label: `Day ${d}`, value: m.dayVisitors[d].length }))} total={m.total} onSelect={(i) => select(`Visited Day ${DAYS[i]}`, m.dayVisitors[DAYS[i]])} />
                    </div>
                  </ChartCard>
                )}
              </div>
            </section>
          )}

          {/* ---------------- participation */}
          {m.has.days && (
            <section className="space-y-4">
              <SectionHeader id="ea-participation" title="Member participation" description="Every member falls into exactly one pattern, so the counts add up to the total." />
              <ChartCard
                title="Participation patterns" question="Which combination of days did members attend?"
                insight={`The most common pattern was “${topParticipation.label}” with ${topParticipation.members.length} member${topParticipation.members.length === 1 ? '' : 's'} (${pct(topParticipation.members.length, m.total)}).`}
              >
                <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                  <HBars
                    data={m.participation.map((p, i) => ({ key: p.key, label: p.label, value: p.members.length, color: p.key === '000' ? COLORS.muted : SERIES[i % SERIES.length], members: p.members }))}
                    total={m.total}
                    onSelect={(d) => select(d.label, d.members)}
                  />
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="min-w-full text-sm">
                      <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500"><tr><th className="px-3 py-2">Pattern</th><th className="whitespace-nowrap px-3 py-2">D1 D2 D3</th><th className="px-3 py-2 text-right">Members</th><th className="px-3 py-2 text-right">%</th></tr></thead>
                      <tbody className="divide-y divide-slate-100">
                        {m.participation.map((p) => (
                          <tr key={p.key} className="cursor-pointer hover:bg-slate-50" onClick={() => select(p.label, p.members)}>
                            <td className="px-3 py-2 font-medium text-ink">{p.label}</td>
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-xs text-slate-500">{p.key.split('').map((bit) => (bit === '1' ? '●' : '○')).join('  ')}</td>
                            <td className="px-3 py-2 text-right tabular-nums">{p.members.length}</td>
                            <td className="px-3 py-2 text-right tabular-nums text-slate-500">{pct(p.members.length, m.total, 1)}</td>
                          </tr>
                        ))}
                        <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2">Total</td><td /><td className="px-3 py-2 text-right tabular-nums">{m.participation.reduce((s, p) => s + p.members.length, 0)}</td><td className="px-3 py-2 text-right">100%</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </ChartCard>
            </section>
          )}

          {/* ---------------- financial */}
          {m.has.spend && (
            <section className="space-y-4">
              <SectionHeader id="ea-financial" title="Financial analytics" description={`Based on ${m.withSpend.length} member${m.withSpend.length === 1 ? '' : 's'} with spending recorded${m.missingSpend.length ? `; ${m.missingSpend.length} with no/invalid value are excluded (not counted as ₹0)` : ''}.`} />
              <div data-pdf-block className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Kpi label="Total money spent" value={formatINR(m.revenue)} />
                <Kpi label="Avg per present member" value={formatINR(m.avgPresentSpend)} sub={`${m.presentWithSpend.length} present with data`} />
                <Kpi label="Members who spent ₹0" value={count(m.zeroSpend.length)} sub="recorded as zero" />
                <Kpi label="Spending not recorded" value={count(m.missingSpend.length)} sub="blank or invalid cell" tone={m.missingSpend.length ? 'text-amber-600' : 'text-ink'} />
              </div>
              <div className="grid gap-4 lg:grid-cols-2">
                <ChartCard
                  title="Members per spending range" question="How is spending distributed across members?"
                  insight={topBin?.members.length ? `Most members (${topBin.members.length}) spent ${topBin.label}; ${pct(m.over2000.length, m.withSpend.length)} spent more than ₹2,000.` : null}
                >
                  <Columns
                    categories={m.bins.map((b) => b.label)}
                    series={[{ key: 'members', label: 'Members', color: COLORS.s3, values: m.bins.map((b) => b.members.length) }]}
                    tipTotal={m.withSpend.length}
                    onSelect={(i) => select(`Spent ${m.bins[i].label}`, m.bins[i].members)}
                  />
                </ChartCard>
                <ChartCard
                  title="Share of total spending by range" question="Which spending group brings in the most money?"
                  insight={topRevenueBin?.revenue ? `Members spending ${topRevenueBin.label} contributed the most money: ${formatINR(topRevenueBin.revenue)} (${pct(topRevenueBin.revenue, m.revenue)} of the total).` : null}
                >
                  <Donut
                    data={m.bins.map((b, i) => ({ key: b.key, label: b.label, value: b.revenue, color: SERIES[i], members: b.members }))}
                    format={formatINR} unit="money" centerValue={formatINR(m.revenue)} centerLabel="total spent" ariaLabel="Share of total spending by range"
                    onSelect={(d) => select(`Spent ${d.label}`, d.members)}
                  />
                </ChartCard>
                {m.has.attendance && (
                  <ChartCard
                    title="Present vs absent spending" question="Do attendees spend more than absentees?"
                    insight={m.avgAbsentSpend === null
                      ? `Present members spent ${formatINR(m.presentRevenue)} in total.`
                      : `Present members spent ${formatINR(m.avgPresentSpend)} on average (${formatINR(m.presentRevenue)} total) versus ${formatINR(m.avgAbsentSpend)} for absent members (${formatINR(m.absentRevenue)} total).`}
                  >
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <p className="mb-2 text-xs font-medium text-slate-500">Average per member</p>
                        <Columns height={160} categories={['Present', 'Absent']} format={formatINR}
                          series={[{ key: 'avg', label: 'Average', color: COLORS.s1, values: [m.avgPresentSpend || 0, m.avgAbsentSpend || 0] }]}
                          onSelect={(i) => select(i ? 'Absent members' : 'Present members', i ? m.absent : m.present)} />
                      </div>
                      <div>
                        <p className="mb-2 text-xs font-medium text-slate-500">Total spent</p>
                        <Columns height={160} categories={['Present', 'Absent']} format={formatINR}
                          series={[{ key: 'total', label: 'Total', color: COLORS.s2, values: [m.presentRevenue, m.absentRevenue] }]}
                          tipTotal={m.revenue}
                          onSelect={(i) => select(i ? 'Absent members' : 'Present members', i ? m.absent : m.present)} />
                      </div>
                    </div>
                  </ChartCard>
                )}
                {m.has.days && (
                  <ChartCard
                    title="Spending by days attended" question="Do members who come more often spend more?"
                    insight={(() => {
                      const groups = m.spendByDays.filter((g) => g.count);
                      if (groups.length < 2) return null;
                      return `Average spend: ${groups.map((g) => `${g.days} day${g.days === 1 ? '' : 's'} ${formatINR(g.avg)}`).join(' → ')}.${m.correlation !== null ? ` Correlation r = ${m.correlation.toFixed(2)}.` : ''}`;
                    })()}
                  >
                    <Columns
                      categories={m.spendByDays.map((g) => (g.days === 0 ? 'No day' : `${g.days} day${g.days === 1 ? '' : 's'}`))}
                      format={formatINR}
                      series={[{ key: 'avg', label: 'Average spend', color: COLORS.s7, values: m.spendByDays.map((g) => g.avg || 0) }]}
                      onSelect={(i) => select(`Attended ${i === 0 ? 'no day' : `${i} day${i === 1 ? '' : 's'}`}`, m.byDaysAttended[i])}
                    />
                  </ChartCard>
                )}
                <ChartCard
                  title="Spending by member" question="How much did each member spend? (highest first)" className="lg:col-span-2"
                  insight={m.sortedBySpend.length ? `The top 10 spenders account for ${pct(m.top10.reduce((s, x) => s + x.spend, 0), m.revenue)} of all money spent.` : null}
                >
                  <HBars
                    data={m.sortedBySpend.map((x) => ({ key: x.id, label: x.name, value: x.spend, color: x.attendance === 'Absent' ? COLORS.s2 : COLORS.s1, sub: `${x.attendance || 'Unknown'} · ${x.daysAttended} day${x.daysAttended === 1 ? '' : 's'} · ${spendBin(x.spend)?.label || ''}`, members: [x] }))}
                    format={formatINR} total={m.revenue} maxHeight={420}
                    onSelect={(d) => select(d.label, d.members)}
                  />
                  {m.has.attendance && <div className="mt-3"><Legend items={[{ label: 'Present', color: COLORS.s1 }, { label: 'Absent', color: COLORS.s2 }]} /></div>}
                </ChartCard>
                <ChartCard title="Top 10 highest spenders" question="Who spent the most?"><MemberTable members={m.top10} compact rank /></ChartCard>
                <ChartCard title="Bottom 10 spenders" question="Who spent the least (including ₹0)?"><MemberTable members={m.bottom10} compact rank /></ChartCard>
              </div>
            </section>
          )}

          {/* ---------------- deeper analysis */}
          <section className="space-y-4">
            <SectionHeader id="ea-advanced" title="Deeper analysis" description="Direct answers to the key questions, computed from the data." />
            <div data-pdf-block className="grid gap-3 md:grid-cols-2">
              {answers.map((item) => (
                <div key={item.q} className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-sm font-semibold text-ink">{item.q}</p>
                  <p className="mt-1 text-sm text-slate-700">{item.a}</p>
                </div>
              ))}
            </div>
            {m.has.days && m.mostEngaged.length > 0 && (
              <ChartCard title="Most engaged members" question="Members who attended all 3 days, by amount spent">
                <MemberTable members={m.mostEngaged} compact rank />
              </ChartCard>
            )}
          </section>
        </>
      )}

      <MemberDrawer selection={selection} onClose={() => setSelection(null)} eventName={eventName} />
    </div>
  );
}


// ---------------------------------------------------------------- container: loads the sheet, picks a view

// The attendance view only makes sense when the sheet has day-visit columns or a real
// Present/Absent column; every other sheet gets the automatic, column-agnostic analysis.
function attendanceFits(data) {
  if (!data?.rows?.length) return false;
  const { columns, quality } = buildMembers(data.headers, data.rows);
  const hasDays = DAYS.some((d) => columns[`day${d}`] !== null);
  const validAttendance = columns.attendance !== null && quality.invalidAttendance.length <= quality.analyzedMembers * 0.2;
  return hasDays || validAttendance;
}

export function EventAnalytics({ eventId, eventName }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('');
  const [view, setView] = useState(null); // null = choose automatically

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = tab ? `?${new URLSearchParams({ tab })}` : '';
      setData(await api(`/events/${eventId}/google-sheet/data${query}`));
      setError('');
    } catch (caught) {
      setError(caught.message);
    } finally {
      setLoading(false);
    }
  }, [eventId, tab]);

  useEffect(() => {
    load();
    const timer = setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  // Find the real header row (sheets may start with a title/metadata block).
  const sheet = useMemo(() => (data ? { ...data, ...locateHeader(data.headers, data.rows) } : null), [data]);
  const fits = useMemo(() => attendanceFits(sheet), [sheet]);
  const activeView = view === 'attendance' && !fits ? 'auto' : view || (fits ? 'attendance' : 'auto');

  if (error && !data) {
    return (
      <section className="card border-rose-200 bg-rose-50 text-rose-800">
        <p className="font-semibold">Could not load data from Google Sheets</p>
        <p className="mt-1 text-sm">{error}</p>
        <button type="button" className="button-danger mt-3" onClick={load}>Try again</button>
      </section>
    );
  }
  if (!data) return <section className="card text-center text-slate-500">Loading analytics from Google Sheets…</section>;

  return (
    <div className="space-y-6">
      <section className="card">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-ink">Event analytics</h2>
            <p className="text-sm text-slate-500">
              From {data.sheet.provider === 'zoho' ? 'Zoho Sheet' : 'Google Sheet'} <strong className="text-ink">{data.sheet.title}</strong> ·{' '}
              <a href={data.sheet.url} target="_blank" rel="noreferrer" className="font-semibold text-brand hover:underline">Open sheet ↗</a>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Updated {new Date(data.fetchedAt).toLocaleTimeString()} · refreshes every {REFRESH_MS / 1000}s
              {error && <span className="text-rose-600"> · last refresh failed: {error}</span>}
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            {data.sheet.tabs?.length > 1 && (
              <div>
                <label className="label" htmlFor="ea-tab">Sheet tab</label>
                <select id="ea-tab" className="input py-2 text-sm" value={data.sheet.tab} onChange={(e) => { setTab(e.target.value); setView(null); }} disabled={loading}>
                  {data.sheet.tabs.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            )}
            <button type="button" className="button-secondary px-3 py-2 text-sm" onClick={load} disabled={loading}>{loading ? 'Refreshing…' : 'Refresh'}</button>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-1" role="tablist" aria-label="Analytics view">
          {[['attendance', 'Event attendance', fits], ['auto', 'Auto analysis (all columns)', true]].map(([key, label, enabled]) => (
            <button
              key={key} type="button" role="tab" aria-selected={activeView === key} disabled={!enabled}
              title={enabled ? undefined : 'Needs Day 1–3 or Present/Absent columns'}
              onClick={() => setView(key)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${activeView === key ? 'bg-mist text-brand' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {label}
            </button>
          ))}
          {!fits && <span className="ml-2 text-xs text-slate-500">This tab has no attendance/day columns, so it is analysed automatically.</span>}
          {sheet.headerRow > 1 && <span className="ml-2 text-xs text-slate-500">Headers found on row {sheet.headerRow}; the {sheet.headerRow - 1} row{sheet.headerRow - 1 === 1 ? '' : 's'} above (title/notes) are skipped.</span>}
        </div>
      </section>

      {activeView === 'attendance'
        ? <AttendanceView key={`att-${data.sheet.tab}`} data={sheet} eventName={eventName} />
        : <AutoAnalytics key={`auto-${data.sheet.tab}`} data={sheet} eventName={eventName} />}
    </div>
  );
}
