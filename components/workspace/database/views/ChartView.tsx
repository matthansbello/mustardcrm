'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { formatNumber } from '@/lib/workspace/shared/query';
import type { PropertyDef } from '@/lib/workspace/shared/types';
import { arcPath, buildChartData, donutSlices, niceTicks, type ChartData } from '@/lib/workspace/shared/views/chart';
import { resolveChartConfig } from '@/lib/workspace/shared/views/config';
import { EmptyViewState, type ViewProps } from './shared';

const SURFACE = '#0b0d12'; // canvas: the 2px gap between adjacent fills
const GRID = '#242833';
const AXIS_TEXT = '#969dae';
const LABEL_TEXT = '#6b7283';

interface Tip {
  x: number;
  y: number;
  title: string;
  lines: { label: string; color: string; value: string }[];
}

/** Width of an element's content box (callback ref, so it works when the element mounts late). */
function useWidth(): [(el: HTMLElement | null) => void, number] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    if (!el) return;
    // contentRect excludes the figure's padding.
    const ro = new ResizeObserver(([entry]) => setW(Math.max(280, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Chart view (§8.1): bar (stacked when grouped), line (one line per group) or donut, drawn
 * in SVG. Every mark is focusable with a tooltip and an aria label, and a data table sits
 * underneath for screen readers and exact values.
 */
export function ChartView({ database, view, schema, rows, ctx }: ViewProps) {
  const cfg = useMemo(() => resolveChartConfig(database, view, schema), [database, view, schema]);
  const data = useMemo(() => buildChartData(rows, schema, cfg, ctx), [rows, schema, cfg, ctx]);
  const xProp = schema[cfg.xPropertyId];
  const yProp = cfg.yAggregation !== 'count' && cfg.yPropertyId ? schema[cfg.yPropertyId] : undefined;
  const [boxRef, width] = useWidth();
  const [tip, setTip] = useState<Tip | null>(null);

  const fmt = (v: number | null): string => {
    if (v === null) return '—';
    if (yProp && yProp.type === 'number') return formatNumber(v, yProp as Extract<PropertyDef, { type: 'number' }>) || String(v);
    return Number.isInteger(v) ? v.toLocaleString('en-US') : v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  };

  if (!xProp || !data) {
    return <EmptyViewState>Charts need a Select, Status, Person, Checkbox or Date property for the categories. Choose one in the view’s settings.</EmptyViewState>;
  }

  const title = `${data.measureLabel} by ${xProp.name}${cfg.groupPropertyId && cfg.chartType !== 'donut' && schema[cfg.groupPropertyId] ? `, split by ${schema[cfg.groupPropertyId].name}` : ''}`;
  const hasValues = data.values.some((s) => s.some((v) => v !== null && v !== 0));

  return (
    <figure ref={boxRef} className="rounded-lg border border-line bg-surface/40 p-3" aria-label={title}>
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-fg">{title}</span>
        <span className="text-[12px] text-fg-subtle">
          {data.rowCount} row{data.rowCount === 1 ? '' : 's'}
        </span>
      </figcaption>

      {!hasValues ? (
        <p className="py-12 text-center text-sm text-fg-subtle">{rows.length === 0 ? 'No rows match this view.' : 'Nothing to chart yet: no values for this measure.'}</p>
      ) : (
        <div className="relative" onMouseLeave={() => setTip(null)}>
          {cfg.chartType !== 'donut' && data.series.length > 1 && <Legend items={data.series} />}
          {cfg.chartType === 'donut' ? (
            <Donut data={data} width={width} fmt={fmt} onTip={setTip} />
          ) : (
            <Cartesian data={data} width={width} kind={cfg.chartType} fmt={fmt} xLabel={xProp.name} onTip={setTip} />
          )}
          {tip && (
            <div
              role="tooltip"
              className="pointer-events-none absolute z-20 min-w-[140px] max-w-[260px] rounded-md border border-line bg-surface-2 px-2.5 py-2 text-[12px] shadow-popover"
              style={{ left: Math.min(tip.x + 12, width - 200), top: Math.max(0, tip.y - 12) }}
            >
              <p className="mb-1 font-medium text-fg">{tip.title}</p>
              {tip.lines.map((l) => (
                <p key={l.label} className="flex items-center gap-2 text-fg-muted">
                  <span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: l.color }} />
                  <span className="min-w-0 flex-1 truncate">{l.label}</span>
                  <span className="tabular-nums text-fg">{l.value}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      )}

      <details className="mt-3 text-[12px]">
        <summary className="cursor-pointer text-fg-subtle hover:text-fg">Show data table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr className="border-b border-line text-fg-muted">
                <th scope="col" className="py-1 pr-3 font-medium">
                  {xProp.name}
                </th>
                {data.series.map((s) => (
                  <th key={s.key} scope="col" className="py-1 pr-3 text-right font-medium">
                    {s.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.categories.map((c, ci) => (
                <tr key={c.key} className="border-b border-line/60">
                  <th scope="row" className="py-1 pr-3 font-normal text-fg">
                    {c.label}
                  </th>
                  {data.series.map((s, si) => (
                    <td key={s.key} className="py-1 pr-3 text-right tabular-nums text-fg-muted">
                      {fmt(data.values[si][ci])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

function Legend({ items }: { items: { key: string; label: string; color: string }[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-fg-muted" aria-label="Legend">
      {items.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

function Cartesian({
  data,
  width,
  kind,
  fmt,
  xLabel,
  onTip,
}: {
  data: ChartData;
  width: number;
  kind: 'bar' | 'line';
  fmt: (v: number | null) => string;
  xLabel: string;
  onTip: (t: Tip | null) => void;
}) {
  const n = data.categories.length;
  const margin = { top: 12, right: 12, bottom: 0, left: 56 };
  const longest = Math.max(...data.categories.map((c) => c.label.length), 1);
  const minBand = kind === 'bar' ? Math.max(28, data.series.length > 1 ? 32 : 28) : 36;
  const plotW = Math.max(width - margin.left - margin.right, n * minBand);
  const band = plotW / Math.max(n, 1);
  const rotate = band < Math.min(longest * 6.5, 120);
  margin.bottom = rotate ? Math.min(96, 24 + longest * 4.5) : 40;
  const plotH = 260;
  const svgW = plotW + margin.left + margin.right;
  const svgH = plotH + margin.top + margin.bottom + 18;

  // Domain: stacked totals for bars (positives and negatives stack separately), raw for lines.
  let lo = 0;
  let hi = 0;
  data.categories.forEach((_, ci) => {
    if (kind === 'bar') {
      let pos = 0;
      let neg = 0;
      data.series.forEach((_, si) => {
        const v = data.values[si][ci] ?? 0;
        if (v >= 0) pos += v;
        else neg += v;
      });
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    } else {
      data.series.forEach((_, si) => {
        const v = data.values[si][ci];
        if (v !== null) {
          hi = Math.max(hi, v);
          lo = Math.min(lo, v);
        }
      });
    }
  });
  const ticks = niceTicks(lo, hi);
  const t0 = ticks[0];
  const t1 = ticks[ticks.length - 1];
  const y = (v: number) => margin.top + plotH - ((v - t0) / (t1 - t0 || 1)) * plotH;
  const cx = (ci: number) => margin.left + band * ci + band / 2;
  const singleSeries = data.series.length === 1;
  const tipFor = (ci: number, px: number, py: number): Tip => ({
    x: px,
    y: py,
    title: data.categories[ci].label,
    lines: data.series.map((s, si) => ({ label: s.label, color: singleSeries && kind === 'bar' ? barColor(ci, 0) : s.color, value: fmt(data.values[si][ci]) })),
  });
  function barColor(ci: number, si: number) {
    // One measure over option categories: bars wear the option colours.
    return singleSeries && data.categories[ci].color ? data.categories[ci].color : data.series[si].color;
  }

  return (
    <div className="overflow-x-auto">
      <svg width={svgW} height={svgH} role="img" aria-label={`${kind === 'bar' ? 'Bar' : 'Line'} chart of ${data.measureLabel} by ${xLabel}`} className="block">
        {/* Grid + y axis */}
        {ticks.map((t) => (
          <g key={t}>
            <line x1={margin.left} x2={margin.left + plotW} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth={t === 0 ? 1.5 : 1} />
            <text x={margin.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill={AXIS_TEXT} className="tabular-nums">
              {fmt(t)}
            </text>
          </g>
        ))}
        <text transform={`translate(12 ${margin.top + plotH / 2}) rotate(-90)`} textAnchor="middle" fontSize={11} fill={LABEL_TEXT}>
          {data.measureLabel}
        </text>

        {/* X labels */}
        {data.categories.map((c, ci) => (
          <text
            key={c.key}
            x={cx(ci)}
            y={margin.top + plotH + 14}
            fontSize={11}
            fill={AXIS_TEXT}
            textAnchor={rotate ? 'end' : 'middle'}
            transform={rotate ? `rotate(-40 ${cx(ci)} ${margin.top + plotH + 14})` : undefined}
          >
            {truncate(c.label, rotate ? 22 : Math.max(4, Math.floor(band / 6.5)))}
          </text>
        ))}
        <text x={margin.left + plotW / 2} y={svgH - 4} textAnchor="middle" fontSize={11} fill={LABEL_TEXT}>
          {xLabel}
        </text>

        {/* Hover bands (bigger than the marks) */}
        {data.categories.map((c, ci) => (
          <rect
            key={`band-${c.key}`}
            x={margin.left + band * ci}
            y={margin.top}
            width={band}
            height={plotH}
            fill="transparent"
            onMouseMove={(e) => {
              const box = (e.currentTarget.ownerSVGElement?.parentElement?.parentElement as HTMLElement | null)?.getBoundingClientRect();
              onTip(tipFor(ci, e.clientX - (box?.left ?? 0), e.clientY - (box?.top ?? 0)));
            }}
          />
        ))}

        {kind === 'bar'
          ? data.categories.map((c, ci) => {
              const bw = Math.min(56, band * (singleSeries ? 0.62 : 0.7));
              let pos = 0;
              let neg = 0;
              return data.series.map((s, si) => {
                const v = data.values[si][ci] ?? 0;
                if (!v) return null;
                const from = v >= 0 ? pos : neg;
                const to = from + v;
                if (v >= 0) pos = to;
                else neg = to;
                const top = y(Math.max(from, to));
                const h = Math.max(1, Math.abs(y(from) - y(to)));
                const label = `${c.label}${singleSeries ? '' : `, ${s.label}`}: ${fmt(data.values[si][ci])}`;
                return (
                  <rect
                    key={`${c.key}-${s.key}`}
                    x={cx(ci) - bw / 2}
                    y={top}
                    width={bw}
                    height={h}
                    rx={3}
                    fill={barColor(ci, si)}
                    stroke={SURFACE}
                    strokeWidth={data.series.length > 1 ? 2 : 0}
                    tabIndex={0}
                    role="graphics-symbol"
                    aria-label={label}
                    className="outline-none focus-visible:opacity-80"
                    style={{ pointerEvents: 'none' }}
                    onFocus={() => onTip(tipFor(ci, cx(ci), top))}
                    onBlur={() => onTip(null)}
                  />
                );
              });
            })
          : data.series.map((s, si) => {
              const pts = data.categories.map((_, ci) => ({ ci, v: data.values[si][ci] })).filter((p): p is { ci: number; v: number } => p.v !== null);
              const d = pts.map((p, i) => `${i ? 'L' : 'M'}${cx(p.ci)},${y(p.v)}`).join(' ');
              return (
                <g key={s.key}>
                  <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                  {pts.map((p) => (
                    <circle
                      key={p.ci}
                      cx={cx(p.ci)}
                      cy={y(p.v)}
                      r={4}
                      fill={s.color}
                      stroke={SURFACE}
                      strokeWidth={2}
                      tabIndex={0}
                      role="graphics-symbol"
                      aria-label={`${data.categories[p.ci].label}${singleSeries ? '' : `, ${s.label}`}: ${fmt(p.v)}`}
                      className="outline-none"
                      style={{ pointerEvents: 'none' }}
                      onFocus={() => onTip(tipFor(p.ci, cx(p.ci), y(p.v)))}
                      onBlur={() => onTip(null)}
                    />
                  ))}
                </g>
              );
            })}
      </svg>
    </div>
  );
}

function Donut({ data, width, fmt, onTip }: { data: ChartData; width: number; fmt: (v: number | null) => string; onTip: (t: Tip | null) => void }) {
  const values = data.values[0] ?? [];
  const slices = donutSlices(values);
  const total = slices.reduce((s, x) => s + x.value, 0);
  const size = Math.min(260, Math.max(180, width * 0.4));
  const r = size / 2 - 4;
  const inner = r * 0.62;
  const c = size / 2;
  const pct = (v: number) => `${Math.round((v / (total || 1)) * 1000) / 10}%`;
  const negatives = values.some((v) => v !== null && v < 0);
  return (
    <div className="flex flex-wrap items-center gap-6">
      <svg width={size} height={size} role="img" aria-label={`Donut chart of ${data.measureLabel}`} className="shrink-0">
        {slices.map((s) => {
          const cat = data.categories[s.index];
          const mid = (s.startAngle + s.endAngle) / 2;
          return (
            <path
              key={cat.key}
              d={arcPath(c, c, r, inner, s.startAngle, s.endAngle)}
              fill={cat.color}
              stroke={SURFACE}
              strokeWidth={slices.length > 1 ? 2 : 0}
              tabIndex={0}
              role="graphics-symbol"
              aria-label={`${cat.label}: ${fmt(s.value)} (${pct(s.value)})`}
              className="outline-none focus-visible:opacity-80"
              onMouseMove={(e) => {
                const box = (e.currentTarget.ownerSVGElement?.parentElement?.parentElement as HTMLElement | null)?.getBoundingClientRect();
                onTip({ x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0), title: cat.label, lines: [{ label: data.measureLabel, color: cat.color, value: `${fmt(s.value)} · ${pct(s.value)}` }] });
              }}
              onFocus={() =>
                onTip({ x: c + Math.sin(mid) * r, y: c - Math.cos(mid) * r, title: cat.label, lines: [{ label: data.measureLabel, color: cat.color, value: `${fmt(s.value)} · ${pct(s.value)}` }] })
              }
              onBlur={() => onTip(null)}
            />
          );
        })}
        <text x={c} y={c - 6} textAnchor="middle" fontSize={20} fontWeight={600} fill="#e8eaef" className="tabular-nums">
          {fmt(total)}
        </text>
        <text x={c} y={c + 14} textAnchor="middle" fontSize={11} fill={AXIS_TEXT}>
          {data.measureLabel === 'Count' ? 'Total' : data.measureLabel}
        </text>
      </svg>
      <ul className="min-w-[180px] flex-1 space-y-1 text-[12px]" aria-label="Legend">
        {data.categories.map((cat, i) => {
          const v = values[i];
          if (!v || v <= 0) return null;
          return (
            <li key={cat.key} className="flex items-center gap-2 text-fg-muted">
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: cat.color }} aria-hidden />
              <span className="min-w-0 flex-1 truncate text-fg">{cat.label}</span>
              <span className="tabular-nums">{fmt(v)}</span>
              <span className="w-12 text-right tabular-nums text-fg-subtle">{pct(v)}</span>
            </li>
          );
        })}
        {negatives && <li className="pt-1 text-fg-subtle">Negative values aren’t shown in a donut; see the data table.</li>}
      </ul>
    </div>
  );
}
