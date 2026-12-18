/**
 * Fractional-index sort keys for sibling order (sidebar tree, rows, views, options).
 * Keys must be compared by code unit (`compareKeys`), never with localeCompare.
 */
import { generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Key that sorts between `before` and `after` (either may be null for the ends). */
export function keyBetween(before: string | null | undefined, after: string | null | undefined): string {
  // Guard against callers passing the neighbours in the wrong order.
  if (before && after && compareKeys(before, after) > 0) return generateKeyBetween(after, before);
  if (before && after && before === after) return generateKeyBetween(before, null);
  return generateKeyBetween(before ?? null, after ?? null);
}

export const keyAfter = (last: string | null | undefined) => generateKeyBetween(last ?? null, null);
export const keyBefore = (first: string | null | undefined) => generateKeyBetween(null, first ?? null);

export function keysAfter(last: string | null | undefined, n: number): string[] {
  return generateNKeysBetween(last ?? null, null, n);
}

/** Last key of a list of items (by sortKey), or null when empty. */
export function lastKey(items: { sortKey: string }[]): string | null {
  let max: string | null = null;
  for (const item of items) if (max === null || compareKeys(item.sortKey, max) > 0) max = item.sortKey;
  return max;
}

export function bySortKey<T extends { sortKey: string }>(a: T, b: T): number {
  return compareKeys(a.sortKey, b.sortKey);
}
