/**
 * Timeline (Gantt) view geometry: the visible date range, the header scale for each zoom
 * level, bar rectangles and dependency arrows. Pure functions over `YYYY-MM-DD` days.
 */
import { addMonths, startOfWeek } from './calendar';
import { addDays, daysBetween, maxDay, minDay } from './dates';

export type TimelineZoom = 'day' | 'week' | 'month' | 'quarter';
export const TIMELINE_ZOOMS: readonly TimelineZoom[] = ['day', 'week', 'month', 'quarter'];

/** Horizontal scale per zoom level. */
export const PX_PER_DAY: Record<TimelineZoom, number> = { day: 48, week: 20, month: 6, quarter: 2.5 };

/** Empty space around the data (days) and the minimum range shown, per zoom. */
const PADDING_DAYS: Record<TimelineZoom, number> = { day: 7, week: 21, month: 45, quarter: 120 };
const MIN_RANGE_DAYS: Record<TimelineZoom, number> = { day: 35, week: 112, month: 365, quarter: 730 };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

function startOfMonth(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

function startOfQuarter(day: string): string {
  const m = Number(day.slice(5, 7));
  return `${day.slice(0, 4)}-${pad(Math.floor((m - 1) / 3) * 3 + 1)}-01`;
}

/** Start of the zoom's natural period containing `day` (so the grid lines up). */
export function periodStart(day: string, zoom: TimelineZoom): string {
  if (zoom === 'day') return day;
  if (zoom === 'week') return startOfWeek(day);
  if (zoom === 'month') return startOfMonth(day);
  return startOfQuarter(day);
}

/** Inclusive range of days the grid shows: today and every span, padded, period-aligned. */
export function timelineRange(spans: { startDay: string; endDay: string }[], today: string, zoom: TimelineZoom): { start: string; end: string } {
  let lo = today;
  let hi = today;
  for (const s of spans) {
    lo = minDay(lo, s.startDay);
    hi = maxDay(hi, s.endDay);
  }
  const start = periodStart(addDays(lo, -PADDING_DAYS[zoom]), zoom);
  let end = addDays(hi, PADDING_DAYS[zoom]);
  if (daysBetween(start, end) + 1 < MIN_RANGE_DAYS[zoom]) end = addDays(start, MIN_RANGE_DAYS[zoom] - 1);
  return { start, end };
}

/** Left offset and width (px) of a bar covering startDay…endDay inclusive. */
export function barRect(startDay: string, endDay: string, rangeStart: string, pxPerDay: number): { left: number; width: number } {
  const left = daysBetween(rangeStart, startDay) * pxPerDay;
  const width = (daysBetween(startDay, endDay) + 1) * pxPerDay;
  return { left, width };
}

/** The day under an x offset (px from the grid's left edge). */
export function dayAtOffset(x: number, rangeStart: string, pxPerDay: number): string {
  return addDays(rangeStart, Math.floor(x / pxPerDay));
}

/** Whole days a horizontal drag of `dx` px represents. */
export function dragDays(dx: number, pxPerDay: number): number {
  return Math.round(dx / pxPerDay) || 0;
}

export interface HeaderCell {
  key: string;
  label: string;
  left: number;
  width: number;
}

function cells(rangeStart: string, rangeEnd: string, pxPerDay: number, first: string, next: (d: string) => string, label: (d: string) => string): HeaderCell[] {
  const out: HeaderCell[] = [];
  const endExclusive = addDays(rangeEnd, 1);
  for (let d = first; d < endExclusive; d = next(d)) {
    const from = maxDay(d, rangeStart);
    const to = minDay(next(d), endExclusive);
    out.push({ key: d, label: label(d), left: daysBetween(rangeStart, from) * pxPerDay, width: daysBetween(from, to) * pxPerDay });
  }
  return out;
}

const nextMonth = (d: string) => {
  const m = addMonths(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 1);
  return `${m.year}-${pad(m.month)}-01`;
};
const nextQuarter = (d: string) => {
  const m = addMonths(Number(d.slice(0, 4)), Number(d.slice(5, 7)), 3);
  return `${m.year}-${pad(m.month)}-01`;
};
const nextYear = (d: string) => `${Number(d.slice(0, 4)) + 1}-01-01`;
const monthName = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1];

/**
 * Two header rows: a major row (months or years) and a minor row (days, weeks, months or
 * quarters), positioned in px from the grid's left edge.
 */
export function timelineHeader(rangeStart: string, rangeEnd: string, zoom: TimelineZoom, pxPerDay = PX_PER_DAY[zoom]): { major: HeaderCell[]; minor: HeaderCell[] } {
  const month = cells(rangeStart, rangeEnd, pxPerDay, startOfMonth(rangeStart), nextMonth, (d) => `${monthName(d)} ${d.slice(0, 4)}`);
  const year = cells(rangeStart, rangeEnd, pxPerDay, `${rangeStart.slice(0, 4)}-01-01`, nextYear, (d) => d.slice(0, 4));
  switch (zoom) {
    case 'day':
      return { major: month, minor: cells(rangeStart, rangeEnd, pxPerDay, rangeStart, (d) => addDays(d, 1), (d) => String(Number(d.slice(8, 10)))) };
    case 'week':
      return {
        major: month,
        minor: cells(rangeStart, rangeEnd, pxPerDay, startOfWeek(rangeStart), (d) => addDays(d, 7), (d) => `${Number(d.slice(8, 10))} ${monthName(d)}`),
      };
    case 'month':
      return { major: year, minor: cells(rangeStart, rangeEnd, pxPerDay, startOfMonth(rangeStart), nextMonth, monthName) };
    case 'quarter':
      return {
        major: year,
        minor: cells(rangeStart, rangeEnd, pxPerDay, startOfQuarter(rangeStart), nextQuarter, (d) => `Q${Math.floor((Number(d.slice(5, 7)) - 1) / 3) + 1}`),
      };
  }
}

export interface DependencyEdge {
  /** The blocking row (arrow starts at its end). */
  from: string;
  /** The blocked row (arrow ends at its start). */
  to: string;
}

/** Arrows from each blocker to the row it blocks, between rows that are both drawn. */
export function dependencyEdges(rows: { id: string; blockedBy: string[] }[], drawn: ReadonlySet<string>): DependencyEdge[] {
  const out: DependencyEdge[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (!drawn.has(r.id)) continue;
    for (const b of r.blockedBy) {
      const key = `${b}>${r.id}`;
      if (b === r.id || !drawn.has(b) || seen.has(key)) continue;
      seen.add(key);
      out.push({ from: b, to: r.id });
    }
  }
  return out;
}

/**
 * Elbow path from the end of one bar (x1, y1) to the start of another (x2, y2): out to
 * the right, across, then into the target from the left. Ends where the arrowhead goes.
 */
export function arrowPath(x1: number, y1: number, x2: number, y2: number, gap = 10): string {
  const outX = x1 + gap;
  const inX = x2 - gap;
  if (inX >= outX) {
    const midX = Math.round((outX + inX) / 2);
    return `M${x1},${y1} H${midX} V${y2} H${x2}`;
  }
  // Target starts before the blocker ends: route around through the gap between rows.
  const midY = Math.round((y1 + y2) / 2);
  return `M${x1},${y1} H${outX} V${midY} H${inX} V${y2} H${x2}`;
}
