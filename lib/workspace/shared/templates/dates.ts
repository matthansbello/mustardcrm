/**
 * Small, dependency-free date helpers for template installs: the install day in a timezone,
 * and relative sample dates.
 */
import type { DateValue } from '../types';
import type { TplDate } from './types';

const DAY_MS = 86_400_000;

/** Calendar day (YYYY-MM-DD) of `at` in `timeZone`. */
export function dayInZone(at: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** `day` (YYYY-MM-DD) shifted by `days`. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Sample date → stored DateValue, relative to `today` (YYYY-MM-DD). */
export function resolveTplDate(value: TplDate, today: string): DateValue {
  const suffix = value.time ? `T${value.time}` : '';
  return {
    start: `${addDays(today, value.offsetDays)}${suffix}`,
    end: value.endOffsetDays === undefined ? null : `${addDays(today, value.endOffsetDays)}${suffix}`,
  };
}
