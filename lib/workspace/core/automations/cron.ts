/**
 * Standard 5-field cron (`minute hour day-of-month month day-of-week`) evaluated in an IANA
 * time zone. Pure: used by the scheduler (next run), the API (validation) and the builder UI
 * (preview of the next runs).
 *
 * Supported per field: `*`, numbers, `a-b` ranges, `/n` steps (`*\/15`, `1-30/5`), comma
 * lists, and month / weekday names (`JAN`, `MON`). Day-of-week accepts 0–7 (0 and 7 =
 * Sunday). Like Vixie cron, when both day-of-month and day-of-week are restricted a day
 * matches if *either* matches.
 */
import { DEFAULT_TIMEZONE } from '../../shared/config';
import { dayFromIndex, dayIndex, dayOfInstant, safeTimeZone, toInstant } from '../../shared/query/dates';

export interface CronSpec {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

const MONTH_NAMES = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

export class CronError extends Error {}

function parseValue(raw: string, names: string[] | null, offset: number, label: string): number {
  const upper = raw.toUpperCase();
  if (names) {
    const i = names.indexOf(upper);
    if (i !== -1) return i + offset;
  }
  if (!/^\d+$/.test(raw)) throw new CronError(`“${raw}” isn’t a valid ${label}.`);
  return Number(raw);
}

function parseField(field: string, min: number, max: number, label: string, names: string[] | null = null, nameOffset = 0): { values: Set<number>; restricted: boolean } {
  const values = new Set<number>();
  if (!field) throw new CronError(`The ${label} field is empty.`);
  let restricted = true;
  for (const part of field.split(',')) {
    const [rangePart, stepPart, extra] = part.split('/');
    if (extra !== undefined) throw new CronError(`“${part}” isn’t a valid ${label}.`);
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (!Number.isInteger(step) || step < 1) throw new CronError(`“${part}” has an invalid step.`);
    let lo: number;
    let hi: number;
    if (rangePart === '*') {
      lo = min;
      hi = max;
      if (stepPart === undefined && field === '*') restricted = false;
    } else if (rangePart.includes('-')) {
      const [a, b] = rangePart.split('-');
      lo = parseValue(a, names, nameOffset, label);
      hi = parseValue(b, names, nameOffset, label);
    } else {
      lo = parseValue(rangePart, names, nameOffset, label);
      hi = stepPart === undefined ? lo : max;
    }
    if (lo < min || hi > max || lo > hi) throw new CronError(`“${part}” is out of range for the ${label} (${min}–${max}).`);
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, restricted };
}

/** Parse a 5-field cron expression; throws CronError with a readable message. */
export function parseCron(expr: string): CronSpec {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new CronError('A schedule needs 5 fields: minute, hour, day of month, month and day of week.');
  const minutes = parseField(fields[0], 0, 59, 'minute');
  const hours = parseField(fields[1], 0, 23, 'hour');
  const dom = parseField(fields[2], 1, 31, 'day of month');
  const months = parseField(fields[3], 1, 12, 'month', MONTH_NAMES, 1);
  const dow = parseField(fields[4], 0, 7, 'day of week', DAY_NAMES, 0);
  const daysOfWeek = new Set([...dow.values].map((d) => (d === 7 ? 0 : d)));
  return {
    minutes: minutes.values,
    hours: hours.values,
    daysOfMonth: dom.values,
    months: months.values,
    daysOfWeek,
    domRestricted: dom.restricted,
    dowRestricted: dow.restricted,
  };
}

/** Null when valid, else a readable problem. */
export function validateCron(expr: string): string | null {
  try {
    parseCron(expr);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'Invalid schedule.';
  }
}

function dayMatches(spec: CronSpec, day: string): boolean {
  const [y, m, d] = day.split('-').map(Number);
  if (!spec.months.has(m)) return false;
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const domOk = spec.daysOfMonth.has(d);
  const dowOk = spec.daysOfWeek.has(weekday);
  if (spec.domRestricted && spec.dowRestricted) return domOk || dowOk;
  if (spec.domRestricted) return domOk;
  if (spec.dowRestricted) return dowOk;
  return true;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * First instant strictly after `after` that matches `expr` in `timezone` (wall-clock), or
 * null when nothing matches within ~5 years (e.g. `0 0 31 2 *`).
 */
export function nextCronRun(expr: string | CronSpec, timezone: string | null | undefined, after: Date): Date | null {
  const spec = typeof expr === 'string' ? parseCron(expr) : expr;
  const tz = safeTimeZone(timezone || DEFAULT_TIMEZONE);
  const afterMs = after.getTime();
  const hours = [...spec.hours].sort((a, b) => a - b);
  const minutes = [...spec.minutes].sort((a, b) => a - b);
  // Start one day early so zone offsets ahead of UTC can't skip today's remaining slots.
  const start = dayIndex(dayOfInstant(afterMs, tz)) - 1;
  for (let i = start; i < start + 366 * 5 + 2; i++) {
    const day = dayFromIndex(i);
    if (!dayMatches(spec, day)) continue;
    for (const h of hours) {
      for (const mi of minutes) {
        const ms = toInstant(`${day}T${pad(h)}:${pad(mi)}`, tz);
        if (ms !== null && ms > afterMs) return new Date(ms);
      }
    }
  }
  return null;
}

/** The next `count` runs (builder preview). */
export function nextCronRuns(expr: string, timezone: string | null | undefined, after: Date, count: number): Date[] {
  const spec = parseCron(expr);
  const out: Date[] = [];
  let cursor = after;
  for (let i = 0; i < count; i++) {
    const next = nextCronRun(spec, timezone, cursor);
    if (!next) break;
    out.push(next);
    cursor = next;
  }
  return out;
}

/**
 * Next instant at wall-clock `time` (HH:mm) in `timezone`, strictly after `after`. Powers
 * the daily check of `date_arrives` triggers.
 */
export function nextDailyRun(time: string | null | undefined, timezone: string | null | undefined, after: Date): Date {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time || '');
  const h = m ? Math.min(23, Number(m[1])) : 9;
  const mi = m ? Math.min(59, Number(m[2])) : 0;
  return nextCronRun(`${mi} ${h} * * *`, timezone, after)!;
}
