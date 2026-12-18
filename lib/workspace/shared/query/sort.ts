/**
 * Multi-key row sort.
 *
 * - Empty values always sort last, whatever the direction.
 * - Ties fall back to the manual order (`sortKey`, compared by code unit), then to the input
 *   order, so the result is deterministic whatever order the snapshot listener delivered.
 * - With no applicable sorts, rows are in manual order.
 */
import type { PropertyDef, RowRecord, SortSpec } from '../types';
import { compareKeys } from '../sortKey';
import { displayName, type QueryContext, type Schema } from './context';
import { safeTimeZone, toInstant } from './dates';
import { asDateStart, asFiles, asNumber, asString, asStringArray, getRowValue, isEmptyValue, optionsOf, valueToText } from './values';

/** Natural, case- and accent-insensitive text order ("Item 2" < "Item 10"). */
export const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

type Key = number | string | null;

/** Builds a function returning the sort key of a row for one property (null = empty). */
function keyFn(prop: PropertyDef, ctx: QueryContext): (row: RowRecord) => Key {
  switch (prop.type) {
    case 'number':
    case 'unique_id':
      return (row) => asNumber(getRowValue(row, prop));
    case 'checkbox':
      return (row) => (getRowValue(row, prop) === true ? 1 : 0);
    case 'select':
    case 'status':
    case 'multi_select': {
      // Status options are flattened todo → inProgress → complete by optionsOf.
      const order = new Map(optionsOf(prop).map((o, i) => [o.id, i]));
      return (row) => {
        for (const id of asStringArray(getRowValue(row, prop))) {
          const i = order.get(id);
          if (i !== undefined) return i;
        }
        return null;
      };
    }
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const tz = safeTimeZone(ctx.timezone);
      return (row) => {
        const start = asDateStart(getRowValue(row, prop));
        return start ? toInstant(start, tz) : null;
      };
    }
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return (row) => {
        const first = asStringArray(getRowValue(row, prop))[0];
        return first ? displayName(first, ctx) : null;
      };
    case 'files':
      return (row) => {
        const f = asFiles(getRowValue(row, prop))[0];
        return f ? f.name || f.url : null;
      };
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return (row) => {
        const s = (asString(getRowValue(row, prop)) ?? '').trim();
        return s === '' ? null : s;
      };
    default:
      return (row) => {
        const v = getRowValue(row, prop);
        if (isEmptyValue(v, prop)) return null;
        const s = valueToText(v, prop, ctx).trim();
        return s === '' ? null : s;
      };
  }
}

function compareKey(a: Key, b: Key): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : a > b ? 1 : 0;
  return textCollator.compare(String(a), String(b));
}

/** Returns a new array of `rows` sorted by `sorts`. Does not mutate the input. */
export function sortRows(rows: RowRecord[], sorts: SortSpec[] | null | undefined, schema: Schema, ctx: QueryContext): RowRecord[] {
  const specs = (sorts ?? [])
    .map((s) => ({ prop: schema[s.propertyId], dir: s.direction === 'desc' ? -1 : 1 }))
    .filter((s): s is { prop: PropertyDef; dir: 1 | -1 } => !!s.prop);
  const fns = specs.map((s) => keyFn(s.prop, ctx));

  const decorated = rows.map((row, index) => ({ row, index, keys: fns.map((fn) => fn(row)) }));
  decorated.sort((a, b) => {
    for (let i = 0; i < specs.length; i++) {
      const ka = a.keys[i];
      const kb = b.keys[i];
      if (ka === null || kb === null) {
        if (ka === kb) continue;
        return ka === null ? 1 : -1; // empties last in both directions
      }
      const c = compareKey(ka, kb);
      if (c !== 0) return c * specs[i].dir;
    }
    const k = compareKeys(a.row.sortKey ?? '', b.row.sortKey ?? '');
    return k !== 0 ? k : a.index - b.index;
  });
  return decorated.map((d) => d.row);
}
