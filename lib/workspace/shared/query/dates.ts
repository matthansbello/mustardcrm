/**
 * Calendar-day helpers built on Intl.DateTimeFormat (no date libraries).
 *
 * Stored date values are either a plain date (`2026-01-31`) or an ISO date-time. A plain
 * date is a calendar day and never shifts with the time zone. A date-time *with* an offset
 * (`Z`, `+01:00`) is an instant and is mapped to the calendar day in the query time zone. A
 * date-time *without* an offset is a wall-clock time in the query time zone.
 */
import { DEFAULT_TIMEZONE } from '../config';

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?$/;
const DAY_MS = 86_400_000;

const partsFormatters = new Map<string, Intl.DateTimeFormat>();
const validZones = new Map<string, boolean>();

/** `tz` when it is a valid IANA zone, else DEFAULT_TIMEZONE. */
export function safeTimeZone(tz: string | undefined | null): string {
  if (!tz) return DEFAULT_TIMEZONE;
  let ok = validZones.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    validZones.set(tz, ok);
  }
  return ok ? tz : DEFAULT_TIMEZONE;
}

function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partsFormatters.get(tz);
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
    partsFormatters.set(tz, f);
  }
  return f;
}

interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function zonedParts(ms: number, tz: string): ZonedParts {
  const out: ZonedParts = { year: 0, month: 0, day: 0, hour: 0, minute: 0, second: 0 };
  for (const p of partsFormatter(safeTimeZone(tz)).formatToParts(new Date(ms))) {
    if (p.type in out) out[p.type as keyof ZonedParts] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0;
  return out;
}

/** Milliseconds the zone is ahead of UTC at instant `ms`. */
function tzOffset(ms: number, tz: string): number {
  const p = zonedParts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - (ms - (((ms % 1000) + 1000) % 1000));
}

/** Instant of a wall-clock time in `tz`. */
function wallTimeToInstant(y: number, mo: number, d: number, h: number, mi: number, s: number, msec: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s, msec);
  const first = guess - tzOffset(guess, tz);
  // Re-check once so DST transitions land on the right side.
  const second = guess - tzOffset(first, tz);
  return second;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** `YYYY-MM-DD` of a stored date string in `tz`, or null when unparseable. */
export function calendarDay(value: string, tz: string): string | null {
  const v = value.trim();
  const dateOnly = DATE_ONLY.exec(v);
  if (dateOnly) return isRealDay(+dateOnly[1], +dateOnly[2], +dateOnly[3]) ? v : null;
  const local = LOCAL_DATE_TIME.exec(v);
  if (local) return isRealDay(+local[1], +local[2], +local[3]) ? `${local[1]}-${local[2]}-${local[3]}` : null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return null;
  return dayOfInstant(ms, tz);
}

/** `YYYY-MM-DD` of an instant in `tz`. */
export function dayOfInstant(ms: number, tz: string): string {
  const p = zonedParts(ms, tz);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

function isRealDay(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Whole days since 1970-01-01 for a `YYYY-MM-DD` day (for day arithmetic). */
export function dayIndex(day: string): number {
  const m = DATE_ONLY.exec(day);
  if (!m) return NaN;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
}

export function dayFromIndex(index: number): string {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

/** Epoch ms of a stored date string (a plain date = midnight in `tz`), or null. */
export function toInstant(value: string, tz: string): number | null {
  const v = value.trim();
  const zone = safeTimeZone(tz);
  const dateOnly = DATE_ONLY.exec(v);
  if (dateOnly) {
    if (!isRealDay(+dateOnly[1], +dateOnly[2], +dateOnly[3])) return null;
    return wallTimeToInstant(+dateOnly[1], +dateOnly[2], +dateOnly[3], 0, 0, 0, 0, zone);
  }
  const local = LOCAL_DATE_TIME.exec(v);
  if (local) {
    if (!isRealDay(+local[1], +local[2], +local[3])) return null;
    const msec = local[7] ? Number(local[7].padEnd(3, '0')) : 0;
    return wallTimeToInstant(+local[1], +local[2], +local[3], +local[4], +local[5], local[6] ? +local[6] : 0, msec, zone);
  }
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

/** True for a parseable stored date string. */
export function isValidDateString(value: string): boolean {
  return calendarDay(value, DEFAULT_TIMEZONE) !== null;
}

/** True when the stored string carries a time of day. */
export function hasTime(value: string): boolean {
  return !DATE_ONLY.test(value.trim());
}

const displayFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Human date for footers and plain-text export: "Jan 5, 2026" or "Jan 5, 2026, 2:30 PM".
 * A plain date never shifts with the zone. Returns '' when unparseable.
 */
export function formatDateForDisplay(value: string, tz: string, includeTime = true): string {
  const v = value.trim();
  const day = calendarDay(v, tz);
  if (!day) return '';
  const withTime = includeTime && hasTime(v);
  const zone = withTime ? safeTimeZone(tz) : 'UTC';
  const key = `${zone}|${withTime ? 't' : 'd'}`;
  let f = displayFormatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', withTime ? { dateStyle: 'medium', timeStyle: 'short', timeZone: zone } : { dateStyle: 'medium', timeZone: zone });
    displayFormatters.set(key, f);
  }
  if (!withTime) return f.format(new Date(dayIndex(day) * DAY_MS));
  const ms = toInstant(v, tz);
  return ms === null ? '' : f.format(new Date(ms));
}
