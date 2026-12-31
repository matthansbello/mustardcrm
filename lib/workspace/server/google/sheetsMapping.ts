/**
 * Sheets ↔ database mapping (notionprd.md §8.3): column type detection for "Import a Sheet
 * tab as a database", and view → rows of strings for "Scheduled one-way export". Pure.
 */
import { nextColor } from '../../shared/properties';
import { shortId } from '../../shared/ids';
import { getRowValue, valueToText, type QueryContext } from '../../shared/query';
import { formatDateForDisplay } from '../../shared/query/dates';
import type { Currency, PropertyDef, PropertyValue, RowRecord, SelectOption } from '../../shared/types';

export type DetectedType = 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'url' | 'email' | 'phone';

export interface DetectedColumn {
  index: number;
  name: string;
  type: DetectedType;
  /** select / multi_select option names, in first-seen order. */
  options?: string[];
  includeTime?: boolean;
  /** How day/month are ordered in slash dates. */
  dateOrder?: 'dmy' | 'mdy';
  numberFormat?: 'number' | 'percent' | 'currency';
  currency?: Currency;
}

const SAMPLE = 1000;
const MAX_OPTIONS = 50;
const CURRENCY: Record<string, Currency> = { '₦': 'NGN', $: 'USD', '£': 'GBP', '€': 'EUR', NGN: 'NGN', USD: 'USD', GBP: 'GBP', EUR: 'EUR' };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[A-Za-z]{2,}$/;
const URL_RE = /^https?:\/\/\S+$/i;
const PHONE = /^(\+|0)[\d\s().-]{8,19}$/;
const BOOL_TRUE = new Set(['true', 'yes', 'y', '✓', '✔', 'checked']);
const BOOL_FALSE = new Set(['false', 'no', 'n', '', 'unchecked']);

// --- Cell parsers ----------------------------------------------------------------------------

export function parseNumber(raw: string): { value: number; kind: 'number' | 'percent' | 'currency'; currency?: Currency } | null {
  let s = raw.trim();
  if (!s) return null;
  let kind: 'number' | 'percent' | 'currency' = 'number';
  let currency: Currency | undefined;
  const neg = /^\(.*\)$/.test(s);
  if (neg) s = s.slice(1, -1);
  const cur = /^(₦|\$|£|€|NGN|USD|GBP|EUR)\s?/.exec(s) || /\s?(₦|\$|£|€|NGN|USD|GBP|EUR)$/.exec(s);
  if (cur) {
    kind = 'currency';
    currency = CURRENCY[cur[1]];
    s = s.replace(cur[0], '');
  }
  if (s.endsWith('%')) {
    if (kind === 'currency') return null;
    kind = 'percent';
    s = s.slice(0, -1);
  }
  s = s.trim();
  if (!/^[-+]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$|^[-+]?\.\d+$/.test(s)) return null;
  let value = Number(s.replace(/,/g, ''));
  if (!Number.isFinite(value)) return null;
  if (neg) value = -value;
  // Stored like the editor stores percents: 0.25 for 25 %.
  if (kind === 'percent') value = value / 100;
  return { value, kind, currency };
}

const pad = (n: number) => String(n).padStart(2, '0');

function validDay(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || y < 1000 || y > 9999) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

function timePart(rest: string | undefined): string | null | false {
  if (!rest || !rest.trim()) return null;
  const m = /^\s*[T ]?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(rest);
  if (!m) return false;
  let h = Number(m[1]);
  const min = Number(m[2]);
  if (m[4]) {
    const pm = m[4].toLowerCase() === 'pm';
    if (h < 1 || h > 12) return false;
    h = (h % 12) + (pm ? 12 : 0);
  }
  if (h > 23 || min > 59) return false;
  return `${pad(h)}:${pad(min)}`;
}

/**
 * A date cell → stored date string ('YYYY-MM-DD' or local 'YYYY-MM-DDTHH:mm'). Accepts ISO,
 * d/m/y or m/d/y (per `order`), "5 Jan 2026", "Jan 5, 2026", each with an optional time.
 */
export function parseDate(raw: string, order: 'dmy' | 'mdy' = 'dmy'): string | null {
  const s = raw.trim();
  if (!s) return null;
  let y = 0;
  let mo = 0;
  let d = 0;
  let rest: string | undefined;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(.*)$/.exec(s);
  if (m) {
    [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    rest = m[4];
  } else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(.*)$/.exec(s))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    [d, mo] = order === 'dmy' ? [a, b] : [b, a];
    y = Number(m[3]);
    rest = m[4];
  } else if ((m = /^(\d{1,2})\s+([A-Za-z]{3,9})\.?,?\s+(\d{4})(.*)$/.exec(s))) {
    d = Number(m[1]);
    mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    y = Number(m[3]);
    rest = m[4];
  } else if ((m = /^([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})(.*)$/.exec(s))) {
    mo = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
    d = Number(m[2]);
    y = Number(m[3]);
    rest = m[4];
  } else return null;
  if (!validDay(y, mo, d)) return null;
  const t = timePart(rest?.replace(/^,/, ''));
  if (t === false) return null;
  const day = `${y}-${pad(mo)}-${pad(d)}`;
  return t ? `${day}T${t}` : day;
}

export function parseCheckbox(raw: string): boolean | null {
  const s = raw.trim().toLowerCase();
  if (BOOL_TRUE.has(s)) return true;
  if (BOOL_FALSE.has(s)) return false;
  return null;
}

const splitMulti = (raw: string) =>
  raw
    .split(/[,;]/)
    .map((t) => t.trim())
    .filter(Boolean);

// --- Detection -------------------------------------------------------------------------------

function detectDateOrder(values: string[]): 'dmy' | 'mdy' {
  let dmy = 0;
  let mdy = 0;
  for (const v of values) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}/.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy++;
    if (Number(m[2]) > 12) mdy++;
  }
  // MustardHQ is in Lagos: day-first unless the data proves otherwise.
  return mdy > dmy ? 'mdy' : 'dmy';
}

export function detectOne(index: number, name: string, values: string[]): DetectedColumn {
  const filled = values.map((v) => v.trim()).filter(Boolean);
  const base = { index, name: name.trim() || `Column ${index + 1}` };
  if (!filled.length) return { ...base, type: 'text' };

  if (filled.every((v) => parseCheckbox(v) !== null) && filled.some((v) => /^(true|false|yes|no)$/i.test(v))) return { ...base, type: 'checkbox' };
  if (filled.every((v) => EMAIL.test(v))) return { ...base, type: 'email' };
  if (filled.every((v) => URL_RE.test(v))) return { ...base, type: 'url' };
  if (filled.every((v) => PHONE.test(v) && v.replace(/\D/g, '').length >= 9)) return { ...base, type: 'phone' };

  const numbers = filled.map(parseNumber);
  if (numbers.every(Boolean)) {
    const kinds = new Set(numbers.map((n) => n!.kind));
    const currencies = new Set(numbers.map((n) => n!.currency).filter(Boolean));
    if (kinds.size === 1 && kinds.has('percent')) return { ...base, type: 'number', numberFormat: 'percent' };
    if (kinds.has('currency') && !kinds.has('percent') && currencies.size === 1) {
      return { ...base, type: 'number', numberFormat: 'currency', currency: [...currencies][0] as Currency };
    }
    if (!kinds.has('percent') && !kinds.has('currency')) return { ...base, type: 'number', numberFormat: 'number' };
  }

  const order = detectDateOrder(filled);
  const dates = filled.map((v) => parseDate(v, order));
  if (dates.every(Boolean)) return { ...base, type: 'date', dateOrder: order, includeTime: dates.some((d) => d!.includes('T')) };

  // Repeated short values → select; comma-separated repeated tokens → multi-select.
  const short = filled.every((v) => v.length <= 60);
  if (short) {
    const distinct = [...new Set(filled)];
    const limit = Math.max(2, Math.min(MAX_OPTIONS, Math.floor(filled.length * 0.5)));
    if (filled.some((v) => /[,;]/.test(v))) {
      const tokens = filled.flatMap(splitMulti);
      const distinctTokens = [...new Set(tokens)];
      if (distinctTokens.length <= MAX_OPTIONS && tokens.length >= distinctTokens.length * 2 && distinctTokens.every((t) => t.length <= 40)) {
        return { ...base, type: 'multi_select', options: distinctTokens };
      }
    } else if (distinct.length <= limit && filled.length >= distinct.length * 2) {
      return { ...base, type: 'select', options: distinct };
    }
  }
  return { ...base, type: 'text' };
}

/** Pick the title column: one named like "Name"/"Title", else the first text column, else the first. */
function titleIndex(cols: DetectedColumn[]): number {
  const named = cols.find((c) => /^(name|title|task|item|subject|company|full name)$/i.test(c.name.trim()));
  if (named) return named.index;
  const text = cols.find((c) => c.type === 'text');
  return text ? text.index : 0;
}

/**
 * Detect column types from a header row and data rows (strings, as the Sheets API returns
 * with FORMATTED_VALUE). Exactly one column becomes the title.
 */
export function detectColumns(header: string[], rows: string[][]): DetectedColumn[] {
  const width = Math.max(header.length, ...rows.slice(0, SAMPLE).map((r) => r.length), 1);
  const sample = rows.slice(0, SAMPLE);
  const seen = new Map<string, number>();
  const cols: DetectedColumn[] = [];
  for (let i = 0; i < width; i++) {
    let name = (header[i] || '').trim() || `Column ${i + 1}`;
    // Property names must be unique within a database.
    const n = (seen.get(name.toLowerCase()) || 0) + 1;
    seen.set(name.toLowerCase(), n);
    if (n > 1) name = `${name} (${n})`;
    cols.push(detectOne(i, name, sample.map((r) => String(r[i] ?? ''))));
  }
  const t = titleIndex(cols);
  cols[t] = { index: t, name: cols[t].name, type: 'title' };
  return cols;
}

// --- Schema + rows ---------------------------------------------------------------------------

export interface ImportSchema {
  properties: Record<string, PropertyDef>;
  propertyOrder: string[];
  titlePropertyId: string;
  /** column index → property id */
  columnProperty: Map<number, string>;
}

export function buildSchema(cols: DetectedColumn[]): ImportSchema {
  const properties: Record<string, PropertyDef> = {};
  const propertyOrder: string[] = [];
  const columnProperty = new Map<number, string>();
  let titlePropertyId = 'title';
  for (const c of cols) {
    const id = c.type === 'title' ? 'title' : shortId();
    let def: PropertyDef;
    switch (c.type) {
      case 'title':
        titlePropertyId = id;
        def = { id, name: c.name, type: 'title' };
        break;
      case 'number':
        def = { id, name: c.name, type: 'number', format: c.numberFormat || 'number', ...(c.currency ? { currency: c.currency } : {}) };
        break;
      case 'date':
        def = { id, name: c.name, type: 'date', includeTime: !!c.includeTime, dateFormat: 'short' };
        break;
      case 'select':
      case 'multi_select': {
        const options: SelectOption[] = [];
        for (const name of c.options || []) options.push({ id: shortId(), name, color: nextColor(options) });
        def = { id, name: c.name, type: c.type, options };
        break;
      }
      default:
        def = { id, name: c.name, type: c.type } as PropertyDef;
    }
    properties[id] = def;
    propertyOrder.push(id);
    columnProperty.set(c.index, id);
  }
  // The title goes first, like every database.
  propertyOrder.sort((a, b) => (a === titlePropertyId ? -1 : b === titlePropertyId ? 1 : 0));
  return { properties, propertyOrder, titlePropertyId, columnProperty };
}

/** One cell → stored property value (undefined = leave empty). */
export function cellValue(raw: string, col: DetectedColumn, def: PropertyDef): PropertyValue | undefined {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  switch (def.type) {
    case 'number':
      return parseNumber(s)?.value ?? undefined;
    case 'checkbox':
      return parseCheckbox(s) ?? undefined;
    case 'date': {
      const d = parseDate(s, col.dateOrder || 'dmy');
      return d ? { start: d, end: null } : undefined;
    }
    case 'select': {
      const opt = def.options.find((o) => o.name === s);
      return opt ? opt.id : undefined;
    }
    case 'multi_select': {
      const ids = splitMulti(s)
        .map((t) => def.options.find((o) => o.name === t)?.id)
        .filter((id): id is string => !!id);
      return ids.length ? [...new Set(ids)] : undefined;
    }
    default:
      return s.slice(0, 10_000);
  }
}

export function sheetRowsToRows(cols: DetectedColumn[], schema: ImportSchema, rows: string[][]): { title: string; properties: Record<string, PropertyValue> }[] {
  const titleCol = cols.find((c) => c.type === 'title')!;
  return rows
    .filter((r) => r.some((v) => String(v ?? '').trim()))
    .map((r) => {
      const properties: Record<string, PropertyValue> = {};
      for (const c of cols) {
        if (c.type === 'title') continue;
        const id = schema.columnProperty.get(c.index)!;
        const v = cellValue(String(r[c.index] ?? ''), c, schema.properties[id]);
        if (v !== undefined) properties[id] = v;
      }
      return { title: String(r[titleCol.index] ?? '').trim().slice(0, 2000), properties };
    });
}

// --- Export ----------------------------------------------------------------------------------

/**
 * Rows of strings for a Sheet: a header row of property names, then one row per record in
 * the given order. Dates are written readably; numbers stay numbers.
 */
export function rowsForSheet(
  rows: RowRecord[],
  schema: Record<string, PropertyDef>,
  propertyIds: string[],
  ctx: Pick<QueryContext, 'userName' | 'pageTitle' | 'timezone'>
): (string | number | boolean)[][] {
  const props = propertyIds.map((id) => schema[id]).filter((p): p is PropertyDef => !!p && p.type !== 'button');
  const header = props.map((p) => p.name);
  const body = rows.map((row) =>
    props.map((p): string | number | boolean => {
      const value = getRowValue(row, p);
      if (p.type === 'number' && typeof value === 'number') return value;
      if (p.type === 'checkbox') return value === true;
      if ((p.type === 'date' || p.type === 'created_time' || p.type === 'last_edited_time') && value) {
        const v = value as { start?: string; end?: string | null } | string;
        const start = typeof v === 'string' ? v : v.start || '';
        const end = typeof v === 'string' ? null : v.end;
        const fmt = (s: string) => formatDateForDisplay(s, ctx.timezone);
        return end ? `${fmt(start)} → ${fmt(end)}` : fmt(start);
      }
      return valueToText(value, p, ctx);
    })
  );
  return [header, ...body];
}

/** Spreadsheet id from an id or a docs.google.com/spreadsheets URL. */
export function spreadsheetIdFrom(input: string): string | null {
  const s = input.trim();
  const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(s);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : null;
}

/** Google Doc / Drive file id from an id or a docs.google.com / drive.google.com URL. */
export function driveFileIdFrom(input: string): string | null {
  const s = input.trim();
  const m = /\/(?:document|file|spreadsheets|presentation)\/d\/([A-Za-z0-9_-]{20,})/.exec(s) || /[?&]id=([A-Za-z0-9_-]{20,})/.exec(s);
  if (m) return m[1];
  return /^[A-Za-z0-9_-]{20,}$/.test(s) ? s : null;
}
