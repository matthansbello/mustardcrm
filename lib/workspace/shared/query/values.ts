/**
 * Reading and normalising row values for the query engine.
 *
 * Stored values come from Firestore (and CSV import), so every reader here is defensive:
 * a value of the wrong shape is treated as empty rather than throwing.
 */
import type { FileValue, PropertyDef, PropertyType, RowRecord, SelectOption } from '../types';
import { displayName, type QueryContext } from './context';
import { calendarDay } from './dates';
import { DEFAULT_TIMEZONE } from '../config';

export type StatusGroupKey = 'todo' | 'inProgress' | 'complete';
export const STATUS_GROUP_ORDER: readonly StatusGroupKey[] = ['todo', 'inProgress', 'complete'];

export const TEXT_LIKE_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>(['title', 'text', 'url', 'email', 'phone']);
export const NUMBER_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>(['number', 'unique_id']);
export const DATE_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>(['date', 'created_time', 'last_edited_time']);
export const PERSON_TYPES: ReadonlySet<PropertyType> = new Set<PropertyType>(['person', 'created_by', 'last_edited_by']);

/** The raw value of `prop` on `row`, resolving computed property types. */
export function getRowValue(row: RowRecord, prop: PropertyDef): unknown {
  switch (prop.type) {
    case 'title':
      return row.title;
    case 'created_time':
      return row.createdAt;
    case 'last_edited_time':
      return row.lastEditedAt;
    case 'created_by':
      return [row.createdBy];
    case 'last_edited_by':
      return [row.lastEditedBy];
    case 'unique_id':
      return typeof row.rowNumber === 'number' ? row.rowNumber : null;
    default:
      return row.properties?.[prop.id] ?? null;
  }
}

// --- Coercion -------------------------------------------------------------

export function asString(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Finite number, or a non-blank numeric string; else null. */
export function asNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Non-empty strings of an array (a lone string becomes a one-item list). */
export function asStringArray(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : [];
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string' && v !== '');
}

/** Start of a date value: a DateValue's `start`, or a bare date string. */
export function asDateStart(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() ? value : null;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const start = (value as { start?: unknown }).start;
    return typeof start === 'string' && start.trim() ? start : null;
  }
  return null;
}

export function asDateEnd(value: unknown): string | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const end = (value as { end?: unknown }).end;
    return typeof end === 'string' && end.trim() ? end : null;
  }
  return null;
}

export function asFiles(value: unknown): FileValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (v): v is FileValue => !!v && typeof v === 'object' && typeof (v as { url?: unknown }).url === 'string',
  );
}

// --- Options ----------------------------------------------------------------

/** Options of a select / multi_select / status property, in display order. */
export function optionsOf(prop: PropertyDef): SelectOption[] {
  if (prop.type === 'select' || prop.type === 'multi_select') return prop.options ?? [];
  if (prop.type === 'status') {
    const g = prop.groups;
    return [...(g?.todo ?? []), ...(g?.inProgress ?? []), ...(g?.complete ?? [])];
  }
  return [];
}

export function findOption(prop: PropertyDef, id: string): SelectOption | undefined {
  return optionsOf(prop).find((o) => o.id === id);
}

/** Status group an option belongs to, or null. */
export function statusGroupOf(prop: PropertyDef, optionId: string): StatusGroupKey | null {
  if (prop.type !== 'status' || !prop.groups) return null;
  for (const key of STATUS_GROUP_ORDER) {
    if ((prop.groups[key] ?? []).some((o) => o.id === optionId)) return key;
  }
  return null;
}

/** Option ids of a select/status/multi_select value that still exist in the schema. */
export function knownOptionIds(value: unknown, prop: PropertyDef): string[] {
  const known = new Set(optionsOf(prop).map((o) => o.id));
  return asStringArray(value).filter((id) => known.has(id));
}

// --- Emptiness ----------------------------------------------------------------

/**
 * Whether a value counts as empty for `is_empty`, sorting (empties last), grouping and
 * calculations.
 * - Text: blank after trimming.
 * - select / status / multi_select: no option that still exists in the schema (a dangling
 *   id left behind by a deleted option is empty).
 * - Date: missing or unparseable start.
 * - Checkbox: never empty (unchecked is a value; use `checked` / `unchecked`).
 */
export function isEmptyValue(value: unknown, prop: PropertyDef): boolean {
  switch (prop.type) {
    case 'checkbox':
      return false;
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return (asString(value) ?? '').trim() === '';
    case 'number':
    case 'unique_id':
      return asNumber(value) === null;
    case 'select':
    case 'status':
    case 'multi_select':
      return knownOptionIds(value, prop).length === 0;
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
    case 'crm_link':
      return asStringArray(value).length === 0;
    case 'files':
      return asFiles(value).length === 0;
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const start = asDateStart(value);
      return start === null || calendarDay(start, DEFAULT_TIMEZONE) === null;
    }
    default:
      return isGenericEmpty(value);
  }
}

function isGenericEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (typeof value === 'number') return !Number.isFinite(value);
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return 'start' in value ? asDateStart(value) === null : Object.keys(value).length === 0;
  return false;
}

// --- Plain text -------------------------------------------------------------------

/**
 * Plain-text rendering used by search and CSV export.
 * - text-like: the string as stored
 * - number: raw number (`1234.5`, no currency formatting, so CSV round-trips)
 * - unique_id: `PREFIX-12` or `12`
 * - select / status: option name; multi_select: names joined ", "
 * - person / created_by / last_edited_by: display names joined ", " (uid fallback)
 * - date: `start`, or `start → end` for a range (stored strings, not reformatted)
 * - created_time / last_edited_time: the ISO string
 * - checkbox: "Yes" / "No"
 * - files: file names joined ", "
 * - relation: related row titles joined ", " (via ctx.pageTitle; 'Untitled' when unknown)
 * - crm_link: CRM record labels via ctx.crmLabel (the record id when not resolved)
 * Empty values render as ''.
 */
export function valueToText(value: unknown, prop: PropertyDef, ctx?: Pick<QueryContext, 'userName' | 'pageTitle' | 'crmLabel'>): string {
  switch (prop.type) {
    case 'checkbox':
      return value === true ? 'Yes' : 'No';
    case 'number': {
      const n = asNumber(value);
      return n === null ? '' : String(n);
    }
    case 'unique_id': {
      const n = asNumber(value);
      if (n === null) return '';
      return prop.prefix ? `${prop.prefix}-${n}` : String(n);
    }
    case 'select':
    case 'status':
    case 'multi_select': {
      const options = optionsOf(prop);
      return asStringArray(value)
        .map((id) => options.find((o) => o.id === id)?.name)
        .filter((n): n is string => !!n)
        .join(', ');
    }
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return asStringArray(value)
        .map((uid) => displayName(uid, ctx))
        .join(', ');
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const start = asDateStart(value);
      if (!start) return '';
      const end = asDateEnd(value);
      return end ? `${start} → ${end}` : start;
    }
    case 'files':
      return asFiles(value)
        .map((f) => f.name || f.url)
        .join(', ');
    case 'relation':
      return asStringArray(value)
        .map((id) => (ctx?.pageTitle ? ctx.pageTitle(id) || 'Untitled' : id))
        .join(', ');
    case 'crm_link':
      // Resolved labels in the browser; record ids elsewhere (CSV round-trips the ids).
      return asStringArray(value)
        .map((id) => ctx?.crmLabel?.(prop.crmCollection, id) || id)
        .join(', ');
    default: {
      if (typeof value === 'string') return value;
      if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
      if (typeof value === 'boolean') return value ? 'Yes' : 'No';
      if (Array.isArray(value)) return asStringArray(value).join(', ');
      return asDateStart(value) ?? '';
    }
  }
}
