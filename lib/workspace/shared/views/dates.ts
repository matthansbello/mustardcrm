/**
 * Day arithmetic for the calendar and timeline views: moving and resizing date values by
 * whole calendar days in the workspace time zone while keeping each value's time of day.
 *
 * Stored date strings follow lib/workspace/shared/query/dates.ts: a plain date
 * (`2026-01-31`), a wall-clock date-time without an offset, or an instant with an offset.
 */
import { asDateEnd, asDateStart } from '../query/values';
import { calendarDay, dayFromIndex, dayIndex, safeTimeZone } from '../query/dates';
import type { DateValue } from '../types';

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})([T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

export function addDays(day: string, n: number): string {
  return dayFromIndex(dayIndex(day) + n);
}

/** Whole days from `a` to `b` (positive when b is later). */
export function daysBetween(a: string, b: string): number {
  return dayIndex(b) - dayIndex(a);
}

export const minDay = (a: string, b: string) => (a <= b ? a : b);
export const maxDay = (a: string, b: string) => (a >= b ? a : b);

/** 0 = Sunday … 6 = Saturday. 1970-01-01 was a Thursday. */
export function weekday(day: string): number {
  return (((dayIndex(day) + 4) % 7) + 7) % 7;
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();

/** Milliseconds `tz` is ahead of UTC at instant `ms`. */
function offsetMs(ms: number, tz: string): number {
  let f = offsetFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    offsetFormatters.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour === 24 ? 0 : p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * Shift a stored date string by whole calendar days in `tz`, keeping its time of day
 * (across DST changes too). Plain dates and wall-clock date-times are shifted textually.
 */
export function shiftDateString(value: string, days: number, tz: string): string {
  if (!days) return value;
  const v = value.trim();
  if (DATE_ONLY.test(v)) return addDays(v, days);
  const local = LOCAL_DATE_TIME.exec(v);
  if (local) return addDays(local[1], days) + local[2];
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return value;
  const zone = safeTimeZone(tz);
  const shifted = ms + days * DAY_MS;
  return new Date(shifted + (offsetMs(ms, zone) - offsetMs(shifted, zone))).toISOString();
}

/** Move a stored date string to `day`, keeping its time of day. */
export function withDay(value: string, day: string, tz: string): string {
  const current = calendarDay(value, tz);
  return current ? shiftDateString(value, daysBetween(current, day), tz) : value;
}

/** A row's date span: start/end as stored plus the calendar days they fall on. */
export interface DateSpan {
  start: string;
  end: string | null;
  startDay: string;
  /** Never before startDay. */
  endDay: string;
}

/**
 * Span of a row. `endValue` is a separate end property's value (its start is the end);
 * when undefined, the start property's own `end` is used.
 */
export function spanOf(startValue: unknown, tz: string, endValue?: unknown): DateSpan | null {
  const start = asDateStart(startValue);
  if (!start) return null;
  const startDay = calendarDay(start, tz);
  if (!startDay) return null;
  const end = endValue === undefined ? asDateEnd(startValue) : asDateStart(endValue);
  const endDay = end ? calendarDay(end, tz) : null;
  return { start, end: endDay ? end : null, startDay, endDay: endDay ? maxDay(endDay, startDay) : startDay };
}

export type SpanEdit =
  | { kind: 'move'; deltaDays: number }
  | { kind: 'resize-end'; toDay: string }
  | { kind: 'resize-start'; toDay: string };

/**
 * Apply a drag to a span. Moves keep the range length and times of day; resizing never
 * lets the range invert (it clamps to a single day, which drops the end).
 */
export function editSpan(span: Pick<DateSpan, 'start' | 'end'>, edit: SpanEdit, tz: string): { start: string; end: string | null } {
  const startDay = calendarDay(span.start, tz);
  if (!startDay) return { start: span.start, end: span.end };
  const endRef = span.end ?? span.start;
  const endDay = calendarDay(endRef, tz) ?? startDay;
  switch (edit.kind) {
    case 'move':
      return {
        start: shiftDateString(span.start, edit.deltaDays, tz),
        end: span.end ? shiftDateString(span.end, edit.deltaDays, tz) : null,
      };
    case 'resize-end': {
      const to = maxDay(edit.toDay, startDay);
      if (to === startDay) return { start: span.start, end: null };
      return { start: span.start, end: withDay(endRef, to, tz) };
    }
    case 'resize-start': {
      const to = minDay(edit.toDay, maxDay(endDay, startDay));
      const start = withDay(span.start, to, tz);
      if (to === maxDay(endDay, startDay)) return { start, end: null };
      return { start, end: span.end ?? span.start };
    }
  }
}

/** A DateValue for the edited span, keeping the original's other fields (reminder). */
export function toDateValue(original: unknown, next: { start: string; end: string | null }): DateValue {
  const base = original && typeof original === 'object' && !Array.isArray(original) ? (original as DateValue) : null;
  return { ...(base ?? {}), start: next.start, end: next.end };
}
