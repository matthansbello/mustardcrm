import { describe, expect, it } from 'vitest';
import type { PropertyDef, RowRecord } from '../../types';
import { makeContext, runQuery, type Schema } from '../../query';
import { applyRollups, computeRollup, rollupAggregationsFor, type RelatedData, type RollupDef } from '../../relations';
import {
  applyFormulas,
  cachedFormulaRow,
  computeFormulaCache,
  formulaCacheUpdate,
  formulaInputsChanged,
  formulaPropertyValue,
  formulaQuerySchema,
  formulaResultDef,
  formulaSchemaProblems,
  formulaSchemaSignature,
  inferType,
  rollupsUsedByFormulas,
  stableStringify,
  withCachedFormulas,
} from '../apply';
import { T, listOf } from '../ftypes';
import { makeDate } from '../values';

const NOW = new Date('2026-03-10T10:00:00.000Z'); // 11:00 in Lagos
const ctx = makeContext({ now: NOW, timezone: 'Africa/Lagos', userName: (u) => u.toUpperCase(), pageTitle: (id) => `Title ${id}` });

const props = (list: PropertyDef[]): Schema => Object.fromEntries(list.map((p) => [p.id, p]));
const f = (id: string, name: string, expression: string): PropertyDef => ({ id, name, type: 'formula', expression });

const base: PropertyDef[] = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'price', name: 'Price', type: 'number', format: 'number' },
  { id: 'qty', name: 'Qty', type: 'number', format: 'number' },
  { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true },
  { id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 'a', name: 'Alpha', color: 'red' }, { id: 'b', name: 'Beta', color: 'blue' }] },
  { id: 'rel', name: 'Related', type: 'relation', targetDatabaseId: 'db2', twoWay: false },
  { id: 'hours', name: 'Hours', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'h', aggregation: 'sum' },
];

const row = (id: string, properties: RowRecord['properties'], title = id): RowRecord => ({
  id,
  title,
  properties,
  createdAt: '2026-03-01T09:00:00.000Z',
  createdBy: 'alice',
  lastEditedAt: '2026-03-02T09:00:00.000Z',
  lastEditedBy: 'bob',
  sortKey: id,
});

const rows = [
  row('r1', { price: 10, qty: 3, due: { start: '2026-03-12' }, owner: ['u1'], tags: ['a', 'b'], rel: ['x1', 'x2'] }, 'Apple'),
  row('r2', { price: 2.5, qty: 2, due: { start: '2026-03-08' }, owner: [], tags: [], rel: ['x2'] }, 'Banana'),
  row('r3', { price: 7, rel: [] }, 'Cherry'),
];

const related: RelatedData = new Map([
  [
    'db2',
    {
      schema: props([{ id: 't', name: 'Name', type: 'title' }, { id: 'h', name: 'Hours', type: 'number', format: 'number' }]),
      titlePropertyId: 't',
      rowsById: new Map([
        ['x1', row('x1', { h: 4 })],
        ['x2', row('x2', { h: 1.5 })],
      ]),
    },
  ],
]);

function apply(formulas: PropertyDef[], list = rows) {
  const schema = props([...base, ...formulas]);
  const rolled = applyRollups(list, schema, related, ctx);
  return applyFormulas(rolled.rows, schema, ctx, { querySchema: rolled.schema });
}

describe('applyFormulas: result types', () => {
  it('writes values and replaces formulas with result definitions', () => {
    const out = apply([
      f('total', 'Total', 'Price * Qty'),
      f('label', 'Label', 'prop("Name") + "!"'),
      f('big', 'Big', 'prop("Price") > 5'),
      f('next', 'Next', 'dateAdd(prop("Due"), 1, "days")'),
      f('who', 'Who', 'prop("Owner")'),
      f('pages', 'Pages', 'prop("Related")'),
      f('tagList', 'Tag list', 'prop("Tags")'),
    ]);
    expect(out.schema.total).toMatchObject({ type: 'number', name: 'Total' });
    expect(out.schema.label.type).toBe('text');
    expect(out.schema.big.type).toBe('checkbox');
    expect(out.schema.next).toMatchObject({ type: 'date', includeTime: false });
    expect(out.schema.who.type).toBe('person');
    expect(out.schema.pages).toMatchObject({ type: 'relation', targetDatabaseId: '' });
    expect(out.schema.tagList.type).toBe('text');
    const [r1, r2, r3] = out.rows;
    expect(r1.properties.total).toBe(30);
    expect(r2.properties.total).toBe(5);
    expect(r3.properties.total).toBeNull();
    expect(r1.properties.label).toBe('Apple!');
    expect(r1.properties.big).toBe(true);
    expect(r2.properties.big).toBe(false);
    expect(r1.properties.next).toEqual({ start: '2026-03-13' });
    expect(r1.properties.who).toEqual(['u1']);
    expect(r1.properties.pages).toEqual(['x1', 'x2']);
    expect(r1.properties.tagList).toBe('Alpha, Beta');
    expect(r2.properties.tagList).toBeNull();
    // Raw values stay available for rich cells.
    expect(out.results.get('r1')!.who).toEqual({ ok: true, value: [{ type: 'person', id: 'u1' }], type: 'list' });
  });

  it('does not touch rows or schema without formulas', () => {
    const schema = props(base);
    const out = applyFormulas(rows, schema, ctx);
    expect(out.rows).toBe(rows);
    expect(out.schema).toBe(schema);
  });

  it('infers the type of untyped formulas from their values', () => {
    const out = apply([f('mixed', 'Mixed', 'if(Price > 5, 1, "low")'), f('num', 'Num', 'if(Price > 5, Price, Qty)')]);
    expect(out.schema.mixed.type).toBe('text');
    expect(out.rows[0].properties.mixed).toBe('1');
    expect(out.rows[1].properties.mixed).toBe('low');
    expect(out.schema.num.type).toBe('number');
  });

  it('marks dates with a time of day', () => {
    const out = apply([f('stamp', 'Stamp', 'now()')]);
    expect(out.schema.stamp).toMatchObject({ type: 'date', includeTime: true });
    expect(out.rows[0].properties.stamp).toEqual({ start: NOW.toISOString() });
    expect(out.timeDependent).toEqual(['stamp']);
  });

  it('uses the workspace time zone for today()', () => {
    const late = makeContext({ now: new Date('2026-03-10T23:30:00.000Z'), timezone: 'Africa/Lagos' });
    const schema = props([...base, f('day', 'Day', 'today()')]);
    const out = applyFormulas(rows, schema, late);
    expect(out.rows[0].properties.day).toEqual({ start: '2026-03-11' });
  });
});

describe('applyFormulas: errors and cycles', () => {
  it('reports parse/type errors for every row and keeps values empty', () => {
    const out = apply([f('bad', 'Bad', 'Price +'), f('typo', 'Typo', 'prop("Nope") + 1')]);
    expect(out.rows[0].properties.bad).toBeNull();
    expect(out.results.get('r1')!.bad.ok).toBe(false);
    expect(out.problems.bad).toBeTruthy();
    expect(out.problems.typo).toMatch(/Nope/);
  });

  it('runtime errors are per row', () => {
    const out = apply([f('pick', 'Pick', 'if(Price > 5, Price, [1, 2].at(5))')]);
    expect(out.results.get('r1')!.pick).toMatchObject({ ok: true, value: 10 });
    expect(out.problems.pick).toBeUndefined();
  });

  it('gives a clear circular reference error', () => {
    const out = apply([f('a', 'A', 'prop("B") + 1'), f('b', 'B', 'prop("A") + 1'), f('c', 'C', 'prop("A") * 2')]);
    const r = out.results.get('r1')!;
    expect(r.a).toEqual({ ok: false, error: 'Circular reference: A → B → A' });
    expect(r.c.ok).toBe(false);
    expect(out.problems.a).toBe('Circular reference: A → B → A');
    expect(out.problems.c).toBe('Depends on a formula with a circular reference');
    expect(out.rows[0].properties.a).toBeNull();
  });

  it('detects formula ↔ rollup cycles through a self-relation', () => {
    const schema = props([
      { id: 'title', name: 'Name', type: 'title' },
      { id: 'parent', name: 'Parent', type: 'relation', targetDatabaseId: 'self', twoWay: false },
      { id: 'roll', name: 'Roll', type: 'rollup', relationPropertyId: 'parent', targetPropertyId: 'calc', aggregation: 'sum' },
      f('calc', 'Calc', 'prop("Roll") + 1'),
    ]);
    expect(formulaSchemaProblems(schema).calc).toMatch(/Circular reference: (Calc → Roll → Calc|Roll → Calc → Roll)/);
  });

  it('empty expressions ask for a formula', () => {
    expect(formulaSchemaProblems(props([...base, f('e', 'E', '  ')])).e).toBe('Add a formula');
  });
});

describe('applyFormulas: rollups', () => {
  it('formulas read rollups computed by applyRollups', () => {
    const out = apply([f('cost', 'Cost', 'prop("Hours") * 100')]);
    expect(out.rows.map((r) => r.properties.cost)).toEqual([550, 150, 0]);
    expect(rollupsUsedByFormulas(props([...base, f('cost', 'Cost', 'prop("Hours") * 100')]))).toEqual(['hours']);
  });

  it('rollups aggregate formula targets by their result type (cached values)', () => {
    const target: PropertyDef = { id: 'ft', name: 'Score', type: 'formula', expression: 'x', resultType: 'number' };
    expect(rollupAggregationsFor(target)).toContain('sum');
    const rel: RelatedData = new Map([
      ['db2', { schema: props([{ id: 't', name: 'Name', type: 'title' }, target]), titlePropertyId: 't', rowsById: new Map([['x1', row('x1', withCachedFormulas({}, { formulas: { ft: 4 } }))], ['x2', row('x2', { ft: 6 })]]) }],
    ]);
    const roll: RollupDef = { id: 'r', name: 'R', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'ft', aggregation: 'sum' };
    expect(computeRollup(rows[0], roll, props([...base, roll]), rel, ctx)).toBe(10);
  });
});

describe('applyFormulas: query engine', () => {
  const formulas = [f('total', 'Total', 'Price * Qty'), f('label', 'Label', 'prop("Name")'), f('next', 'Next', 'prop("Due")'), f('big', 'Big', 'Price > 5'), f('who', 'Who', 'prop("Owner")')];

  it('filters on formula values', () => {
    const out = apply(formulas);
    const q = (filter: Parameters<typeof runQuery>[0]['filter']) => runQuery({ rows: out.rows, schema: out.schema, filter, sorts: [], ctx }).map((r) => r.id);
    const cond = (propertyId: string, operator: string, value?: unknown) => ({ kind: 'group' as const, id: 'g', conjunction: 'and' as const, children: [{ kind: 'condition' as const, id: 'c', propertyId, operator, value } as never] });
    expect(q(cond('total', 'gt', 10))).toEqual(['r1']);
    expect(q(cond('total', 'is_empty'))).toEqual(['r3']);
    expect(q(cond('label', 'contains', 'an'))).toEqual(['r2']);
    expect(q(cond('big', 'is_checked'))).toEqual(['r1', 'r3']);
    expect(q(cond('next', 'before', '2026-03-10'))).toEqual(['r2']);
    expect(q(cond('who', 'contains', 'u1'))).toEqual(['r1']);
  });

  it('sorts on formula values', () => {
    const out = apply(formulas);
    const sorted = (propertyId: string, direction: 'asc' | 'desc') => runQuery({ rows: out.rows, schema: out.schema, filter: null, sorts: [{ propertyId, direction }], ctx }).map((r) => r.id);
    expect(sorted('total', 'desc')).toEqual(['r1', 'r2', 'r3']);
    expect(sorted('total', 'asc')).toEqual(['r2', 'r1', 'r3']);
    expect(sorted('label', 'desc')).toEqual(['r3', 'r2', 'r1']);
    expect(sorted('next', 'asc')).toEqual(['r2', 'r1', 'r3']);
  });

  it('searches formula text', () => {
    const out = apply([f('code', 'Code', '"SKU-" + Name')]);
    expect(runQuery({ rows: out.rows, schema: out.schema, filter: null, sorts: [], search: 'sku-cher', ctx }).map((r) => r.id)).toEqual(['r3']);
  });
});

describe('result definitions and values', () => {
  it('maps static types', () => {
    const p = { id: 'x', name: 'X' };
    expect(formulaResultDef(p, T.number).type).toBe('number');
    expect(formulaResultDef(p, T.boolean).type).toBe('checkbox');
    expect(formulaResultDef(p, T.page).type).toBe('relation');
    expect(formulaResultDef(p, listOf(T.person)).type).toBe('person');
    expect(formulaResultDef(p, listOf(T.number)).type).toBe('text');
    expect(formulaResultDef(p, T.any).type).toBe('text');
  });

  it('converts values for the definition', () => {
    const date = formulaResultDef({ id: 'd', name: 'D' }, T.date);
    expect(formulaPropertyValue(makeDate(Date.parse('2026-01-31T23:00:00Z'), false), date, { timezone: 'Africa/Lagos' })).toEqual({ start: '2026-02-01' });
    expect(formulaPropertyValue(makeDate(0, true, 3_600_000), date)).toEqual({ start: '1970-01-01T00:00:00.000Z', end: '1970-01-01T01:00:00.000Z' });
    expect(formulaPropertyValue([1, 2.5], formulaResultDef({ id: 'l', name: 'L' }, listOf(T.number)))).toBe('1, 2.5');
    expect(formulaPropertyValue(null, formulaResultDef({ id: 'b', name: 'B' }, T.boolean))).toBe(false);
  });

  it('infers types', () => {
    expect(inferType([1, null, 2])).toEqual(T.number);
    expect(inferType([1, 'a'])).toEqual(T.any);
    expect(inferType([[1], [2]])).toEqual(listOf(T.number));
    expect(inferType([null])).toEqual(T.empty);
  });

  it('formulaQuerySchema types formulas without rows', () => {
    const qs = formulaQuerySchema(props([...base, f('total', 'Total', 'Price * Qty'), f('ok', 'OK', 'Price > 1')]));
    expect(qs.total.type).toBe('number');
    expect(qs.ok.type).toBe('checkbox');
    expect(qs.price.type).toBe('number');
  });
});

describe('server cache', () => {
  const schema = props([...base, f('total', 'Total', 'Price * Qty'), f('cost', 'Cost', 'Hours * 2'), f('bad', 'Bad', '1 +')]);

  it('computes query values, errors and the time-dependent flag', () => {
    const cache = computeFormulaCache(rows[0], schema, { timezone: 'Africa/Lagos', now: NOW, rollups: { hours: 5.5 } });
    expect(cache.formulas).toEqual({ total: 30, cost: 11, bad: null });
    expect(Object.keys(cache.formulaErrors)).toEqual(['bad']);
    expect(cache.timeDependent).toBe(false);
    const timed = computeFormulaCache(rows[0], props([...base, f('age', 'Age', 'dateBetween(now(), prop("Due"), "days")')]), { timezone: 'Africa/Lagos', now: NOW });
    expect(timed.timeDependent).toBe(true);
  });

  it('writes only what changed (key order does not matter)', () => {
    const next = { formulas: { a: 1, b: 'x' }, formulaErrors: {}, timeDependent: false };
    expect(formulaCacheUpdate({ formulas: { b: 'x', a: 1 }, formulaErrors: {} }, next)).toEqual({});
    expect(formulaCacheUpdate({}, next)).toEqual({ 'computed.formulas': { a: 1, b: 'x' }, 'computed.formulaErrors': {} });
    expect(formulaCacheUpdate({ formulas: { a: 2, b: 'x' }, formulaErrors: {} }, next)).toEqual({ 'computed.formulas': { a: 1, b: 'x' } });
    expect(formulaCacheUpdate({ formulas: { a: 1, b: 'x' }, formulaErrors: {}, timeDependent: true }, next)).toEqual({ 'computed.timeDependent': false });
  });

  it('clears the cache when the database has no formulas, once', () => {
    expect(formulaCacheUpdate({ formulas: { a: 1 }, formulaErrors: {} }, null)).toEqual({ 'computed.formulas': {} });
    expect(formulaCacheUpdate({ formulas: {}, formulaErrors: {} }, null)).toEqual({});
    expect(formulaCacheUpdate({ assigneeIds: [] }, null)).toEqual({});
  });

  it('computed-only writes are not formula input changes (no trigger loops)', () => {
    const page = { title: 'A', properties: { price: 1 }, createdAt: 't', lastEditedAt: 't', deletedAt: null };
    expect(formulaInputsChanged(page, { ...page })).toBe(false);
    expect(formulaInputsChanged(page, { ...page, properties: { price: 2 } })).toBe(true);
    expect(formulaInputsChanged(page, { ...page, title: 'B' })).toBe(true);
    expect(formulaInputsChanged(page, { ...page, lastEditedAt: 'u' })).toBe(true);
    expect(formulaInputsChanged(null, page)).toBe(true);
  });

  it('schema signature changes only for formula-relevant edits', () => {
    const s1 = props([...base, f('total', 'Total', 'Price * Qty')]);
    const sig = formulaSchemaSignature(s1);
    expect(formulaSchemaSignature({ ...s1, tags: { ...s1.tags, options: [] } as PropertyDef })).toBe(sig);
    expect(formulaSchemaSignature({ ...s1, total: f('total', 'Total', 'Price + Qty') })).not.toBe(sig);
    expect(formulaSchemaSignature({ ...s1, price: { ...s1.price, name: 'Cost' } })).not.toBe(sig);
    expect(formulaSchemaSignature(props(base))).toBe('');
  });

  it('reshapes cached values for bulk filters', () => {
    const schema2 = props([...base, f('who', 'Who', 'prop("Owner").first()'), f('tl', 'TL', 'prop("Tags")'), f('d', 'D', 'prop("Due")')]);
    const qs = formulaQuerySchema(schema2);
    const r = cachedFormulaRow(row('z', withCachedFormulas({}, { formulas: { who: 'u1', tl: ['Alpha', 'Beta'], d: '2026-03-12' } })), schema2, qs);
    expect(r.properties).toMatchObject({ who: ['u1'], tl: 'Alpha, Beta', d: { start: '2026-03-12' } });
  });

  it('stableStringify sorts keys', () => {
    expect(stableStringify({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });
});

describe('formulaInputsChanged and sharing', () => {
  it('re-evaluates when the row audience changes, not when only order differs', async () => {
    const { formulaInputsChanged } = await import('../apply');
    const base = { title: 'A', properties: {}, aclReaders: ['ws:w:member', 'u1'] };
    expect(formulaInputsChanged(base, { ...base, aclReaders: ['u1', 'ws:w:member'] })).toBe(false);
    expect(formulaInputsChanged(base, { ...base, aclReaders: ['u1', 'ws:w:member', 'guest1'] })).toBe(true);
  });
});
