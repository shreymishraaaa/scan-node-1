'use client';

import { useEffect, useRef, useState } from 'react';

// Validated categorical palette (fixed slot order). See dataviz reference palette.
export const COLORS = {
  s1: '#257de0', s2: '#f47230', s3: '#00b894', s4: '#f2a600', s5: '#ee7fac', s6: '#008a17', s7: '#6a4ce2', s8: '#ec4647',
  muted: '#cbd5e1', faint: '#e2e8f0',
};
export const SERIES = [COLORS.s1, COLORS.s2, COLORS.s3, COLORS.s4, COLORS.s5, COLORS.s6, COLORS.s7, COLORS.s8];

// ---------------------------------------------------------------- sizing

// SVG charts draw at their real on-screen width (not a fixed viewBox that gets scaled down),
// so axis labels stay readable on a phone.
function useWidth(fallback) {
  const ref = useRef(null);
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => { const w = Math.round(entry.contentRect.width); if (w > 0) setWidth(w); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// ---------------------------------------------------------------- tooltip

export function useTip() {
  const [tip, setTip] = useState(null);
  const show = (content) => (event) => {
    const root = event.currentTarget.closest('[data-tip-root]');
    if (!root) return;
    const box = root.getBoundingClientRect();
    setTip({ content, x: event.clientX - box.left, y: event.clientY - box.top, width: box.width });
  };
  return { tip, show, hide: () => setTip(null) };
}

export function Tip({ tip }) {
  if (!tip) return null;
  // Keep the tooltip inside the chart on narrow screens: anchor left / centre / right.
  const shift = tip.x < 110 ? '0%' : tip.x > tip.width - 110 ? '-100%' : '-50%';
  return (
    <div
      className="pointer-events-none absolute z-20 max-w-[220px] rounded-lg bg-ink px-3 py-2 text-xs text-white shadow-lg"
      style={{ left: tip.x, top: tip.y - 10, transform: `translate(${shift}, -100%)` }}
      role="status"
    >
      {tip.content}
    </div>
  );
}

function TipBody({ color, label, lines }) {
  return (
    <>
      <div className="flex items-center gap-2 font-medium">
        {color && <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} aria-hidden="true" />}
        {label}
      </div>
      {lines.filter(Boolean).map((line) => <div key={line} className="text-slate-300">{line}</div>)}
    </>
  );
}

const share = (value, total) => (total ? `${((value / total) * 100).toFixed(1)}%` : '0%');

export function Legend({ items }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {items.map((item) => (
        <li key={item.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color, backgroundImage: item.pattern }} aria-hidden="true" />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- donut / pie

function arcPath(cx, cy, outer, inner, start, end) {
  const point = (radius, angle) => [cx + radius * Math.sin(angle), cy - radius * Math.cos(angle)];
  const large = end - start > Math.PI ? 1 : 0;
  const [x1, y1] = point(outer, start); const [x2, y2] = point(outer, end);
  const [x3, y3] = point(inner, end); const [x4, y4] = point(inner, start);
  return `M${x1} ${y1}A${outer} ${outer} 0 ${large} 1 ${x2} ${y2}L${x3} ${y3}A${inner} ${inner} 0 ${large} 0 ${x4} ${y4}Z`;
}

/** data: [{ key, label, value, color, members? }] */
export function Donut({ data, centerValue, centerLabel, onSelect, format = (v) => v, unit = 'members', ariaLabel }) {
  const { tip, show, hide } = useTip();
  const total = data.reduce((sum, d) => sum + d.value, 0);
  const visible = data.filter((d) => d.value > 0);
  const size = 190; const c = size / 2;
  // Legend beside the donut only when the card is wide enough for both; otherwise underneath it.
  const [ref, width] = useWidth(420);
  const sideBySide = width >= 470;
  let angle = 0;
  return (
    <div ref={ref} className={`relative flex items-center gap-4 ${sideBySide ? 'flex-row' : 'flex-col'}`} data-tip-root>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={ariaLabel} className="shrink-0">
        {!total && <circle cx={c} cy={c} r={72} fill="none" stroke={COLORS.faint} strokeWidth={34} />}
        {visible.map((d) => {
          const start = angle; angle += (d.value / total) * Math.PI * 2;
          const body = <TipBody color={d.color} label={d.label} lines={[`${format(d.value)} ${unit === 'money' ? '' : unit}`.trim(), `${share(d.value, total)} of total`, onSelect && 'Click to see members']} />;
          return visible.length === 1 ? (
            <circle key={d.key ?? d.label} cx={c} cy={c} r={72} fill="none" stroke={d.color} strokeWidth={34} className={onSelect ? 'cursor-pointer' : ''} onClick={() => onSelect?.(d)} onMouseMove={show(body)} onMouseLeave={hide} />
          ) : (
            <path
              key={d.key ?? d.label} d={arcPath(c, c, 90, 54, start, angle)} fill={d.color} stroke="#fff" strokeWidth={2}
              className={`transition-opacity hover:opacity-80 ${onSelect ? 'cursor-pointer' : ''}`}
              onClick={() => onSelect?.(d)} onMouseMove={show(body)} onMouseLeave={hide}
            />
          );
        })}
        <text x={c} y={c - 2} textAnchor="middle" className={`fill-ink font-bold ${String(centerValue ?? format(total)).length > 6 ? 'text-base' : 'text-2xl'}`}>{centerValue ?? format(total)}</text>
        <text x={c} y={c + 17} textAnchor="middle" className="fill-slate-500 text-[11px]">{centerLabel}</text>
      </svg>
      <ul className="w-full min-w-0 space-y-1.5 text-sm">
        {data.map((d) => (
          <li key={d.key ?? d.label}>
            <button type="button" disabled={!onSelect || !d.value} onClick={() => onSelect?.(d)} className="flex w-full items-start gap-2 rounded px-1 py-0.5 text-left enabled:hover:bg-slate-50">
              <span className="mt-1 h-3 w-3 shrink-0 rounded-sm" style={{ background: d.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 break-words text-ink">{d.label}</span>
              <span className="shrink-0 whitespace-nowrap tabular-nums text-slate-500">{format(d.value)} · {share(d.value, total)}</span>
            </button>
          </li>
        ))}
      </ul>
      <Tip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------- horizontal bars

/** data: [{ key, label, value, color?, sub? }] */
export function HBars({ data, onSelect, format = (v) => v, color = COLORS.s1, total, maxHeight }) {
  const { tip, show, hide } = useTip();
  const max = Math.max(1, ...data.map((d) => d.value));
  const whole = total ?? data.reduce((sum, d) => sum + d.value, 0);
  return (
    <div className="relative" data-tip-root>
      <ul className={`space-y-2.5 ${maxHeight ? 'overflow-y-auto pr-2' : ''}`} style={maxHeight ? { maxHeight } : undefined} data-pdf-expand={maxHeight ? '' : undefined}>
        {data.map((d) => (
          <li key={d.key ?? d.label}>
            <button
              type="button"
              disabled={!onSelect}
              onClick={() => onSelect?.(d)}
              onMouseMove={show(<TipBody color={d.color || color} label={d.label} lines={[format(d.value), whole ? `${share(d.value, whole)} of total` : '', d.sub, onSelect && 'Click to see members']} />)}
              onMouseLeave={hide}
              className="block w-full text-left enabled:cursor-pointer"
            >
              <div className="flex justify-between gap-3 text-sm">
                <span className="truncate text-ink">{d.label}</span>
                <span className="whitespace-nowrap tabular-nums text-slate-600">{format(d.value)}</span>
              </div>
              <div className="mt-1 h-2.5">
                <div className="h-full rounded-r" style={{ width: `${d.value > 0 ? Math.max(0.8, (d.value / max) * 100) : 0}%`, background: d.color || color }} />
              </div>
            </button>
          </li>
        ))}
      </ul>
      <Tip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------- vertical columns (grouped single / stacked)

const niceMax = (value) => {
  if (value <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * exp >= value / 4) * exp;
  return Math.ceil(value / step) * step;
};

/** categories: [label]; series: [{ key, label, color, values: [number], pattern? }] */
export function Columns({ categories, series, stacked = false, onSelect, format = (v) => v, height = 200, tipTotal }) {
  const { tip, show, hide } = useTip();
  const totals = categories.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] || 0), 0));
  const max = niceMax(stacked ? Math.max(...totals) : Math.max(...series.flatMap((s) => s.values)));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * max);
  return (
    <div className="relative" data-tip-root>
      <div className="flex gap-2">
        <div className="relative w-10 shrink-0 text-right text-[10px] tabular-nums text-slate-400" style={{ height }}>
          {ticks.map((t) => <span key={t} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(t / max) * 100}%`, transform: 'translateY(50%)' }}>{format(t)}</span>)}
        </div>
        <div className="relative flex-1" style={{ height }}>
          {ticks.map((t) => <div key={t} className="absolute inset-x-0 border-t border-slate-100" style={{ bottom: `${(t / max) * 100}%` }} />)}
          <div className="absolute inset-0 flex items-end justify-around gap-2 border-b border-slate-300">
            {categories.map((category, i) => (
              <div key={category} className="flex h-full max-w-24 flex-1 items-end justify-center gap-1">
                {stacked ? (
                  <div className="flex h-full w-full max-w-16 flex-col-reverse">
                    {series.map((s) => {
                      const value = s.values[i] || 0;
                      if (!value) return null;
                      return (
                        <button
                          key={s.key} type="button" disabled={!onSelect}
                          onClick={() => onSelect?.(i, s.key)}
                          onMouseMove={show(<TipBody color={s.color} label={`${category} · ${s.label}`} lines={[format(value), `${share(value, tipTotal ?? totals[i])} of ${category}`, onSelect && 'Click to see members']} />)}
                          onMouseLeave={hide}
                          className="flex w-full items-center justify-center border-t-2 border-white first:rounded-b-none last:rounded-t"
                          style={{ height: `${(value / max) * 100}%`, backgroundColor: s.color, backgroundImage: s.pattern }}
                          aria-label={`${category} ${s.label}: ${format(value)}`}
                        >
                          {value / max >= 0.07 && <span className="text-[11px] font-semibold tabular-nums" style={{ color: s.textColor || '#fff' }}>{format(value)}</span>}
                        </button>
                      );
                    })}
                  </div>
                ) : series.map((s) => {
                  const value = s.values[i] || 0;
                  return (
                    <button
                      key={s.key} type="button" disabled={!onSelect}
                      onClick={() => onSelect?.(i, s.key)}
                      onMouseMove={show(<TipBody color={s.color} label={series.length > 1 ? `${category} · ${s.label}` : category} lines={[format(value), tipTotal ? `${share(value, tipTotal)} of total` : '', onSelect && 'Click to see members']} />)}
                      onMouseLeave={hide}
                      className="relative w-full max-w-14 rounded-t transition-opacity hover:opacity-85"
                      style={{ height: `${(value / max) * 100}%`, minHeight: value ? 2 : 0, background: s.color }}
                      aria-label={`${category}: ${format(value)}`}
                    >
                      <span className="absolute left-1/2 -top-5 -translate-x-1/2 whitespace-nowrap text-center text-[10px] font-medium tabular-nums text-slate-700 sm:text-[11px]">{format(value)}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="ml-12 mt-1.5 flex justify-around gap-2">
        {categories.map((category) => <span key={category} className="min-w-0 max-w-24 flex-1 text-center text-[10px] leading-tight text-slate-500 [overflow-wrap:anywhere] sm:text-[11px]">{category}</span>)}
      </div>
      <Tip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------- line

/** points: [{ label, value, sub? }] */
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** "2026-11-25" -> "25 Nov"; other labels unchanged. */
function shortDate(label) {
  const m = String(label).match(ISO_DAY);
  return m ? `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]}` : label;
}
/** "2026-11-25" -> "25 Nov 2026"; other labels unchanged. */
function longDate(label) {
  const m = String(label).match(ISO_DAY);
  return m ? `${Number(m[3])} ${MONTH_NAMES[Number(m[2]) - 1]} ${m[1]}` : label;
}

export function LineChart({ points, color = COLORS.s1, onSelect, format = (v) => v, height = 200, total }) {
  const { tip, show, hide } = useTip();
  const [ref, width] = useWidth(420);
  const pad = { l: 44, r: 20, t: 24, b: 28 };
  const max = niceMax(Math.max(...points.map((p) => p.value)));
  // ISO dates ("2026-11-25") read better as "25 Nov"; the tooltip keeps the year.
  const axisLabels = points.map((p) => shortDate(p.label));
  const plotWidth = Math.max(1, width - pad.l - pad.r);
  const step = points.length > 1 ? plotWidth / (points.length - 1) : plotWidth;
  // Show every n-th label only, so neither the values nor the axis labels collide.
  const widest = Math.max(...axisLabels.map((label) => String(label).length)) * 6.5 + 12;
  const every = Math.max(1, Math.ceil(Math.max(30, widest) / step));
  const last = points.length - 1;
  // The last point is labelled too unless it would sit on top of the previous label.
  const labelled = (i) => i % every === 0 || (i === last && last % every >= Math.ceil(every / 2));
  const x = (i) => pad.l + (points.length === 1 ? (width - pad.l - pad.r) / 2 : (i / (points.length - 1)) * (width - pad.l - pad.r));
  const y = (v) => pad.t + (1 - v / max) * (height - pad.t - pad.b);
  const ticks = [0, 0.5, 1].map((t) => t * max);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${x(i)} ${y(p.value)}`).join(' ');
  return (
    <div ref={ref} className="relative" data-tip-root>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full" role="img" aria-label={`Trend: ${points.map((p) => `${p.label} ${format(p.value)}`).join(', ')}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke="#f1f5f9" />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" className="fill-slate-400 text-[10px]">{format(t)}</text>
          </g>
        ))}
        <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
        {points.map((p, i) => (
          <g key={p.label}>
            {labelled(i) && <text x={x(i)} y={y(p.value) - 12} textAnchor="middle" className="fill-ink text-[11px] font-semibold">{format(p.value)}</text>}
            {labelled(i) && <text x={x(i)} y={height - 8} textAnchor={i === 0 && points.length > 1 ? 'start' : i === last && points.length > 1 ? 'end' : 'middle'} className="fill-slate-500 text-[11px]">{axisLabels[i]}</text>}
            <circle cx={x(i)} cy={y(p.value)} r={5} fill={color} stroke="#fff" strokeWidth={2} />
            <circle
              cx={x(i)} cy={y(p.value)} r={16} fill="transparent" className={onSelect ? 'cursor-pointer' : ''}
              onClick={() => onSelect?.(i)}
              onMouseMove={show(<TipBody color={color} label={longDate(p.label)} lines={[format(p.value), total ? `${share(p.value, total)} of members` : '', p.sub, onSelect && 'Click to see members']} />)}
              onMouseLeave={hide}
            />
          </g>
        ))}
      </svg>
      <Tip tip={tip} />
    </div>
  );
}

// ---------------------------------------------------------------- scatter

/** points: [{ x, y, label }] */
export function Scatter({ points, xLabel, yLabel, formatX = (v) => v, formatY = (v) => v, color = COLORS.s1, onSelect, height = 260 }) {
  const { tip, show, hide } = useTip();
  const [ref, width] = useWidth(520);
  const pad = { l: 56, r: 16, t: 12, b: 40 };
  const xs = points.map((p) => p.x); const ys = points.map((p) => p.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)]; const [y0, y1] = [Math.min(0, ...ys), niceMax(Math.max(...ys))];
  const sx = (v) => pad.l + (x1 === x0 ? 0.5 : (v - x0) / (x1 - x0)) * (width - pad.l - pad.r);
  const sy = (v) => pad.t + (1 - (y1 === y0 ? 0.5 : (v - y0) / (y1 - y0))) * (height - pad.t - pad.b);
  const yTicks = [0, 0.5, 1].map((t) => y0 + t * (y1 - y0));
  const xTicks = [0, 0.5, 1].map((t) => x0 + t * (x1 - x0));
  return (
    <div ref={ref} className="relative" data-tip-root>
      <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block max-w-full" role="img" aria-label={`${yLabel} versus ${xLabel}, ${points.length} points`}>
        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={pad.l} x2={width - pad.r} y1={sy(t)} y2={sy(t)} stroke="#f1f5f9" />
            <text x={pad.l - 6} y={sy(t) + 3} textAnchor="end" className="fill-slate-400 text-[10px]">{formatY(t)}</text>
          </g>
        ))}
        {xTicks.map((t, i) => <text key={`x${t}`} x={sx(t)} y={height - 22} textAnchor={['start', 'middle', 'end'][i]} className="fill-slate-400 text-[10px]">{formatX(t)}</text>)}
        <text x={(pad.l + width - pad.r) / 2} y={height - 4} textAnchor="middle" className="fill-slate-500 text-[11px]">{xLabel}</text>
        {points.map((p, i) => (
          <circle
            // eslint-disable-next-line react/no-array-index-key
            key={i} cx={sx(p.x)} cy={sy(p.y)} r={5} fill={color} fillOpacity={0.7} stroke="#fff" strokeWidth={1.5}
            className={onSelect ? 'cursor-pointer' : ''} onClick={() => onSelect?.(p)}
            onMouseMove={show(<TipBody color={color} label={p.label} lines={[`${xLabel}: ${formatX(p.x)}`, `${yLabel}: ${formatY(p.y)}`]} />)}
            onMouseLeave={hide}
          />
        ))}
      </svg>
      <p className="-mt-1 text-[11px] text-slate-500">Vertical: {yLabel}</p>
      <Tip tip={tip} />
    </div>
  );
}
