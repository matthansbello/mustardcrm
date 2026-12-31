/**
 * Formula properties in the product (notionprd.md §9.1): evaluation for views, the cached
 * values the server writes to `page.computed`, and the bits automations and exports need.
 *
 * Mirrors `applyRollups` (relations.ts): callers run `applyFormulas()` AFTER `applyRollups()`
 * and before the query engine. Each formula's value is written into `row.properties[id]` in
 * the shape of its *result definition* (`formulaResultDef`) and the returned query schema
 * replaces the formula with that definition, so filters, sorts, grouping, calculations,
 * search and CSV treat formulas like ordinary properties.
 *
 * Result type → definition the query engine sees (value written to `row.properties`):
 *  - number              → number (format "number")                 (number | null)
 *  - text / empty / any  → text                                      (display text | null)
 *  - boolean             → checkbox                                  (boolean)
 *  - date                → date (includeTime when any row has a time) ({ start, end? }: a
 *                          `YYYY-MM-DD` day in the workspace zone, or an ISO instant)
 *  - person, list of person → person                                 (uid[])
 *  - page, list of page  → relation (no target database)             (page id[])
 *  - any other list      → text: items joined with ", " (people/pages as names/titles).
 *    Lists of text have no option colours, so a multi-select would only add ids to resolve;
 *    "contains" on the joined text covers the common filters.
 * When the checker can't type a formula statically (`any`, e.g. `if(x, 1, "a")`), the type is
 * inferred from the evaluated values: one runtime type across rows → that type, else text.
 *
 * Raw FormulaValues and per-row errors stay available in `results` for rich cells.
 */
import { DEFAULT_TIMEZONE } from '../config';
import type { QueryContext, Schema } from '../query/context';
import { dayOfInstant, safeTimeZone } from '../query/dates';
import type { PageComputed, PropertyDef, PropertyValue, RowRecord } from '../types';
import { evaluationOrder, formulaDependencies, isTimeDependent } from './deps';
import { compileFormula, evaluateRowFormulasDetailed, type FormulaResult } from './evaluator';
import { T, listOf, type FType } from './ftypes';
import {
  formulaValueToPropertyText,
  formulaValueToQueryValue,
  isDate,
  isPage,
  isPerson,
  runtimeType,
  type FormulaDate,
  type FormulaQueryValue,
  type FormulaValue,
} from './values';

export type FormulaDef = PropertyDef & { type: 'formula' };

/** Formula properties of a schema, in a stable order. */
export function formulaProperties(schema: Schema): FormulaDef[] {
  return Object.values(schema)
    .filter((p): p is FormulaDef => p?.type === 'formula')
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function hasFormulas(schema: Schema): boolean {
  return Object.values(schema).some((p) => p?.type === 'formula');
}

// ---------------------------------------------------------------------------
// Schema-level problems (parse/type errors, cycles)
// ---------------------------------------------------------------------------

/**
 * Problems that affect every row of a formula: parse and type errors, circular references
 * among formulas and rollups (`detectCycles`), and empty expressions. Property id → message.
 */
export function formulaSchemaProblems(schema: Schema): Record<string, string> {
  const out: Record<string, string> = {};
  const plan = evaluationOrder(schema);
  for (const prop of formulaProperties(schema)) {
    if (!(prop.expression ?? '').trim()) {
      out[prop.id] = 'Add a formula';
      continue;
    }
    const cycle = plan.cycles.find((c) => c.includes(prop.id));
    if (cycle) {
      out[prop.id] = `Circular reference: ${cycle.map((id) => schema[id]?.name ?? id).join(' → ')}`;
      continue;
    }
    if (plan.blocked.includes(prop.id)) {
      out[prop.id] = 'Depends on a formula with a circular reference';
      continue;
    }
    const compiled = compileFormula(prop.expression ?? '', schema, prop.id);
    if (compiled.errors.length) out[prop.id] = compiled.errors[0].message;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Result definitions and values
// ---------------------------------------------------------------------------

/** One runtime type for a set of values (empties ignored), else `any`. */
export function inferType(values: readonly FormulaValue[]): FType {
  let found: FType | null = null;
  for (const v of values) {
    if (v === null) continue;
    let t: FType;
    if (Array.isArray(v)) {
      const items = inferType(v);
      t = listOf(items.kind === 'empty' ? T.any : items);
    } else {
      t = { kind: runtimeType(v) as FType['kind'] } as FType;
    }
    if (!found) found = t;
    else if (found.kind !== t.kind || (found.kind === 'list' && t.kind === 'list' && found.of.kind !== t.of.kind)) {
      if (found.kind === 'list' && t.kind === 'list') found = listOf(T.any);
      else return T.any;
    }
  }
  return found ?? T.empty;
}

/** The definition a formula behaves like in views (see the module comment). */
export function formulaResultDef(prop: Pick<PropertyDef, 'id' | 'name' | 'description'>, type: FType, opts: { includeTime?: boolean } = {}): PropertyDef {
  const base = { id: prop.id, name: prop.name, ...(prop.description ? { description: prop.description } : {}) };
  const kind = type.kind === 'list' ? (type.of.kind === 'person' || type.of.kind === 'page' ? type.of.kind : 'list') : type.kind;
  switch (kind) {
    case 'number':
      return { ...base, type: 'number', format: 'number' };
    case 'boolean':
      return { ...base, type: 'checkbox' };
    case 'date':
      return { ...base, type: 'date', includeTime: !!opts.includeTime, dateFormat: 'short' };
    case 'person':
      return { ...base, type: 'person', allowMultiple: true };
    case 'page':
      return { ...base, type: 'relation', targetDatabaseId: '', twoWay: false };
    default:
      return { ...base, type: 'text' };
  }
}

type DisplayCtx = Partial<Pick<QueryContext, 'timezone' | 'userName' | 'pageTitle'>>;

function dateText(ms: number, time: boolean, tz: string): string {
  return time ? new Date(ms).toISOString() : dayOfInstant(ms, tz);
}

function displayText(value: FormulaValue, ctx: DisplayCtx): string {
  return formulaValueToPropertyText(value, {
    timezone: ctx.timezone,
    userName: ctx.userName,
    pageTitle: ctx.pageTitle ? (id) => ctx.pageTitle?.(id) || 'Untitled' : undefined,
  });
}

function entityIds(value: FormulaValue, kind: 'person' | 'page'): string[] {
  const out: string[] = [];
  const visit = (v: FormulaValue) => {
    if (Array.isArray(v)) v.forEach(visit);
    else if (kind === 'person' ? isPerson(v) : isPage(v)) out.push((v as { id: string }).id);
  };
  visit(value);
  return [...new Set(out)];
}

/** A formula value in the shape `row.properties` holds for its result definition. */
export function formulaPropertyValue(value: FormulaValue, def: PropertyDef, ctx: DisplayCtx = {}): PropertyValue {
  const tz = safeTimeZone(ctx.timezone ?? DEFAULT_TIMEZONE);
  if (value === null || value === undefined) return def.type === 'checkbox' ? false : null;
  switch (def.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    case 'checkbox':
      return value === true;
    case 'date': {
      const d: FormulaDate | undefined = isDate(value) ? value : Array.isArray(value) ? (value.find(isDate) as FormulaDate | undefined) : undefined;
      if (!d) return null;
      return d.end !== null && d.end !== undefined ? { start: dateText(d.start, d.time, tz), end: dateText(d.end, d.time, tz) } : { start: dateText(d.start, d.time, tz) };
    }
    case 'person':
      return entityIds(value, 'person');
    case 'relation':
      return entityIds(value, 'page');
    default: {
      const text = typeof value === 'string' ? value : displayText(value, { ...ctx, timezone: tz });
      return text === '' ? null : text;
    }
  }
}

// ---------------------------------------------------------------------------
// Client: evaluate for views
// ---------------------------------------------------------------------------

export interface ApplyFormulasOptions {
  /**
   * Schema to extend (usually the query schema returned by `applyRollups`); defaults to
   * `schema`. Formulas are always type-checked against the real `schema`.
   */
  querySchema?: Schema;
  /** "Now" for now()/today() (default `ctx.now`). */
  now?: Date;
  userEmail?: (uid: string) => string;
  /**
   * Rollup values by row when they are not in `row.properties` (the server). By default a
   * rollup's value is read from `row.properties` (as `applyRollups` leaves it).
   */
  rollupValue?: (row: RowRecord, propertyId: string) => unknown;
}

export interface AppliedFormulas {
  rows: RowRecord[];
  schema: Schema;
  /** Row id → formula property id → raw result (value or error), for display. */
  results: Map<string, Record<string, FormulaResult>>;
  /** Formula property id → definition its values are written as. */
  defs: Record<string, PropertyDef>;
  /** Formula property id → error affecting every row (see formulaSchemaProblems). */
  problems: Record<string, string>;
  /** Formula property ids that depend on now()/today(). */
  timeDependent: string[];
}

/** Evaluate one row's formulas (dependency order, cycles reported per formula). */
export function evaluateRow(
  row: RowRecord,
  schema: Schema,
  ctx: Pick<QueryContext, 'now' | 'timezone' | 'userName' | 'pageTitle'>,
  opts: Pick<ApplyFormulasOptions, 'now' | 'userEmail' | 'rollupValue'> = {}
): Record<string, FormulaResult> {
  const rollup = opts.rollupValue ?? ((r: RowRecord, id: string) => r.properties?.[id] ?? null);
  return evaluateRowFormulasDetailed(row, schema, {
    now: opts.now ?? ctx.now,
    timezone: safeTimeZone(ctx.timezone || DEFAULT_TIMEZONE),
    userName: ctx.userName,
    userEmail: opts.userEmail,
    pageTitle: ctx.pageTitle ? (id) => ctx.pageTitle?.(id) || 'Untitled' : undefined,
    computed: (id) => (schema[id]?.type === 'rollup' ? rollup(row, id) : undefined),
  });
}

/**
 * Rows with every formula evaluated into `properties[formulaId]`, plus the query schema with
 * formulas replaced by their result definitions. Rows are copied only when the schema has
 * formulas. Run after `applyRollups` so formulas can read rollups.
 */
export function applyFormulas(rows: RowRecord[], schema: Schema, ctx: QueryContext, opts: ApplyFormulasOptions = {}): AppliedFormulas {
  const base = opts.querySchema ?? schema;
  const formulas = formulaProperties(schema);
  if (!formulas.length) return { rows, schema: base, results: new Map(), defs: {}, problems: {}, timeDependent: [] };

  const results = new Map<string, Record<string, FormulaResult>>();
  for (const row of rows) results.set(row.id, evaluateRow(row, schema, ctx, opts));

  const defs: Record<string, PropertyDef> = {};
  const timeDependent: string[] = [];
  for (const prop of formulas) {
    const compiled = compileFormula(prop.expression ?? '', schema, prop.id);
    if (compiled.timeDependent) timeDependent.push(prop.id);
    const values: FormulaValue[] = [];
    let includeTime = false;
    for (const r of results.values()) {
      const res = r[prop.id];
      if (!res?.ok) continue;
      values.push(res.value);
      if (!includeTime && hasTimeOfDay(res.value)) includeTime = true;
    }
    const type = compiled.type.kind === 'any' || compiled.type.kind === 'empty' || (compiled.type.kind === 'list' && compiled.type.of.kind === 'any') ? refine(compiled.type, values) : compiled.type;
    defs[prop.id] = formulaResultDef(prop, type, { includeTime });
  }

  const querySchema: Schema = { ...base, ...defs };
  const out = rows.map((row) => {
    const r = results.get(row.id) ?? {};
    const properties = { ...row.properties };
    for (const prop of formulas) {
      const res = r[prop.id];
      properties[prop.id] = formulaPropertyValue(res?.ok ? res.value : null, defs[prop.id], ctx);
    }
    return { ...row, properties };
  });
  return { rows: out, schema: querySchema, results, defs, problems: formulaSchemaProblems(schema), timeDependent };
}

function refine(staticType: FType, values: FormulaValue[]): FType {
  const inferred = inferType(values);
  if (staticType.kind === 'list') return inferred.kind === 'list' ? inferred : staticType;
  return inferred;
}

function hasTimeOfDay(v: FormulaValue): boolean {
  if (isDate(v)) return v.time;
  return Array.isArray(v) && v.some(hasTimeOfDay);
}

/**
 * Query schema with formulas replaced by result definitions from their static types alone
 * (no rows): for filter editors where no rows are loaded (automation conditions).
 */
export function formulaQuerySchema(schema: Schema): Schema {
  if (!hasFormulas(schema)) return schema;
  const out: Schema = { ...schema };
  for (const prop of formulaProperties(schema)) {
    const compiled = compileFormula(prop.expression ?? '', schema, prop.id);
    out[prop.id] = formulaResultDef(prop, compiled.type.kind === 'any' && prop.resultType ? storedType(prop.resultType) : compiled.type, { includeTime: true });
  }
  return out;
}

function storedType(t: NonNullable<FormulaDef['resultType']>): FType {
  return t === 'list' ? listOf(T.any) : ({ kind: t } as FType);
}

// ---------------------------------------------------------------------------
// Server cache (`page.computed.formulas` / `formulaErrors` / `timeDependent`)
// ---------------------------------------------------------------------------

export interface FormulaCache {
  /** Property id → `formulaValueToQueryValue(value)` (null on error). */
  formulas: Record<string, FormulaQueryValue>;
  /** Property id → error message, for formulas that failed on this row. */
  formulaErrors: Record<string, string>;
  /** Some formula of the database calls now()/today() (re-evaluated nightly). */
  timeDependent: boolean;
}

/** Evaluate a row's formulas into the cached shape. Rollup values come from `rollups`. */
export function computeFormulaCache(
  row: RowRecord,
  schema: Schema,
  env: { timezone: string; now: Date; rollups?: Record<string, unknown>; userName?: (uid: string) => string; userEmail?: (uid: string) => string }
): FormulaCache {
  const tz = safeTimeZone(env.timezone || DEFAULT_TIMEZONE);
  const results = evaluateRow(row, schema, { now: env.now, timezone: tz, userName: env.userName }, { userEmail: env.userEmail, rollupValue: (_r, id) => env.rollups?.[id] ?? null });
  const formulas: Record<string, FormulaQueryValue> = {};
  const formulaErrors: Record<string, string> = {};
  let timeDependent = false;
  for (const prop of formulaProperties(schema)) {
    const res = results[prop.id];
    if (res?.ok) formulas[prop.id] = formulaValueToQueryValue(res.value, tz);
    else {
      formulas[prop.id] = null;
      formulaErrors[prop.id] = res ? res.error : 'Formula cannot be evaluated';
    }
    if (!timeDependent && isTimeDependent(prop.expression ?? '', schema)) timeDependent = true;
  }
  return { formulas, formulaErrors, timeDependent };
}

/** JSON with object keys sorted (Firestore doesn't keep map key order). */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`;
}

/**
 * Field updates (`computed.formulas`, `computed.formulaErrors`, `computed.timeDependent`) that
 * bring a page's cache to `next`, or {} when nothing changed. Whole maps are written so
 * entries of deleted formulas disappear; a database without formulas clears them.
 */
export function formulaCacheUpdate(current: Record<string, unknown> | null | undefined, next: FormulaCache | null): Record<string, unknown> {
  const cur = (current ?? {}) as PageComputed;
  const update: Record<string, unknown> = {};
  const want = next ?? { formulas: {}, formulaErrors: {}, timeDependent: false };
  const hadFormulas = cur.formulas !== undefined || cur.formulaErrors !== undefined;
  if (!next && !hadFormulas && !cur.timeDependent) return update;
  if (stableStringify(cur.formulas ?? {}) !== stableStringify(want.formulas) || (next && cur.formulas === undefined)) update['computed.formulas'] = want.formulas;
  if (stableStringify(cur.formulaErrors ?? {}) !== stableStringify(want.formulaErrors) || (next && cur.formulaErrors === undefined)) update['computed.formulaErrors'] = want.formulaErrors;
  if ((cur.timeDependent ?? false) !== want.timeDependent) update['computed.timeDependent'] = want.timeDependent;
  return update;
}

/**
 * Whether a write changed anything a formula can read: title, properties, created/edited
 * metadata, row number, trash/template state. Computed-only writes (this cache, My Tasks
 * fields) return false, which is what stops the row trigger from looping.
 */
export function formulaInputsChanged(before: Partial<RowLike> | null | undefined, after: Partial<RowLike> | null | undefined): boolean {
  if (!before || !after) return true;
  for (const key of INPUT_KEYS) {
    if (key === 'properties') {
      if (stableStringify(before.properties ?? {}) !== stableStringify(after.properties ?? {})) return true;
    } else if ((before[key] ?? null) !== (after[key] ?? null)) return true;
  }
  // A new audience changes which related rows may feed cached rollup-based values
  // (relatedRowShareable), so a sharing change re-evaluates too.
  const readers = (r: Partial<RowLike>) => [...(r.aclReaders ?? [])].sort().join('\n');
  if (readers(before) !== readers(after)) return true;
  return false;
}

interface RowLike {
  title: string;
  properties: Record<string, PropertyValue>;
  createdAt: string;
  createdBy: string;
  lastEditedAt: string;
  lastEditedBy: string;
  rowNumber: number;
  deletedAt: string | null;
  isTemplate: boolean;
  databaseId: string | null;
  aclReaders: string[];
}

const INPUT_KEYS: (keyof RowLike)[] = ['title', 'properties', 'createdAt', 'createdBy', 'lastEditedAt', 'lastEditedBy', 'rowNumber', 'deletedAt', 'isTemplate', 'databaseId'];

/**
 * A fingerprint of everything in a schema that can change formula results across all rows:
 * formula expressions, every property's name and type (names resolve `prop("…")`), and the
 * full definition of properties formulas depend on (options, rollup settings…). Re-evaluate
 * every row when it changes; ignore other schema edits (e.g. an option added to an
 * unrelated select while someone types in a cell).
 */
export function formulaSchemaSignature(schema: Schema): string {
  const formulas = formulaProperties(schema);
  if (!formulas.length) return '';
  const deps = formulaDependencies(schema);
  const used = new Set<string>();
  const stack = formulas.map((f) => f.id);
  while (stack.length) {
    const id = stack.pop() as string;
    if (used.has(id)) continue;
    used.add(id);
    for (const d of deps[id] ?? []) stack.push(d);
  }
  const names = Object.values(schema)
    .map((p) => `${p.id}:${p.type}:${p.name}`)
    .sort();
  const defs = [...used].sort().map((id) => schema[id] ?? null);
  return stableStringify({ names, defs });
}

/** Rollup property ids a schema's formulas read, directly or through other formulas. */
export function rollupsUsedByFormulas(schema: Schema): string[] {
  const deps = formulaDependencies(schema);
  const out = new Set<string>();
  const seen = new Set<string>();
  const stack = formulaProperties(schema).map((f) => f.id);
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of deps[id] ?? []) {
      if (schema[d]?.type === 'rollup') out.add(d);
      else if (schema[d]?.type === 'formula') stack.push(d);
    }
  }
  return [...out].sort();
}

/**
 * Server-cached formula values merged under a row's stored properties, so rollups that
 * aggregate a related database's formula see values without evaluating that database.
 */
export function withCachedFormulas(properties: Record<string, PropertyValue> | undefined, computed: Record<string, unknown> | null | undefined): Record<string, PropertyValue> {
  const cached = (computed as PageComputed | null | undefined)?.formulas;
  if (!cached || typeof cached !== 'object') return properties || {};
  return { ...(cached as Record<string, PropertyValue>), ...(properties || {}) };
}

/**
 * A row whose formula properties hold server-cached values (`computed.formulas`, merged by
 * `withCachedFormulas`) reshaped for `formulaQuerySchema(schema)`: lists become joined
 * text for text results, single people/pages become one-item lists. For bulk filters on the
 * server (e.g. an automation's "edit pages" filter) where evaluating every row is too costly.
 */
export function cachedFormulaRow(row: RowRecord, schema: Schema, querySchema: Schema): RowRecord {
  const formulas = formulaProperties(schema);
  if (!formulas.length) return row;
  const properties = { ...row.properties };
  for (const f of formulas) {
    const v = properties[f.id];
    const def = querySchema[f.id];
    if (v === undefined || v === null || !def) continue;
    if (def.type === 'text' && Array.isArray(v)) properties[f.id] = v.join(', ');
    else if ((def.type === 'person' || def.type === 'relation') && typeof v === 'string') properties[f.id] = [v];
    else if (def.type === 'date' && typeof v === 'string') properties[f.id] = { start: v };
  }
  return { ...row, properties };
}
