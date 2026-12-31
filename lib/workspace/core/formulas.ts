/**
 * Server-side formula evaluation (notionprd.md §9.1 "Evaluation"): the row trigger, the
 * schema-change re-evaluation, the nightly time-dependent job and automation conditions all
 * evaluate formulas here, so they agree with the browser (same engine, same rollups).
 *
 * Storage-agnostic: data comes through `FormulaDataSource` (the automation store already
 * implements it; Cloud Functions wrap the Admin SDK).
 *
 * Rollups that formulas (or automation conditions) read are computed from the related rows
 * with bounded fan-out: at most MAX_ROLLUP_ROWS related rows per row, loaded by id. Related
 * rows are only used when everyone who can read the source row can read them too (see
 * `relatedRowShareable`), so a cached formula never reveals rows its readers can't open.
 */
import { DEFAULT_TIMEZONE } from '../shared/config';
import {
  computeFormulaCache,
  evaluateRow,
  formulaPropertyValue,
  formulaProperties,
  formulaResultDef,
  hasFormulas,
  inferType,
  rollupsUsedByFormulas,
  withCachedFormulas,
  type FormulaCache,
} from '../shared/formula/apply';
import { compileFormula } from '../shared/formula/evaluator';
import { memberToken } from '../shared/permissions';
import { makeContext, type Schema } from '../shared/query/context';
import { applyRollups, rollupResultDef, type RelatedData, type RollupDef } from '../shared/relations';
import type { Database, FilterGroup, Page, PropertyValue, RowRecord } from '../shared/types';

/** Most related rows loaded to compute one row's rollups. */
export const MAX_ROLLUP_ROWS = 500;

export interface FormulaDataSource {
  getDatabase(databaseId: string): Promise<Database | null>;
  getPages(pageIds: string[]): Promise<Page[]>;
}

/** The query engine's view of a page, with server-cached formula values merged in. */
export function rowRecordOfPage(page: Page): RowRecord {
  return {
    id: page.id,
    title: page.title,
    properties: withCachedFormulas(page.properties, page.computed),
    createdAt: page.createdAt,
    createdBy: page.createdBy,
    lastEditedAt: page.lastEditedAt,
    lastEditedBy: page.lastEditedBy,
    rowNumber: page.rowNumber,
    sortKey: page.sortKey,
  };
}

/**
 * Whether a related row may feed a cached value on `source`: every principal that can read
 * the source row can read it too. Teamspace tokens are covered by the workspace member token
 * (teamspace members are members); people (possibly guests) must be listed explicitly.
 */
export function relatedRowShareable(source: Pick<Page, 'aclReaders' | 'workspaceId'>, related: Pick<Page, 'aclReaders' | 'workspaceId'>): boolean {
  if (source.workspaceId !== related.workspaceId) return false;
  const readers = new Set(related.aclReaders ?? []);
  const member = memberToken(source.workspaceId);
  return (source.aclReaders ?? []).every((p) => readers.has(p) || (p.startsWith('ts:') && readers.has(member)));
}

/**
 * Values of `rollupIds` for one row (property id → value as `applyRollups` writes it).
 * Loads related rows by id (≤ MAX_ROLLUP_ROWS), skipping trashed rows, templates, rows of
 * other databases and rows not shareable with the source row's readers.
 */
export async function computeRollupValues(
  source: FormulaDataSource,
  database: Database,
  page: Page,
  rollupIds: string[],
  opts: { timezone?: string; now?: Date } = {}
): Promise<Record<string, PropertyValue>> {
  const schema = database.properties;
  const rollups = rollupIds.map((id) => schema[id]).filter((p): p is RollupDef => p?.type === 'rollup');
  if (!rollups.length) return {};
  const related: RelatedData = new Map();
  const wanted = new Map<string, string[]>(); // target database id → row ids
  for (const r of rollups) {
    const relation = schema[r.relationPropertyId];
    if (relation?.type !== 'relation' || !relation.targetDatabaseId) continue;
    const ids = (Array.isArray(page.properties?.[relation.id]) ? (page.properties[relation.id] as unknown[]) : []).filter((x): x is string => typeof x === 'string');
    wanted.set(relation.targetDatabaseId, [...new Set([...(wanted.get(relation.targetDatabaseId) ?? []), ...ids])]);
  }
  let budget = MAX_ROLLUP_ROWS;
  for (const [targetId, ids] of wanted) {
    const target = targetId === database.id ? database : await source.getDatabase(targetId);
    if (!target || target.workspaceId !== database.workspaceId) continue;
    const take = ids.slice(0, Math.max(0, budget));
    budget -= take.length;
    const pages = take.length ? await source.getPages(take) : [];
    const rowsById = new Map<string, RowRecord>();
    for (const p of pages) {
      if (p.databaseId !== targetId || p.deletedAt || p.isTemplate || !relatedRowShareable(page, p)) continue;
      rowsById.set(p.id, rowRecordOfPage(p));
    }
    related.set(targetId, { schema: target.properties, titlePropertyId: target.titlePropertyId, rowsById });
  }
  const ctx = makeContext({ timezone: opts.timezone || DEFAULT_TIMEZONE, now: opts.now });
  const only: Schema = { ...schema };
  // applyRollups computes every rollup in the schema; restrict it to the ones asked for.
  for (const [id, p] of Object.entries(schema)) if (p.type === 'rollup' && !rollupIds.includes(id)) delete only[id];
  const { rows } = applyRollups([rowRecordOfPage(page)], only, related, ctx);
  const out: Record<string, PropertyValue> = {};
  for (const r of rollups) out[r.id] = rows[0].properties[r.id] ?? null;
  return out;
}

/**
 * The formula cache (`computed.formulas` / `formulaErrors` / `timeDependent`) for a row, or
 * null when its database has no formulas. Rollups the formulas read are computed first.
 */
export async function computePageFormulas(
  source: FormulaDataSource,
  database: Database,
  page: Page,
  opts: { timezone?: string; now?: Date } = {}
): Promise<FormulaCache | null> {
  if (!hasFormulas(database.properties)) return null;
  const timezone = opts.timezone || DEFAULT_TIMEZONE;
  const now = opts.now ?? new Date();
  const rollupIds = rollupsUsedByFormulas(database.properties);
  const rollups = rollupIds.length ? await computeRollupValues(source, database, page, rollupIds, { timezone, now }) : {};
  return computeFormulaCache(rowRecordOfPage(page), database.properties, { timezone, now, rollups });
}

/** Property ids a filter mentions (any depth). */
function filterPropertyIds(filter: FilterGroup | null | undefined, out = new Set<string>()): Set<string> {
  for (const child of filter?.children ?? []) {
    if (child.kind === 'group') filterPropertyIds(child, out);
    else out.add(child.propertyId);
  }
  return out;
}

/**
 * A row and schema for matching automation conditions: formulas evaluated fresh (with the
 * rollups they need) and replaced by their result definitions, plus any rollups the filter
 * mentions. Without formulas or rollups in play it is just the stored row.
 */
export async function conditionRowView(
  source: FormulaDataSource,
  database: Database,
  page: Page,
  opts: { timezone?: string; now?: Date; filter?: FilterGroup | null; propertyIds?: string[] } = {}
): Promise<{ row: RowRecord; schema: Schema }> {
  const schema = database.properties;
  const row = rowRecordOfPage(page);
  const mentioned = opts.filter !== undefined || opts.propertyIds ? new Set([...filterPropertyIds(opts.filter), ...(opts.propertyIds ?? [])]) : null;
  const relevant = (id: string) => !mentioned || mentioned.has(id);
  const formulas = formulaProperties(schema);
  const mentionedRollups = Object.values(schema)
    .filter((p): p is RollupDef => p.type === 'rollup' && relevant(p.id))
    .map((p) => p.id);
  const useFormulas = formulas.some((f) => relevant(f.id));
  if (!useFormulas && !mentionedRollups.length) return { row, schema };

  const timezone = opts.timezone || DEFAULT_TIMEZONE;
  const now = opts.now ?? new Date();
  const rollupIds = [...new Set([...mentionedRollups, ...(useFormulas ? rollupsUsedByFormulas(schema) : [])])];
  const rollups = rollupIds.length ? await computeRollupValues(source, database, page, rollupIds, { timezone, now }) : {};
  const querySchema: Schema = { ...schema };
  const properties = { ...row.properties, ...rollups };
  if (rollupIds.length) {
    // Result definitions need the related schemas only for "show original"; a stub suffices otherwise.
    const related: RelatedData = new Map();
    for (const id of rollupIds) {
      const r = schema[id] as RollupDef;
      const relation = schema[r.relationPropertyId];
      if (relation?.type === 'relation' && !related.has(relation.targetDatabaseId)) {
        const target = relation.targetDatabaseId === database.id ? database : await source.getDatabase(relation.targetDatabaseId);
        if (target) related.set(target.id ?? relation.targetDatabaseId, { schema: target.properties, titlePropertyId: target.titlePropertyId, rowsById: new Map() });
      }
      querySchema[id] = rollupResultDef(r, schema, related);
    }
  }
  if (useFormulas) {
    const ctx = makeContext({ timezone, now });
    const results = evaluateRow({ ...row, properties }, schema, ctx, { rollupValue: (_r, id) => rollups[id] ?? null });
    for (const f of formulas) {
      const res = results[f.id];
      const compiled = compileFormula(f.expression ?? '', schema, f.id);
      const type = compiled.type.kind === 'any' || compiled.type.kind === 'empty' ? inferType(res?.ok ? [res.value] : []) : compiled.type;
      const def = formulaResultDef(f, type, { includeTime: true });
      querySchema[f.id] = def;
      properties[f.id] = formulaPropertyValue(res?.ok ? res.value : null, def, ctx);
    }
  }
  return { row: { ...row, properties }, schema: querySchema };
}
