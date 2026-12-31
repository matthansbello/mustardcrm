/** "Search within database": case-insensitive substring over a row's text. */
import type { PropertyType, RowRecord } from '../types';
import type { QueryContext, Schema } from './context';
import { getRowValue, valueToText } from './values';

/**
 * Types left out of search: their text ("Yes"/"No", full ISO timestamps) would make short
 * queries like "no" or "2026" match nearly every row.
 */
const UNSEARCHABLE = new Set<PropertyType>(['checkbox', 'created_time', 'last_edited_time']);

/** Lower-cased searchable text of a row: title + valueToText of every searchable property. */
export function rowSearchText(row: RowRecord, schema: Schema, ctx?: Pick<QueryContext, 'userName' | 'pageTitle' | 'crmLabel'>): string {
  const parts: string[] = [row.title ?? ''];
  for (const prop of Object.values(schema)) {
    if (prop.type === 'title' || UNSEARCHABLE.has(prop.type)) continue;
    const text = valueToText(getRowValue(row, prop), prop, ctx);
    if (text) parts.push(text);
  }
  return parts.join('\n').toLowerCase();
}

/** True when the trimmed query is empty or occurs in the row's text (case-insensitive). */
export function matchesSearch(row: RowRecord, query: string | null | undefined, schema: Schema, ctx?: Pick<QueryContext, 'userName' | 'pageTitle' | 'crmLabel'>): boolean {
  const q = (query ?? '').trim().toLowerCase();
  if (!q) return true;
  return rowSearchText(row, schema, ctx).includes(q);
}
