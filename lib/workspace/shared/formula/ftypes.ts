/**
 * Static formula types. `any` is the escape hatch for values whose type cannot be known
 * statically (elements of `[1, "a"]`, rollups showing original values, ...); it is
 * compatible with every other type and is checked at runtime instead.
 */
import type { FormulaType, PropertyDef, RollupAggregation } from '../types';

export type ScalarKind = 'number' | 'text' | 'boolean' | 'date' | 'person' | 'page' | 'empty' | 'any';

export type FType = { kind: ScalarKind } | { kind: 'list'; of: FType };

export const T = {
  number: { kind: 'number' },
  text: { kind: 'text' },
  boolean: { kind: 'boolean' },
  date: { kind: 'date' },
  person: { kind: 'person' },
  page: { kind: 'page' },
  empty: { kind: 'empty' },
  any: { kind: 'any' },
} as const satisfies Record<ScalarKind, FType>;

export function listOf(of: FType): FType {
  return { kind: 'list', of };
}

export function isList(t: FType): t is { kind: 'list'; of: FType } {
  return t.kind === 'list';
}

/** Element type of a list type; `any` for `any`/`empty`; null for non-lists. */
export function elementType(t: FType): FType | null {
  if (t.kind === 'list') return t.of;
  if (t.kind === 'any' || t.kind === 'empty') return T.any;
  return null;
}

export function typeToString(t: FType): string {
  if (t.kind === 'list') return t.of.kind === 'any' ? 'list' : `list of ${typeToString(t.of)}`;
  return t.kind;
}

export function sameType(a: FType, b: FType): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'list' && b.kind === 'list') return sameType(a.of, b.of);
  return true;
}

/** Whether `t` is (possibly) of kind `kind` — `any` and `empty` fit every kind. */
export function fits(t: FType, kind: ScalarKind | 'list'): boolean {
  return t.kind === kind || t.kind === 'any' || t.kind === 'empty';
}

/**
 * Common type of two branches (`if`, ternary, list items). Equal types stay; `empty`
 * yields to the other; lists unify element-wise; anything else becomes `any`.
 */
export function unify(a: FType, b: FType): FType {
  if (a.kind === 'empty') return b;
  if (b.kind === 'empty') return a;
  if (a.kind === 'list' && b.kind === 'list') return listOf(unify(a.of, b.of));
  if (sameType(a, b)) return a;
  return T.any;
}

/** The stored `resultType` of a formula property for a static type. */
export function toFormulaType(t: FType): FormulaType | null {
  return t.kind === 'any' ? null : t.kind;
}

/** Static type of a rollup by aggregation. */
export function rollupType(aggregation: RollupAggregation): FType {
  switch (aggregation) {
    case 'earliest':
    case 'latest':
      return T.date;
    case 'show_original':
      return listOf(T.any);
    default:
      return T.number;
  }
}

/**
 * Static type of a non-formula property. Formula properties are resolved by the checker
 * (they need their own expression checked); this returns `any` for them.
 */
export function propertyType(prop: PropertyDef): FType {
  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
    case 'select':
    case 'status':
    case 'crm_link':
      return T.text;
    case 'multi_select':
    case 'files':
      return listOf(T.text);
    case 'number':
    case 'unique_id':
      return T.number;
    case 'checkbox':
      return T.boolean;
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return T.date;
    case 'person':
      return listOf(T.person);
    case 'created_by':
    case 'last_edited_by':
      return T.person;
    case 'relation':
      return listOf(T.page);
    case 'rollup':
      return rollupType(prop.aggregation);
    case 'formula':
    default:
      return T.any;
  }
}
