/**
 * Relations and rollups (notionprd.md §3.3, §8.1). Pure: shared by the browser (computed
 * values for views, filters, sorts) and the server.
 *
 * - A relation value is `string[]` of row page ids in `row.properties[relationId]`.
 * - A rollup reads a relation, looks up the related rows in the target database and
 *   aggregates one of their properties. Rollups are computed, never stored on rows: callers
 *   run `applyRollups()` before the query engine, which then sees each rollup as a plain
 *   property of its *result* type (`rollupResultDef`), so filters, sorts, grouping, search,
 *   calculations and CSV all work on rollups without special cases.
 */
import type { DateValue, PropertyDef, PropertyValue, RollupAggregation, RowRecord, SelectOption } from './types';
import type { QueryContext, Schema } from './query/context';
import { calendarDay, dayIndex, safeTimeZone, toInstant } from './query/dates';
import { asDateStart, asFiles, asNumber, asStringArray, getRowValue, isEmptyValue, knownOptionIds, optionsOf, statusGroupOf, valueToText } from './query/values';
import { formulaResultDef } from './formula/apply';
import { T, listOf, type FType } from './formula/ftypes';

export type RelationDef = PropertyDef & { type: 'relation' };
export type RollupDef = PropertyDef & { type: 'rollup' };

/** Rows of one database, for lookups. */
export interface RelatedDatabase {
  schema: Schema;
  titlePropertyId: string;
  rowsById: Map<string, RowRecord>;
}

/** Target databases by id (the database itself included for self-relations). */
export type RelatedData = Map<string, RelatedDatabase>;

export const ROLLUP_LABEL: Record<RollupAggregation, string> = {
  show_original: 'Show original',
  count: 'Count all',
  count_values: 'Count values',
  unique: 'Count unique values',
  sum: 'Sum',
  average: 'Average',
  min: 'Min',
  max: 'Max',
  median: 'Median',
  range: 'Range',
  earliest: 'Earliest date',
  latest: 'Latest date',
  percent_checked: 'Percent checked',
  percent_complete: 'Percent complete',
};

const NUMBER_AGGS = new Set<RollupAggregation>(['sum', 'average', 'min', 'max', 'median', 'range']);
const DATE_LIKE = new Set(['date', 'created_time', 'last_edited_time']);

/**
 * A rollup over a formula aggregates the formula's values as its stored result type (the
 * related rows carry the server-cached `computed.formulas`, merged into their properties).
 */
export function rollupTargetDef(target: PropertyDef): PropertyDef;
export function rollupTargetDef(target: PropertyDef | undefined): PropertyDef | undefined;
export function rollupTargetDef(target: PropertyDef | undefined): PropertyDef | undefined {
  if (target?.type !== 'formula') return target;
  const t = target.resultType;
  const type: FType = !t || t === 'empty' ? T.text : t === 'list' ? listOf(T.any) : ({ kind: t } as FType);
  return formulaResultDef(target, type, { includeTime: true });
}

/** Aggregations that make sense for a target property, in menu order. */
export function rollupAggregationsFor(rawTarget: PropertyDef | undefined): RollupAggregation[] {
  const target = rollupTargetDef(rawTarget);
  const base: RollupAggregation[] = ['show_original', 'count', 'count_values', 'unique'];
  if (!target) return base;
  if (target.type === 'number' || target.type === 'unique_id') return [...base, 'sum', 'average', 'min', 'max', 'median', 'range'];
  if (DATE_LIKE.has(target.type)) return [...base, 'earliest', 'latest', 'range'];
  if (target.type === 'checkbox') return [...base, 'percent_checked'];
  if (target.type === 'status') return [...base, 'percent_complete'];
  return base;
}

/** Ids in a relation cell (deduplicated, in order). */
export function relationIds(row: RowRecord, relation: PropertyDef): string[] {
  return [...new Set(asStringArray(row.properties?.[relation.id]))];
}

/** Why a rollup can't be computed, or null when it's valid. */
export function rollupProblem(rollup: RollupDef, schema: Schema, related: RelatedData): string | null {
  const relation = schema[rollup.relationPropertyId];
  if (!relation || relation.type !== 'relation') return 'Choose a relation';
  const target = related.get(relation.targetDatabaseId);
  if (!target) return 'The related database isn’t available';
  const targetProp = target.schema[rollup.targetPropertyId];
  if (!targetProp) return 'Choose a property';
  if (!rollupAggregationsFor(targetProp).includes(rollup.aggregation)) return 'This calculation doesn’t fit that property';
  return null;
}

/**
 * The property definition a rollup behaves like in views: numbers for counts and maths,
 * dates for earliest/latest, the target's own type (as a list) for "show original".
 */
export function rollupResultDef(rollup: RollupDef, schema: Schema, related: RelatedData): PropertyDef {
  const base = { id: rollup.id, name: rollup.name, description: rollup.description };
  const relation = schema[rollup.relationPropertyId];
  const targetDb = relation?.type === 'relation' ? related.get(relation.targetDatabaseId) : undefined;
  const target = rollupTargetDef(targetDb?.schema[rollup.targetPropertyId]);
  const agg = rollup.aggregation;

  if (agg === 'percent_checked' || agg === 'percent_complete') return { ...base, type: 'number', format: 'percent' };
  if (agg === 'count' || agg === 'count_values' || agg === 'unique') return { ...base, type: 'number', format: 'number' };
  if (agg === 'earliest' || agg === 'latest' || ((agg === 'min' || agg === 'max') && target && DATE_LIKE.has(target.type))) {
    return { ...base, type: 'date', includeTime: target?.type !== 'date' || target.includeTime, dateFormat: 'short' };
  }
  if (agg === 'range' && target && DATE_LIKE.has(target.type)) return { ...base, type: 'number', format: 'number' };
  if (NUMBER_AGGS.has(agg)) {
    if (target?.type === 'number') return { ...base, type: 'number', format: target.format, currency: target.currency, decimals: target.decimals };
    return { ...base, type: 'number', format: 'number' };
  }
  // show_original
  if (!target) return { ...base, type: 'text' };
  switch (target.type) {
    case 'select':
    case 'multi_select':
    case 'status':
      return { ...base, type: 'multi_select', options: dedupeOptions(optionsOf(target)) };
    case 'person':
    case 'created_by':
    case 'last_edited_by':
      return { ...base, type: 'person', allowMultiple: true };
    case 'relation':
      return { ...base, type: 'relation', targetDatabaseId: target.targetDatabaseId, twoWay: false };
    case 'files':
      return { ...base, type: 'files' };
    default:
      return { ...base, type: 'text' };
  }
}

function dedupeOptions(options: SelectOption[]): SelectOption[] {
  const seen = new Set<string>();
  return options.filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
}

/** Compute one rollup for one row. Returns null when there's nothing to show. */
export function computeRollup(row: RowRecord, rollup: RollupDef, schema: Schema, related: RelatedData, ctx: QueryContext): PropertyValue {
  if (rollupProblem(rollup, schema, related)) return null;
  const relation = schema[rollup.relationPropertyId] as RelationDef;
  const target = related.get(relation.targetDatabaseId)!;
  const targetProp = rollupTargetDef(target.schema[rollup.targetPropertyId]);
  const rows = relationIds(row, relation)
    .map((id) => target.rowsById.get(id))
    .filter((r): r is RowRecord => !!r);
  const values = rows.map((r) => getRowValue(r, targetProp));
  const tz = safeTimeZone(ctx.timezone);

  switch (rollup.aggregation) {
    case 'count':
      return rows.length;
    case 'count_values':
      return values.reduce<number>((n, v) => n + itemCount(v, targetProp), 0);
    case 'unique': {
      const set = new Set<string>();
      for (const v of values) for (const item of items(v, targetProp, ctx)) set.add(item);
      return set.size;
    }
    case 'percent_checked':
      return rows.length ? values.filter((v) => v === true).length / rows.length : null;
    case 'percent_complete':
      return rows.length ? values.filter((v) => asStringArray(v).some((id) => statusGroupOf(targetProp, id) === 'complete')).length / rows.length : null;
    case 'earliest':
    case 'latest':
      return dateExtreme(values, rollup.aggregation === 'earliest' ? 'min' : 'max', tz);
    case 'show_original':
      return showOriginal(values, targetProp, ctx);
    default:
      break;
  }

  if (DATE_LIKE.has(targetProp.type)) {
    if (rollup.aggregation === 'min' || rollup.aggregation === 'max') return dateExtreme(values, rollup.aggregation, tz);
    if (rollup.aggregation === 'range') {
      const days = values
        .map((v) => asDateStart(v))
        .map((s) => (s ? calendarDay(s, tz) : null))
        .filter((d): d is string => !!d)
        .map(dayIndex);
      return days.length ? Math.max(...days) - Math.min(...days) : null;
    }
  }

  const nums = values.map(asNumber).filter((n): n is number => n !== null);
  if (rollup.aggregation === 'sum') return nums.reduce((a, b) => a + b, 0);
  if (!nums.length) return null;
  const sorted = [...nums].sort((a, b) => a - b);
  switch (rollup.aggregation) {
    case 'average':
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    case 'min':
      return sorted[0];
    case 'max':
      return sorted[sorted.length - 1];
    case 'median': {
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    }
    case 'range':
      return sorted[sorted.length - 1] - sorted[0];
    default:
      return null;
  }
}

function itemCount(value: unknown, prop: PropertyDef): number {
  switch (prop.type) {
    case 'multi_select':
      return knownOptionIds(value, prop).length;
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
      return asStringArray(value).length;
    case 'files':
      return asFiles(value).length;
    default:
      return isEmptyValue(value, prop) ? 0 : 1;
  }
}

/** The distinct items of a value, as comparable strings (for "count unique"). */
function items(value: unknown, prop: PropertyDef, ctx: QueryContext): string[] {
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      return knownOptionIds(value, prop);
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
      return asStringArray(value);
    case 'files':
      return asFiles(value).map((f) => f.url);
    case 'checkbox':
      return [value === true ? 'true' : 'false'];
    default: {
      if (isEmptyValue(value, prop)) return [];
      return [valueToText(value, prop, ctx).trim().toLowerCase()];
    }
  }
}

function dateExtreme(values: unknown[], which: 'min' | 'max', tz: string): DateValue | null {
  let best: { raw: string; at: number } | null = null;
  for (const v of values) {
    const raw = asDateStart(v);
    if (!raw) continue;
    const at = toInstant(raw, tz);
    if (at === null) continue;
    if (!best || (which === 'min' ? at < best.at : at > best.at)) best = { raw, at };
  }
  return best ? { start: best.raw } : null;
}

function showOriginal(values: unknown[], prop: PropertyDef, ctx: QueryContext): PropertyValue {
  switch (prop.type) {
    case 'select':
    case 'status':
    case 'multi_select':
      return [...new Set(values.flatMap((v) => knownOptionIds(v, prop)))];
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
      return [...new Set(values.flatMap((v) => asStringArray(v)))];
    case 'files':
      return values.flatMap((v) => asFiles(v));
    default: {
      const parts = values.map((v) => valueToText(v, prop, ctx)).filter((s) => s.trim() !== '');
      return parts.length ? parts.join(', ') : null;
    }
  }
}

/**
 * Rows with every rollup computed into `properties[rollupId]`, plus the schema the query
 * engine should use (rollups replaced by their result definitions). Rows are copied only
 * when the database has rollups.
 */
export function applyRollups(
  rows: RowRecord[],
  schema: Schema,
  related: RelatedData,
  ctx: QueryContext
): { rows: RowRecord[]; schema: Schema } {
  const rollups = Object.values(schema).filter((p): p is RollupDef => p.type === 'rollup');
  if (!rollups.length) return { rows, schema };
  const querySchema: Schema = { ...schema };
  for (const r of rollups) querySchema[r.id] = rollupResultDef(r, schema, related);
  const out = rows.map((row) => {
    const properties = { ...row.properties };
    for (const r of rollups) properties[r.id] = computeRollup(row, r, schema, related, ctx);
    return { ...row, properties };
  });
  return { rows: out, schema: querySchema };
}

/** Database ids a schema's relations (and the rollups through them) point at. */
export function relatedDatabaseIds(schema: Schema): string[] {
  const ids = new Set<string>();
  for (const p of Object.values(schema)) if (p.type === 'relation' && p.targetDatabaseId) ids.add(p.targetDatabaseId);
  return [...ids];
}
