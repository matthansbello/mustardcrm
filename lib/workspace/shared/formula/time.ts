/**
 * Time-zone aware date math for formulas, built on Intl (no date libraries).
 *
 * Formula dates are instants (epoch ms). Every calendar computation — year(), dateAdd by
 * days/months, dateBetween in days, formatDate, ... — first maps the instant to wall-clock
 * parts in the formula time zone (default Africa/Lagos) and maps back with the shared
 * `toInstant` from the query engine, so DST transitions behave like a calendar would:
 * adding 1 day across a DST change keeps the wall-clock time.
 */
import { dayOfInstant, safeTimeZone, toInstant } from '../query/dates';

export const DAY_MS = 86_400_000;

export interface WallParts {
  year: number;
  /** 1–12 */
  month: number;
  /** 1–31 */
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

export interface ZonedParts extends WallParts {
  /** ISO weekday: 1 = Monday … 7 = Sunday. */
  weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      era: 'short',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Wall-clock parts of instant `ms` in `tz`. */
export function zonedParts(ms: number, tz: string): ZonedParts {
  const p: WallParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0, millisecond: 0 };
  let bc = false;
  for (const part of formatter(safeTimeZone(tz)).formatToParts(new Date(ms))) {
    switch (part.type) {
      case 'year':
      case 'month':
      case 'day':
      case 'hour':
      case 'minute':
      case 'second':
        p[part.type] = Number(part.value);
        break;
      case 'era':
        bc = part.value.startsWith('B');
        break;
      default:
        break;
    }
  }
  if (bc) p.year = 1 - p.year;
  if (p.hour === 24) p.hour = 0;
  p.millisecond = ((ms % 1000) + 1000) % 1000;
  return { ...p, weekday: isoWeekday(p.year, p.month, p.day) };
}

function utcDate(y: number, m: number, d: number, h = 0, mi = 0, s = 0, ms = 0): Date {
  const date = new Date(Date.UTC(2000, 0, 1, h, mi, s, ms));
  date.setUTCFullYear(y, m - 1, d);
  return date;
}

/** ISO weekday (1 = Monday … 7 = Sunday) of a calendar day. */
export function isoWeekday(y: number, m: number, d: number): number {
  const wd = utcDate(y, m, d).getUTCDay();
  return wd === 0 ? 7 : wd;
}

/** ISO-8601 week number (1–53) of a calendar day. */
export function isoWeek(y: number, m: number, d: number): number {
  const date = utcDate(y, m, d);
  const wd = isoWeekday(y, m, d);
  // Thursday of this week decides the year.
  date.setUTCDate(date.getUTCDate() + 4 - wd);
  const yearStart = utcDate(date.getUTCFullYear(), 1, 1);
  return Math.floor((date.getTime() - yearStart.getTime()) / DAY_MS / 7) + 1;
}

/** ISO week-numbering year of a calendar day. */
export function isoWeekYear(y: number, m: number, d: number): number {
  const date = utcDate(y, m, d);
  date.setUTCDate(date.getUTCDate() + 4 - isoWeekday(y, m, d));
  return date.getUTCFullYear();
}

export function daysInMonth(y: number, m: number): number {
  return utcDate(y, m + 1, 0).getUTCDate();
}

function dayOfYear(y: number, m: number, d: number): number {
  return Math.round((utcDate(y, m, d).getTime() - utcDate(y, 1, 1).getTime()) / DAY_MS) + 1;
}

const pad = (n: number, w = 2) => (n < 0 ? '-' + String(-n).padStart(w, '0') : String(n).padStart(w, '0'));

/**
 * Instant of wall-clock parts in `tz`. Out-of-range parts roll over (month 13 → January of
 * the next year, day 0 → last day of the previous month). Null outside years 0000–9999.
 */
export function instantFromParts(p: WallParts, tz: string): number | null {
  const n = utcDate(p.year, p.month, p.day, p.hour, p.minute, p.second, p.millisecond);
  if (Number.isNaN(n.getTime())) return null;
  const y = n.getUTCFullYear();
  if (y < 0 || y > 9999) return null;
  const local =
    `${pad(y, 4)}-${pad(n.getUTCMonth() + 1)}-${pad(n.getUTCDate())}` +
    `T${pad(n.getUTCHours())}:${pad(n.getUTCMinutes())}:${pad(n.getUTCSeconds())}.${pad(n.getUTCMilliseconds(), 3)}`;
  return toInstant(local, tz);
}

/** Midnight in `tz` of the calendar day that contains `ms`. */
export function startOfDay(ms: number, tz: string): number {
  const day = dayOfInstant(ms, safeTimeZone(tz));
  return toInstant(day, tz) ?? ms;
}

/** "Wall-clock epoch": the wall time of `ms` in `tz` read as if it were UTC. */
export function wallMs(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  return utcDate(p.year, p.month, p.day, p.hour, p.minute, p.second, p.millisecond).getTime();
}

// --- Units ---------------------------------------------------------------------

export type DateUnit = 'years' | 'quarters' | 'months' | 'weeks' | 'days' | 'hours' | 'minutes' | 'seconds' | 'milliseconds';

export const DATE_UNITS: readonly DateUnit[] = ['years', 'quarters', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'];

const UNIT_ALIASES: Record<string, DateUnit> = {
  y: 'years',
  year: 'years',
  years: 'years',
  q: 'quarters',
  quarter: 'quarters',
  quarters: 'quarters',
  m: 'months',
  month: 'months',
  months: 'months',
  w: 'weeks',
  week: 'weeks',
  weeks: 'weeks',
  d: 'days',
  day: 'days',
  days: 'days',
  h: 'hours',
  hour: 'hours',
  hours: 'hours',
  min: 'minutes',
  minute: 'minutes',
  minutes: 'minutes',
  s: 'seconds',
  sec: 'seconds',
  second: 'seconds',
  seconds: 'seconds',
  ms: 'milliseconds',
  millisecond: 'milliseconds',
  milliseconds: 'milliseconds',
};

/** Canonical unit for `"days"`, `"day"`, `"d"`, ... (case-insensitive); null when unknown. */
export function normalizeUnit(unit: string): DateUnit | null {
  return UNIT_ALIASES[unit.trim().toLowerCase()] ?? null;
}

const FIXED_UNIT_MS: Partial<Record<DateUnit, number>> = {
  hours: 3_600_000,
  minutes: 60_000,
  seconds: 1000,
  milliseconds: 1,
};

/** True for units measured in elapsed time rather than calendar steps. */
export function isTimeUnit(unit: DateUnit): boolean {
  return FIXED_UNIT_MS[unit] !== undefined;
}

/**
 * `ms` plus `amount` units. Hours and smaller add elapsed time; days and larger move the
 * calendar in `tz` and keep the wall-clock time. Months clamp to the last day
 * (Jan 31 + 1 month = Feb 28/29). Calendar amounts are truncated to whole numbers.
 */
export function addUnits(ms: number, amount: number, unit: DateUnit, tz: string): number | null {
  const fixed = FIXED_UNIT_MS[unit];
  if (fixed !== undefined) {
    const out = ms + Math.round(amount * fixed);
    return Number.isFinite(out) && Math.abs(out) <= 8.64e15 ? out : null;
  }
  const n = Math.trunc(amount);
  const p = zonedParts(ms, tz);
  switch (unit) {
    case 'days':
      return instantFromParts({ ...p, day: p.day + n }, tz);
    case 'weeks':
      return instantFromParts({ ...p, day: p.day + 7 * n }, tz);
    default: {
      const months = unit === 'years' ? 12 * n : unit === 'quarters' ? 3 * n : n;
      const total = p.year * 12 + (p.month - 1) + months;
      const year = Math.floor(total / 12);
      const month = total - year * 12 + 1;
      const day = Math.min(p.day, daysInMonth(year, month));
      return instantFromParts({ ...p, year, month, day }, tz);
    }
  }
}

function compareRest(a: WallParts, b: WallParts): number {
  return (
    a.day - b.day || a.hour - b.hour || a.minute - b.minute || a.second - b.second || a.millisecond - b.millisecond
  );
}

/** Whole months from `b` to `a` (positive when `a` is later), truncated toward zero. */
function monthsBetween(a: number, b: number, tz: string): number {
  const pa = zonedParts(a, tz);
  const pb = zonedParts(b, tz);
  let months = (pa.year - pb.year) * 12 + (pa.month - pb.month);
  const rest = compareRest(pa, pb);
  if (months > 0 && rest < 0) months--;
  else if (months < 0 && rest > 0) months++;
  return months;
}

/**
 * `a − b` in whole `unit`s, truncated toward zero. Days and weeks count wall-clock days in
 * `tz` (so a 23-hour DST day still counts as one day); hours and smaller count elapsed time.
 */
export function diffUnits(a: number, b: number, unit: DateUnit, tz: string): number {
  const fixed = FIXED_UNIT_MS[unit];
  if (fixed !== undefined) return Math.trunc((a - b) / fixed);
  switch (unit) {
    case 'days':
      return Math.trunc((wallMs(a, tz) - wallMs(b, tz)) / DAY_MS);
    case 'weeks':
      return Math.trunc((wallMs(a, tz) - wallMs(b, tz)) / DAY_MS / 7);
    case 'months':
      return monthsBetween(a, b, tz);
    case 'quarters':
      return Math.trunc(monthsBetween(a, b, tz) / 3);
    default:
      return Math.trunc(monthsBetween(a, b, tz) / 12);
  }
}

// --- Parsing -----------------------------------------------------------------------

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * Parses ISO-8601 text: `2026-01-31`, `2026-01-31T14:30`, `2026-01-31T14:30:00`,
 * `…:00.250`, with an optional `Z` / `+01:00` / `-0500` offset. A date-time without an
 * offset is a wall-clock time in `tz`. Returns null for anything else (including impossible
 * days such as `2026-02-30`).
 */
export function parseIsoDate(text: string, tz: string): { ms: number; time: boolean } | null {
  const m = ISO_RE.exec(text.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, offset] = m;
  if (+mo < 1 || +mo > 12 || +d < 1 || +d > daysInMonth(+y, +mo)) return null;
  if (h === undefined) {
    const ms = toInstant(`${y}-${mo}-${d}`, tz);
    return ms === null ? null : { ms, time: false };
  }
  if (+h > 23 || +mi > 59 || (s !== undefined && +s > 59)) return null;
  const millis = frac ? Number(frac.slice(0, 3).padEnd(3, '0')) : 0;
  if (offset) {
    const base = Date.UTC(+y, +mo - 1, +d, +h, +mi, s ? +s : 0, millis);
    let off = 0;
    if (offset.toUpperCase() !== 'Z') {
      const sign = offset[0] === '-' ? -1 : 1;
      const digits = offset.slice(1).replace(':', '');
      off = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4))) * 60_000;
    }
    const date = new Date(base);
    date.setUTCFullYear(+y);
    return { ms: date.getTime() - off, time: true };
  }
  const ms = instantFromParts({ year: +y, month: +mo, day: +d, hour: +h, minute: +mi, second: s ? +s : 0, millisecond: millis }, tz);
  return ms === null ? null : { ms, time: true };
}

// --- Formatting -----------------------------------------------------------------------

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function ordinal(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

function offsetString(ms: number, tz: string, colon: boolean): string {
  const minutes = Math.round((wallMs(ms, tz) - ms) / 60_000);
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${pad(Math.floor(abs / 60))}${colon ? ':' : ''}${pad(abs % 60)}`;
}

/**
 * Tokens understood by `formatDate` (Moment.js-compatible subset). Text inside `[...]` is
 * copied literally; any other character is copied as is.
 */
export const FORMAT_TOKENS: Readonly<Record<string, string>> = {
  YYYY: 'Year, 4 digits (2026)',
  YY: 'Year, 2 digits (26)',
  Q: 'Quarter (1–4)',
  MMMM: 'Month name (January)',
  MMM: 'Short month name (Jan)',
  MM: 'Month, 2 digits (01–12)',
  M: 'Month (1–12)',
  DDDD: 'Day of year, 3 digits (001–366)',
  DDD: 'Day of year (1–366)',
  DD: 'Day of month, 2 digits (01–31)',
  Do: 'Day of month with ordinal (1st, 2nd)',
  D: 'Day of month (1–31)',
  dddd: 'Weekday name (Monday)',
  ddd: 'Short weekday name (Mon)',
  dd: 'Two-letter weekday (Mo)',
  d: 'Weekday number, Sunday = 0 (0–6)',
  E: 'ISO weekday, Monday = 1 (1–7)',
  WW: 'ISO week, 2 digits (01–53)',
  W: 'ISO week (1–53)',
  GGGG: 'ISO week-numbering year',
  HH: 'Hour, 24h, 2 digits (00–23)',
  H: 'Hour, 24h (0–23)',
  hh: 'Hour, 12h, 2 digits (01–12)',
  h: 'Hour, 12h (1–12)',
  mm: 'Minute, 2 digits (00–59)',
  m: 'Minute (0–59)',
  ss: 'Second, 2 digits (00–59)',
  s: 'Second (0–59)',
  SSS: 'Millisecond, 3 digits',
  A: 'AM / PM',
  a: 'am / pm',
  ZZ: 'UTC offset without colon (+0100)',
  Z: 'UTC offset (+01:00)',
  X: 'Unix timestamp in seconds',
  x: 'Unix timestamp in milliseconds',
};

const TOKEN_RE = /\[([^\]]*)\]|YYYY|GGGG|YY|Q|MMMM|MMM|MM|M|DDDD|DDD|DD|Do|D|dddd|ddd|dd|d|E|WW|W|HH|H|hh|h|mm|m|ss|s|SSS|A|a|ZZ|Z|X|x/g;

/** Formats instant `ms` in `tz` with the token set in FORMAT_TOKENS. */
export function formatWithTokens(ms: number, format: string, tz: string): string {
  const p = zonedParts(ms, tz);
  const h12 = p.hour % 12 === 0 ? 12 : p.hour % 12;
  return format.replace(TOKEN_RE, (token: string, literal: string | undefined) => {
    if (literal !== undefined) return literal;
    switch (token) {
      case 'YYYY':
        return pad(p.year, 4);
      case 'GGGG':
        return pad(isoWeekYear(p.year, p.month, p.day), 4);
      case 'YY':
        return pad(((p.year % 100) + 100) % 100);
      case 'Q':
        return String(Math.ceil(p.month / 3));
      case 'MMMM':
        return MONTHS[p.month - 1];
      case 'MMM':
        return MONTHS[p.month - 1].slice(0, 3);
      case 'MM':
        return pad(p.month);
      case 'M':
        return String(p.month);
      case 'DDDD':
        return pad(dayOfYear(p.year, p.month, p.day), 3);
      case 'DDD':
        return String(dayOfYear(p.year, p.month, p.day));
      case 'DD':
        return pad(p.day);
      case 'Do':
        return ordinal(p.day);
      case 'D':
        return String(p.day);
      case 'dddd':
        return WEEKDAYS[p.weekday - 1];
      case 'ddd':
        return WEEKDAYS[p.weekday - 1].slice(0, 3);
      case 'dd':
        return WEEKDAYS[p.weekday - 1].slice(0, 2);
      case 'd':
        return String(p.weekday % 7);
      case 'E':
        return String(p.weekday);
      case 'WW':
        return pad(isoWeek(p.year, p.month, p.day));
      case 'W':
        return String(isoWeek(p.year, p.month, p.day));
      case 'HH':
        return pad(p.hour);
      case 'H':
        return String(p.hour);
      case 'hh':
        return pad(h12);
      case 'h':
        return String(h12);
      case 'mm':
        return pad(p.minute);
      case 'm':
        return String(p.minute);
      case 'ss':
        return pad(p.second);
      case 's':
        return String(p.second);
      case 'SSS':
        return pad(p.millisecond, 3);
      case 'A':
        return p.hour < 12 ? 'AM' : 'PM';
      case 'a':
        return p.hour < 12 ? 'am' : 'pm';
      case 'ZZ':
        return offsetString(ms, tz, false);
      case 'Z':
        return offsetString(ms, tz, true);
      case 'X':
        return String(Math.floor(ms / 1000));
      case 'x':
        return String(ms);
      default:
        return token;
    }
  });
}
