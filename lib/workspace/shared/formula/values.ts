/**
 * Runtime formula values.
 *
 * Values are plain, JSON-safe JS data so results can be cached in `page.computed` as is:
 *  - empty   → `null`
 *  - number  → finite `number` (NaN/±Infinity results become empty)
 *  - text    → `string`
 *  - boolean → `boolean`
 *  - date    → `{ type: 'date', start, end, time }` (epoch ms; `time` = has a time of day)
 *  - person  → `{ type: 'person', id }` (uid)
 *  - page    → `{ type: 'page', id }`
 *  - list    → `FormulaValue[]`
 */
import type { FormulaType } from '../types';
import { DEFAULT_TIMEZONE } from '../config';
import { dayOfInstant, formatDateForDisplay, safeTimeZone } from '../query/dates';
import { textCollator } from '../query/sort';
import { parseIsoDate } from './time';
import type { FType } from './ftypes';

export interface FormulaDate {
  type: 'date';
  /** Epoch ms. A date without time is midnight of its calendar day in the formula time zone. */
  start: number;
  /** End of a date range (epoch ms), or null. */
  end: number | null;
  /** True when the value carries a time of day. */
  time: boolean;
}

export interface FormulaPerson {
  type: 'person';
  id: string;
}

export interface FormulaPage {
  type: 'page';
  id: string;
}

export type FormulaValue = null | number | string | boolean | FormulaDate | FormulaPerson | FormulaPage | FormulaValue[];

export function makeDate(start: number, time: boolean, end: number | null = null): FormulaDate {
  return { type: 'date', start, end, time };
}

export const person = (id: string): FormulaPerson => ({ type: 'person', id });
export const page = (id: string): FormulaPage => ({ type: 'page', id });

export function isDate(v: unknown): v is FormulaDate {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as { type?: unknown }).type === 'date';
}

export function isPerson(v: unknown): v is FormulaPerson {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as { type?: unknown }).type === 'person';
}

export function isPage(v: unknown): v is FormulaPage {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (v as { type?: unknown }).type === 'page';
}

/** Runtime type tag of a value (`empty` for null). */
export function runtimeType(v: FormulaValue): FormulaType {
  if (v === null) return 'empty';
  if (typeof v === 'number') return 'number';
  if (typeof v === 'string') return 'text';
  if (typeof v === 'boolean') return 'boolean';
  if (Array.isArray(v)) return 'list';
  return v.type;
}

/**
 * Notion's notion of "empty": null, `""`, `[]` and `0`. `false` is a value, not empty
 * (a checkbox is never empty).
 */
export function isEmpty(v: FormulaValue): boolean {
  return v === null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0);
}

// --- Equality and ordering ----------------------------------------------------------

/** Deep equality: dates by start/end instant, people/pages by id, lists item by item. */
export function valuesEqual(a: FormulaValue, b: FormulaValue): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => valuesEqual(x, b[i]));
  }
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (isDate(a) && isDate(b)) return a.start === b.start && (a.end ?? null) === (b.end ?? null);
  if (isPerson(a) && isPerson(b)) return a.id === b.id;
  if (isPage(a) && isPage(b)) return a.id === b.id;
  return false;
}

const TYPE_RANK: Record<FormulaType, number> = {
  number: 0,
  text: 1,
  boolean: 2,
  date: 3,
  person: 4,
  page: 5,
  list: 6,
  empty: 7,
};

/**
 * Total order used by `sort()`: numbers numerically, text with natural, case-insensitive
 * collation, booleans false < true, dates by start, then by type; empty values last.
 */
export function compareValues(a: FormulaValue, b: FormulaValue): number {
  const ta = runtimeType(a);
  const tb = runtimeType(b);
  if (ta !== tb) return TYPE_RANK[ta] - TYPE_RANK[tb];
  switch (ta) {
    case 'number':
      return (a as number) - (b as number);
    case 'text':
      return textCollator.compare(a as string, b as string) || ((a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0);
    case 'boolean':
      return Number(a) - Number(b);
    case 'date':
      return (a as FormulaDate).start - (b as FormulaDate).start;
    case 'person':
    case 'page':
      return textCollator.compare((a as FormulaPerson).id, (b as FormulaPerson).id);
    case 'list': {
      const la = a as FormulaValue[];
      const lb = b as FormulaValue[];
      for (let i = 0; i < Math.min(la.length, lb.length); i++) {
        const c = compareValues(la[i], lb[i]);
        if (c !== 0) return c;
      }
      return la.length - lb.length;
    }
    default:
      return 0;
  }
}

/** A string key such that equal values (per `valuesEqual`) have equal keys. */
export function valueKey(v: FormulaValue): string {
  if (v === null) return 'e';
  if (typeof v === 'number') return `n${v}`;
  if (typeof v === 'string') return `t${v}`;
  if (typeof v === 'boolean') return v ? 'b1' : 'b0';
  if (Array.isArray(v)) return `[${v.map(valueKey).join(',')}]`;
  if (isDate(v)) return `d${v.start}:${v.end ?? ''}`;
  return `${v.type[0]}${v.id}`;
}

// --- Display ------------------------------------------------------------------------

export interface DisplayOptions {
  /** IANA zone for dates (default Africa/Lagos). */
  timezone?: string;
  userName?: (uid: string) => string;
  pageTitle?: (pageId: string) => string;
}

/** Number as text without floating-point noise: 0.1 + 0.2 → "0.3", 1e21 → "1e+21". */
export function numberToText(n: number): string {
  if (!Number.isFinite(n)) return '';
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(15)));
}

function dateText(d: FormulaDate, tz: string): string {
  const one = (ms: number) =>
    d.time ? formatDateForDisplay(new Date(ms).toISOString(), tz, true) : formatDateForDisplay(dayOfInstant(ms, tz), tz, false);
  return d.end !== null && d.end !== undefined ? `${one(d.start)} → ${one(d.end)}` : one(d.start);
}

/**
 * Plain-text rendering of a formula value — used for display, for `format()` and when text
 * is joined with `+`. Numbers render without grouping (`1234.5`), booleans as
 * `true`/`false`, dates like the rest of the app (`Jan 5, 2026` / `Jan 5, 2026, 2:30 PM`,
 * ranges `start → end`), people as display names, pages as titles, lists joined with ", ".
 * Empty renders as ''.
 */
export function formulaValueToPropertyText(value: FormulaValue, options: DisplayOptions = {}): string {
  const tz = safeTimeZone(options.timezone ?? DEFAULT_TIMEZONE);
  const render = (v: FormulaValue): string => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return numberToText(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (Array.isArray(v)) return v.map(render).join(', ');
    if (isDate(v)) return dateText(v, tz);
    if (isPerson(v)) {
      const name = options.userName?.(v.id);
      return name && name.trim() ? name : v.id;
    }
    if (isPage(v)) {
      const title = options.pageTitle?.(v.id);
      return title && title.trim() ? title : v.id;
    }
    return '';
  };
  return render(value);
}

/** Value of a formula as the query engine filters and sorts it. */
export type FormulaQueryValue = number | string | boolean | string[] | null;

/**
 * Sortable / filterable form of a formula value:
 * - number, text, boolean: as is; empty: null
 * - date: `YYYY-MM-DD` (calendar day in `timezone`) for dates without time, else the full
 *   ISO-8601 UTC instant — both sort lexicographically and work with the query engine's
 *   date filters
 * - person / page: the uid / page id
 * - list: string[] (people/pages as ids, everything else as display text)
 */
export function formulaValueToQueryValue(value: FormulaValue, timezone: string = DEFAULT_TIMEZONE): FormulaQueryValue {
  const tz = safeTimeZone(timezone);
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value
      .filter((v) => v !== null)
      .map((v) => (isPerson(v) || isPage(v) ? v.id : formulaValueToPropertyText(v, { timezone: tz })));
  }
  if (isDate(value)) return value.time ? new Date(value.start).toISOString() : dayOfInstant(value.start, tz);
  if (isPerson(value) || isPage(value)) return value.id;
  return null;
}

// --- Coercing stored / external values -------------------------------------------------

/**
 * Turns a value from outside the engine (a cached `page.computed` entry, a rollup result,
 * a FormulaValue) into a FormulaValue of static type `type`. Accepts FormulaValues,
 * ISO strings and `{ start, end }` objects for dates, and uid / page-id strings for people
 * and pages. Unknown shapes become empty.
 */
export function coerceExternal(raw: unknown, type: FType, timezone: string = DEFAULT_TIMEZONE): FormulaValue {
  const tz = safeTimeZone(timezone);
  if (raw === null || raw === undefined) return null;
  if (type.kind === 'list') {
    const items = Array.isArray(raw) ? raw : [raw];
    return items.map((item) => coerceExternal(item, type.of, tz));
  }
  if (Array.isArray(raw)) {
    if (type.kind === 'any') return raw.map((item) => coerceExternal(item, type, tz));
    return raw.length === 0 ? null : coerceExternal(raw[0], type, tz);
  }
  if (isDate(raw)) {
    return makeDate(raw.start, raw.time === true, typeof raw.end === 'number' ? raw.end : null);
  }
  if (isPerson(raw) || isPage(raw)) return typeof raw.id === 'string' ? { type: raw.type, id: raw.id } : null;
  switch (type.kind) {
    case 'date': {
      if (typeof raw === 'number' && Number.isFinite(raw)) return makeDate(raw, true);
      const startText =
        typeof raw === 'string' ? raw : raw && typeof raw === 'object' ? (raw as { start?: unknown }).start : undefined;
      const endText = raw && typeof raw === 'object' ? (raw as { end?: unknown }).end : undefined;
      if (typeof startText !== 'string') return null;
      const start = parseIsoDate(startText, tz);
      if (!start) return null;
      const end = typeof endText === 'string' ? parseIsoDate(endText, tz) : null;
      return makeDate(start.ms, start.time || !!end?.time, end ? end.ms : null);
    }
    case 'person':
      return typeof raw === 'string' && raw ? person(raw) : null;
    case 'page':
      return typeof raw === 'string' && raw ? page(raw) : null;
    case 'number':
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
      if (typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))) return Number(raw);
      return null;
    case 'boolean':
      return typeof raw === 'boolean' ? raw : null;
    case 'text':
      if (typeof raw === 'string') return raw;
      if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
      return null;
    default:
      if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
      if (typeof raw === 'string' || typeof raw === 'boolean') return raw;
      if (raw && typeof raw === 'object' && typeof (raw as { start?: unknown }).start === 'string') {
        return coerceExternal(raw, { kind: 'date' }, tz);
      }
      return null;
  }
}
