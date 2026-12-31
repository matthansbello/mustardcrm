/**
 * Filter evaluation: nested AND/OR groups of per-property conditions.
 *
 * Incomplete conditions (unknown property, operator not valid for the property type, or an
 * operator that needs a value but has none) are *ignored*, like Notion: they are dropped
 * from their group rather than counted as true or false, so an incomplete condition inside
 * an OR group does not make the whole group match everything. A group with no applicable
 * children matches all rows.
 */
import type { FilterCondition, FilterGroup, PropertyDef, RowRecord } from '../types';
import type { QueryContext, Schema } from './context';
import { calendarDay, dayFromIndex, dayIndex, dayOfInstant, safeTimeZone } from './dates';
import { operatorNeedsValue, operatorsFor } from './operators';
import {
  STATUS_GROUP_ORDER,
  type StatusGroupKey,
  asDateStart,
  asNumber,
  asString,
  asStringArray,
  getRowValue,
  isEmptyValue,
  knownOptionIds,
  statusGroupOf,
  valueToText,
} from './values';

/** Root group = depth 1; groups may nest down to depth 3. */
export const MAX_FILTER_DEPTH = 3;

/**
 * Relative day keywords accepted as the value of date `is` / `before` / `after` /
 * `on_or_*` conditions, resolved against `ctx.now` in `ctx.timezone`.
 */
export const RELATIVE_DATE_VALUES = {
  today: 0,
  tomorrow: 1,
  yesterday: -1,
  one_week_ago: -7,
  one_week_from_now: 7,
} as const;
export type RelativeDateValue = keyof typeof RELATIVE_DATE_VALUES;

export function matchesFilter(row: RowRecord, filter: FilterGroup | null | undefined, schema: Schema, ctx: QueryContext): boolean {
  if (!filter) return true;
  return evalNode(row, filter, schema, ctx) !== false;
}

/** Filters `rows` (keeps order). */
export function filterRows(rows: RowRecord[], filter: FilterGroup | null | undefined, schema: Schema, ctx: QueryContext): RowRecord[] {
  if (!filter || !hasChildren(filter)) return rows.slice();
  return rows.filter((row) => matchesFilter(row, filter, schema, ctx));
}

function hasChildren(group: FilterGroup): boolean {
  return Array.isArray(group.children) && group.children.length > 0;
}

/** true / false, or null when the node does not apply (ignored). */
function evalNode(row: RowRecord, node: FilterCondition | FilterGroup, schema: Schema, ctx: QueryContext): boolean | null {
  if (!node || typeof node !== 'object') return null;
  if (node.kind === 'group') return evalGroup(row, node, schema, ctx);
  if (node.kind === 'condition') return evalCondition(row, node, schema, ctx);
  return null;
}

function evalGroup(row: RowRecord, group: FilterGroup, schema: Schema, ctx: QueryContext): boolean | null {
  if (!Array.isArray(group.children)) return null;
  const isOr = group.conjunction === 'or';
  let applied = false;
  for (const child of group.children) {
    const r = evalNode(row, child, schema, ctx);
    if (r === null) continue;
    applied = true;
    if (isOr && r) return true;
    if (!isOr && !r) return false;
  }
  if (!applied) return null;
  return !isOr;
}

// --- Conditions --------------------------------------------------------------

function isBlankInput(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'number') return !Number.isFinite(v);
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/** Whether a condition would be applied (complete and valid for the schema). */
export function isConditionActive(cond: FilterCondition, schema: Schema): boolean {
  const prop = schema[cond.propertyId];
  if (!prop || !operatorsFor(prop).includes(cond.operator)) return false;
  return !operatorNeedsValue(cond.operator) || !isBlankInput(cond.value);
}

function evalCondition(row: RowRecord, cond: FilterCondition, schema: Schema, ctx: QueryContext): boolean | null {
  if (!isConditionActive(cond, schema)) return null;
  const prop = schema[cond.propertyId];
  const op = cond.operator;
  const value = getRowValue(row, prop);

  if (op === 'is_empty') return isEmptyValue(value, prop);
  if (op === 'is_not_empty') return !isEmptyValue(value, prop);

  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return evalText(value, cond);
    case 'number':
    case 'unique_id':
      return evalNumber(value, cond);
    case 'select':
    case 'status':
      return evalSelect(value, prop, cond);
    case 'multi_select':
      return evalIdList(knownOptionIds(value, prop), cond, ctx);
    case 'person':
    case 'created_by':
    case 'last_edited_by':
    case 'relation':
      return evalIdList(asStringArray(value), cond, ctx);
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return evalDate(value, cond, ctx);
    case 'checkbox':
      return op === 'is_checked' ? value === true : value !== true;
    case 'crm_link':
      return evalText(valueToText(value, prop, ctx), cond);
    default:
      return null;
  }
}

const norm = (s: string) => s.trim().toLowerCase();

function evalText(value: unknown, cond: FilterCondition): boolean | null {
  const needleRaw = asString(cond.value);
  if (needleRaw === null || needleRaw.trim() === '') return null;
  const needle = norm(needleRaw);
  const hay = norm(asString(value) ?? '');
  switch (cond.operator) {
    case 'is':
      return hay === needle;
    case 'is_not':
      return hay !== needle;
    case 'contains':
      return hay.includes(needle);
    case 'does_not_contain':
      return !hay.includes(needle);
    case 'starts_with':
      return hay.startsWith(needle);
    case 'ends_with':
      return hay.endsWith(needle);
    default:
      return null;
  }
}

function evalNumber(value: unknown, cond: FilterCondition): boolean | null {
  const target = asNumber(cond.value);
  if (target === null) return null;
  const n = asNumber(value);
  if (n === null) return cond.operator === 'neq';
  switch (cond.operator) {
    case 'eq':
      return n === target;
    case 'neq':
      return n !== target;
    case 'gt':
      return n > target;
    case 'gte':
      return n >= target;
    case 'lt':
      return n < target;
    case 'lte':
      return n <= target;
    default:
      return null;
  }
}

/** Filter value as a list of ids: a string or an array of strings ("any of"). */
function idsOf(v: unknown): string[] {
  return asStringArray(v).filter((s) => s.trim() !== '');
}

function evalSelect(value: unknown, prop: PropertyDef, cond: FilterCondition): boolean | null {
  const rowId = knownOptionIds(value, prop)[0] ?? null;
  if (cond.operator === 'status_group_is') {
    const groups = idsOf(cond.value).filter((g): g is StatusGroupKey => (STATUS_GROUP_ORDER as readonly string[]).includes(g));
    if (groups.length === 0) return null;
    const g = rowId ? statusGroupOf(prop, rowId) : null;
    return g !== null && groups.includes(g);
  }
  const ids = idsOf(cond.value);
  if (ids.length === 0) return null;
  const hit = rowId !== null && ids.includes(rowId);
  if (cond.operator === 'is') return hit;
  if (cond.operator === 'is_not') return !hit;
  return null;
}

function evalIdList(rowIds: string[], cond: FilterCondition, ctx: QueryContext): boolean | null {
  switch (cond.operator) {
    case 'is_me':
      return rowIds.includes(ctx.currentUserId);
    case 'is_not_me':
      return !rowIds.includes(ctx.currentUserId);
    case 'contains':
    case 'does_not_contain': {
      const ids = idsOf(cond.value);
      if (ids.length === 0) return null;
      const hit = ids.some((id) => rowIds.includes(id));
      return cond.operator === 'contains' ? hit : !hit;
    }
    default:
      return null;
  }
}

/** Today's `YYYY-MM-DD` in the context time zone. */
export function todayIn(ctx: Pick<QueryContext, 'now' | 'timezone'>): string {
  return dayOfInstant(ctx.now.getTime(), safeTimeZone(ctx.timezone));
}

/** Calendar day a date filter value refers to (date string, DateValue or relative keyword). */
export function resolveFilterDay(v: unknown, ctx: Pick<QueryContext, 'now' | 'timezone'>): string | null {
  const tz = safeTimeZone(ctx.timezone);
  if (typeof v === 'string' && v in RELATIVE_DATE_VALUES) {
    return dayFromIndex(dayIndex(todayIn(ctx)) + RELATIVE_DATE_VALUES[v as RelativeDateValue]);
  }
  const start = asDateStart(v);
  return start ? calendarDay(start, tz) : null;
}

function evalDate(value: unknown, cond: FilterCondition, ctx: QueryContext): boolean | null {
  const tz = safeTimeZone(ctx.timezone);
  const op = cond.operator;

  if (op === 'within_past_days' || op === 'within_next_days') {
    const n = asNumber(cond.value);
    if (n === null || n < 0) return null;
    const days = Math.floor(n);
    const start = asDateStart(value);
    const day = start ? calendarDay(start, tz) : null;
    if (!day) return false;
    const d = dayIndex(day);
    const today = dayIndex(todayIn(ctx));
    return op === 'within_past_days' ? d >= today - days && d <= today : d >= today && d <= today + days;
  }

  const target = resolveFilterDay(cond.value, ctx);
  if (!target) return null;
  const start = asDateStart(value);
  const day = start ? calendarDay(start, tz) : null;
  if (!day) return false;
  // `YYYY-MM-DD` strings compare correctly as plain strings.
  switch (op) {
    case 'is':
      return day === target;
    case 'before':
      return day < target;
    case 'after':
      return day > target;
    case 'on_or_before':
      return day <= target;
    case 'on_or_after':
      return day >= target;
    default:
      return null;
  }
}

// --- Validation ------------------------------------------------------------------

/** Depth of the deepest group (root = 1). */
export function filterDepth(group: FilterGroup | null | undefined): number {
  if (!group || group.kind !== 'group' || !Array.isArray(group.children)) return group ? 1 : 0;
  let max = 1;
  for (const child of group.children) {
    if (child && child.kind === 'group') max = Math.max(max, 1 + filterDepth(child));
  }
  return max;
}

/**
 * Structural problems with a filter tree, as user-facing messages (empty = valid).
 * Checks nesting depth (max 3), conjunctions and node kinds; with a schema, also unknown
 * properties and operators that do not fit the property type. Missing values are *not*
 * errors: incomplete conditions are allowed while the user is editing and are ignored.
 */
export function validateFilter(group: FilterGroup, schema?: Schema): string[] {
  const errors: string[] = [];
  if (!group || typeof group !== 'object' || group.kind !== 'group') {
    return ['The root of a filter must be a group.'];
  }
  let depthReported = false;
  const walk = (node: FilterGroup | FilterCondition, depth: number) => {
    if (!node || typeof node !== 'object') {
      errors.push('Filter contains an invalid entry.');
      return;
    }
    if (node.kind === 'group') {
      if (depth > MAX_FILTER_DEPTH && !depthReported) {
        depthReported = true;
        errors.push(`Filter groups can be nested at most ${MAX_FILTER_DEPTH} levels deep.`);
      }
      if (node.conjunction !== 'and' && node.conjunction !== 'or') {
        errors.push(`Filter group "${node.id}" must use "and" or "or".`);
      }
      if (!Array.isArray(node.children)) {
        errors.push(`Filter group "${node.id}" has no children list.`);
        return;
      }
      for (const child of node.children) walk(child, depth + 1);
      return;
    }
    if (node.kind === 'condition') {
      if (typeof node.propertyId !== 'string' || !node.propertyId) {
        errors.push(`Filter "${node.id}" has no property.`);
        return;
      }
      if (!schema) return;
      const prop = schema[node.propertyId];
      if (!prop) {
        errors.push(`Filter "${node.id}" refers to a property that no longer exists.`);
        return;
      }
      if (!operatorsFor(prop).includes(node.operator)) {
        errors.push(`Operator "${node.operator}" cannot be used with property "${prop.name}".`);
      }
      return;
    }
    errors.push('Filter contains an entry that is neither a group nor a condition.');
  };
  walk(group, 1);
  return errors;
}
