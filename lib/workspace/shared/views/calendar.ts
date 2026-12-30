/**
 * Calendar view layout: month / week grids and multi-day card lanes. Pure functions over
 * `YYYY-MM-DD` day strings (no Date objects, so no time-zone drift).
 */
import { addDays, weekday } from './dates';

/** The calendar starts weeks on Monday (ISO; the usual convention in Nigeria and the UK). */
export const WEEK_STARTS_ON = 1;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const WEEKDAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const pad = (n: number) => String(n).padStart(2, '0');

/** { year, month (1–12) } of a day. */
export function monthOf(day: string): { year: number; month: number } {
  return { year: Number(day.slice(0, 4)), month: Number(day.slice(5, 7)) };
}

export function addMonths(year: number, month: number, delta: number): { year: number; month: number } {
  const total = year * 12 + (month - 1) + delta;
  return { year: Math.floor(total / 12), month: (((total % 12) + 12) % 12) + 1 };
}

export function firstOfMonth(year: number, month: number): string {
  return `${year}-${pad(month)}-01`;
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function startOfWeek(day: string, weekStartsOn = WEEK_STARTS_ON): string {
  return addDays(day, -((weekday(day) - weekStartsOn + 7) % 7));
}

export const isWeekend = (day: string) => {
  const d = weekday(day);
  return d === 0 || d === 6;
};

/** The 7 days of the week containing `day`. */
export function weekOf(day: string, weekStartsOn = WEEK_STARTS_ON): string[] {
  const start = startOfWeek(day, weekStartsOn);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Full weeks (7 days each) covering the month, including days of the adjacent months. */
export function monthWeeks(year: number, month: number, weekStartsOn = WEEK_STARTS_ON): string[][] {
  const first = firstOfMonth(year, month);
  const last = `${year}-${pad(month)}-${pad(daysInMonth(year, month))}`;
  const weeks: string[][] = [];
  for (let start = startOfWeek(first, weekStartsOn); start <= last; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  return weeks;
}

/** A week's days with Saturdays and Sundays removed when weekends are hidden. */
export function visibleDays(days: string[], showWeekends: boolean): string[] {
  return showWeekends ? days : days.filter((d) => !isWeekend(d));
}

export function monthLabel(year: number, month: number): string {
  return `${MONTHS[month - 1]} ${year}`;
}

export function weekdayLabel(day: string, long = false): string {
  return (long ? WEEKDAYS_LONG : WEEKDAYS)[weekday(day)];
}

/** "Mon 5 Jan" */
export function shortDayLabel(day: string): string {
  return `${WEEKDAYS[weekday(day)]} ${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1].slice(0, 3)}`;
}

/** "Monday, 5 January 2026" for screen readers. */
export function longDayLabel(day: string): string {
  return `${WEEKDAYS_LONG[weekday(day)]}, ${Number(day.slice(8, 10))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`;
}

/** "5 – 11 Jan 2026" / "29 Dec 2025 – 4 Jan 2026" */
export function weekRangeLabel(days: string[]): string {
  const a = days[0];
  const b = days[days.length - 1];
  const m = (d: string) => MONTHS[Number(d.slice(5, 7)) - 1].slice(0, 3);
  const day = (d: string) => Number(d.slice(8, 10));
  if (a.slice(0, 4) !== b.slice(0, 4)) return `${day(a)} ${m(a)} ${a.slice(0, 4)} – ${day(b)} ${m(b)} ${b.slice(0, 4)}`;
  if (a.slice(5, 7) !== b.slice(5, 7)) return `${day(a)} ${m(a)} – ${day(b)} ${m(b)} ${b.slice(0, 4)}`;
  return `${day(a)} – ${day(b)} ${m(b)} ${b.slice(0, 4)}`;
}

export interface CalendarItem {
  id: string;
  startDay: string;
  endDay: string;
}

export interface WeekSegment {
  id: string;
  /** Inclusive column indexes into the visible days. */
  startCol: number;
  endCol: number;
  lane: number;
  /** The item starts before / ends after this week's visible days. */
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/**
 * Lay out items over one week's visible days. Each item becomes at most one segment;
 * segments are packed into lanes greedily (earlier start first, then longer first).
 * Items that only cover hidden days (e.g. a weekend with weekends hidden) are skipped.
 */
export function layoutWeek(days: string[], items: CalendarItem[]): { segments: WeekSegment[]; laneCount: number } {
  if (!days.length) return { segments: [], laneCount: 0 };
  const placed: Omit<WeekSegment, 'lane'>[] = [];
  for (const item of items) {
    if (item.endDay < days[0] || item.startDay > days[days.length - 1]) continue;
    let startCol = -1;
    let endCol = -1;
    days.forEach((d, i) => {
      if (d >= item.startDay && d <= item.endDay) {
        if (startCol === -1) startCol = i;
        endCol = i;
      }
    });
    if (startCol === -1) continue;
    placed.push({
      id: item.id,
      startCol,
      endCol,
      continuesBefore: item.startDay < days[startCol],
      continuesAfter: item.endDay > days[endCol],
    });
  }
  const order = placed.map((p, i) => ({ p, i }));
  order.sort((a, b) => a.p.startCol - b.p.startCol || b.p.endCol - b.p.startCol - (a.p.endCol - a.p.startCol) || a.i - b.i);
  const laneEnds: number[] = [];
  const segments: WeekSegment[] = [];
  for (const { p } of order) {
    let lane = laneEnds.findIndex((end) => end < p.startCol);
    if (lane === -1) {
      lane = laneEnds.length;
      laneEnds.push(p.endCol);
    } else laneEnds[lane] = p.endCol;
    segments.push({ ...p, lane });
  }
  return { segments, laneCount: laneEnds.length };
}

/** Per column, how many segments sit in lanes ≥ `maxLanes` (the "+N more" counts). */
export function hiddenCounts(segments: WeekSegment[], columns: number, maxLanes: number): number[] {
  const out = new Array<number>(columns).fill(0);
  for (const s of segments) {
    if (s.lane < maxLanes) continue;
    for (let c = s.startCol; c <= s.endCol; c++) out[c]++;
  }
  return out;
}
