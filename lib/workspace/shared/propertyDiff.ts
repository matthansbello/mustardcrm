/**
 * What changed on a database row, for the Updates feed and "assigned" notifications.
 * Pure (no Firebase), shared by Cloud Functions and tests.
 */
import { propertyOptions } from './properties';
import type { Database, DateValue, FileValue, PropertyDef, PropertyValue } from './types';

export interface PropertyChange {
  propertyId: string;
  name: string;
  type: PropertyDef['type'];
  from: string;
  to: string;
  /** person properties: uids added by this change. */
  addedPeople: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Short, human display of a stored value (option names, people names, dates). */
export function displayValue(prop: PropertyDef, value: PropertyValue | undefined, nameOf: (uid: string) => string = (u) => u): string {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && !value.length)) return '';
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select': {
      const opts = propertyOptions(prop);
      const ids = Array.isArray(value) ? (value as string[]) : [String(value)];
      return ids.map((id) => opts.find((o) => o.id === id)?.name || 'Deleted option').join(', ');
    }
    case 'person':
      return (value as string[]).map(nameOf).join(', ');
    case 'checkbox':
      return value ? 'Checked' : 'Unchecked';
    case 'date': {
      const d = value as DateValue;
      return d.end ? `${d.start} → ${d.end}` : d.start;
    }
    case 'files':
      return (value as FileValue[]).map((f) => f.name).join(', ');
    case 'relation':
      return `${(value as string[]).length} linked`;
    default:
      return String(value).slice(0, 200);
  }
}

/** Changed, user-editable properties between two versions of a row's `properties` map. */
export function diffProperties(
  database: Pick<Database, 'properties' | 'propertyOrder'>,
  before: Record<string, PropertyValue> | undefined,
  after: Record<string, PropertyValue> | undefined,
  nameOf?: (uid: string) => string
): PropertyChange[] {
  const out: PropertyChange[] = [];
  const b = before || {};
  const a = after || {};
  const ids = [...new Set([...database.propertyOrder, ...Object.keys(a), ...Object.keys(b)])];
  for (const id of ids) {
    const prop = database.properties[id];
    if (!prop || prop.type === 'title' || same(b[id], a[id])) continue;
    const prevPeople = prop.type === 'person' && Array.isArray(b[id]) ? (b[id] as string[]) : [];
    const nextPeople = prop.type === 'person' && Array.isArray(a[id]) ? (a[id] as string[]) : [];
    out.push({
      propertyId: id,
      name: prop.name,
      type: prop.type,
      from: displayValue(prop, b[id], nameOf),
      to: displayValue(prop, a[id], nameOf),
      addedPeople: nextPeople.filter((u) => !prevPeople.includes(u)),
    });
  }
  return out;
}
