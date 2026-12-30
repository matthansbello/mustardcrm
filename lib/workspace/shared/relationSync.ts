/**
 * Two-way relation sync planning (pure). When a row's relation changes, the rows it now points
 * at (or stopped pointing at) must show it in the paired property. The server executes the
 * plan; each write is idempotent, so the trigger a write causes finds nothing left to do.
 */
import { asStringArray } from './query/values';
import type { Database, Page, PropertyDef } from './types';

type RelationDef = PropertyDef & { type: 'relation' };

export interface RelationSyncOp {
  targetDatabaseId: string;
  reversePropertyId: string;
  /** Rows that must now include the source row. */
  add: string[];
  /** Rows that must no longer include it. */
  remove: string[];
}

/** Two-way relations of a database (with their pairing). */
export function twoWayRelations(database: Pick<Database, 'properties'>): RelationDef[] {
  return Object.values(database.properties).filter(
    (p): p is RelationDef => p.type === 'relation' && p.twoWay && !!p.reversePropertyId && !!p.targetDatabaseId
  );
}

/**
 * The reverse property, only when the pairing is mutual: it lives in the target database,
 * points back at this database and names this property as its pair. A forged or stale
 * one-sided pairing (clients can edit their own database's schema) syncs nothing.
 */
export function verifiedReverse(relation: RelationDef, sourceDatabaseId: string, target: Pick<Database, 'id' | 'properties'> | null): RelationDef | null {
  if (!target || target.id !== relation.targetDatabaseId) return null;
  const reverse = target.properties[relation.reversePropertyId ?? ''];
  if (!reverse || reverse.type !== 'relation') return null;
  if (reverse.targetDatabaseId !== sourceDatabaseId || reverse.reversePropertyId !== relation.id || !reverse.twoWay) return null;
  return reverse;
}

/** Most related rows one change may touch (keeps a single write's fan-out bounded). */
export const MAX_SYNC_FANOUT = 500;

/**
 * What to change for a row write. `before` null = created; `after` null or trashed-and-purged =
 * removed (every relation is treated as emptied). Self-references are ignored.
 */
export function planRelationSync(database: Pick<Database, 'id' | 'properties'>, before: Pick<Page, 'id' | 'properties'> | null, after: Pick<Page, 'id' | 'properties'> | null): RelationSyncOp[] {
  const rowId = (after ?? before)?.id;
  if (!rowId) return [];
  const ops: RelationSyncOp[] = [];
  for (const rel of twoWayRelations(database)) {
    const was = new Set(asStringArray(before?.properties?.[rel.id]));
    const now = new Set(asStringArray(after?.properties?.[rel.id]));
    const add = [...now].filter((id) => !was.has(id) && id !== rowId).slice(0, MAX_SYNC_FANOUT);
    const remove = [...was].filter((id) => !now.has(id) && id !== rowId).slice(0, MAX_SYNC_FANOUT);
    if (add.length || remove.length) ops.push({ targetDatabaseId: rel.targetDatabaseId, reversePropertyId: rel.reversePropertyId!, add, remove });
  }
  return ops;
}

/**
 * New value of the reverse property on one target row, or null when it is already right.
 * A limit of 1 replaces the previous page (that page's own trigger then unlinks itself).
 */
export function nextReverseValue(current: unknown, sourceRowId: string, mode: 'add' | 'remove', limit: number | undefined): string[] | null {
  const ids = asStringArray(current);
  if (mode === 'add') {
    if (ids.includes(sourceRowId)) return null;
    return limit === 1 ? [sourceRowId] : [...ids, sourceRowId];
  }
  if (!ids.includes(sourceRowId)) return null;
  return ids.filter((id) => id !== sourceRowId);
}
