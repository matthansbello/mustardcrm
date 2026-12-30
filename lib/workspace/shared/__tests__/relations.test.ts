import { describe, expect, it } from 'vitest';
import { makeContext, runQuery } from '../query';
import {
  applyRollups,
  computeRollup,
  relatedDatabaseIds,
  rollupAggregationsFor,
  rollupProblem,
  rollupResultDef,
  type RelatedData,
  type RollupDef,
} from '../relations';
import type { PropertyDef, RollupAggregation, RowRecord } from '../types';

const ctx = makeContext({ currentUserId: 'u1', timezone: 'Africa/Lagos', now: new Date('2026-06-15T12:00:00Z') });

function row(id: string, properties: RowRecord['properties'], title = id): RowRecord {
  return { id, title, properties, createdAt: '2026-01-01T00:00:00Z', createdBy: 'u1', lastEditedAt: '2026-01-01T00:00:00Z', lastEditedBy: 'u1', sortKey: id };
}

// Tasks database (target)
const tasksSchema: Record<string, PropertyDef> = {
  title: { id: 'title', name: 'Name', type: 'title' },
  pts: { id: 'pts', name: 'Points', type: 'number', format: 'number' },
  cost: { id: 'cost', name: 'Cost', type: 'number', format: 'currency', currency: 'NGN' },
  done: { id: 'done', name: 'Done', type: 'checkbox' },
  due: { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  tags: { id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 'a', name: 'A', color: 'red' }, { id: 'b', name: 'B', color: 'blue' }] },
  owner: { id: 'owner', name: 'Owner', type: 'person', allowMultiple: true },
  note: { id: 'note', name: 'Note', type: 'text' },
};
const tasks = [
  row('t1', { pts: 3, cost: 1000, done: true, due: { start: '2026-06-10' }, tags: ['a'], owner: ['u1'], note: 'x' }),
  row('t2', { pts: 5, cost: 500, done: false, due: { start: '2026-06-01' }, tags: ['a', 'b'], owner: ['u2'], note: '' }),
  row('t3', { pts: 1, done: true, due: { start: '2026-07-01' }, tags: [], owner: ['u1'], note: 'X ' }),
];

const projectsSchema: Record<string, PropertyDef> = {
  title: { id: 'title', name: 'Name', type: 'title' },
  rel: { id: 'rel', name: 'Tasks', type: 'relation', targetDatabaseId: 'dbTasks', twoWay: true, reversePropertyId: 'proj' },
};
const rollup = (aggregation: RollupAggregation, targetPropertyId: string): RollupDef => ({
  id: `r_${aggregation}`,
  name: aggregation,
  type: 'rollup',
  relationPropertyId: 'rel',
  targetPropertyId,
  aggregation,
});

const related: RelatedData = new Map([['dbTasks', { schema: tasksSchema, titlePropertyId: 'title', rowsById: new Map(tasks.map((t) => [t.id, t])) }]]);
const project = row('p1', { rel: ['t1', 't2', 't3', 'missing', 't1'] });
const empty = row('p2', { rel: [] });

const compute = (agg: RollupAggregation, target: string, r = project) => computeRollup(r, rollup(agg, target), projectsSchema, related, ctx);

describe('computeRollup', () => {
  it('counts related rows, values and unique values (dedupes ids, skips unknown rows)', () => {
    expect(compute('count', 'title')).toBe(3);
    expect(compute('count_values', 'tags')).toBe(3);
    expect(compute('count_values', 'note')).toBe(2);
    expect(compute('unique', 'tags')).toBe(2);
    expect(compute('unique', 'owner')).toBe(2);
    expect(compute('unique', 'note')).toBe(1); // 'x' and 'X ' are the same text
  });

  it('does maths on numbers', () => {
    expect(compute('sum', 'pts')).toBe(9);
    expect(compute('average', 'pts')).toBe(3);
    expect(compute('min', 'pts')).toBe(1);
    expect(compute('max', 'pts')).toBe(5);
    expect(compute('median', 'pts')).toBe(3);
    expect(compute('range', 'pts')).toBe(4);
    expect(compute('sum', 'cost')).toBe(1500); // t3 has no cost
  });

  it('handles dates', () => {
    expect(compute('earliest', 'due')).toEqual({ start: '2026-06-01' });
    expect(compute('latest', 'due')).toEqual({ start: '2026-07-01' });
    expect(compute('range', 'due')).toBe(30);
  });

  it('computes percent checked as a ratio', () => {
    expect(compute('percent_checked', 'done')).toBeCloseTo(2 / 3);
  });

  it('shows original values', () => {
    expect(compute('show_original', 'tags')).toEqual(['a', 'b']);
    expect(compute('show_original', 'owner')).toEqual(['u1', 'u2']);
    expect(compute('show_original', 'title')).toBe('t1, t2, t3');
  });

  it('returns empty results for a row with no relations', () => {
    expect(compute('count', 'title', empty)).toBe(0);
    expect(compute('sum', 'pts', empty)).toBe(0);
    expect(compute('average', 'pts', empty)).toBeNull();
    expect(compute('percent_checked', 'done', empty)).toBeNull();
    expect(compute('earliest', 'due', empty)).toBeNull();
    expect(compute('show_original', 'title', empty)).toBeNull();
  });
});

describe('rollup validity and result types', () => {
  it('reports problems', () => {
    expect(rollupProblem({ ...rollup('count', 'title'), relationPropertyId: 'nope' }, projectsSchema, related)).toMatch(/relation/i);
    expect(rollupProblem(rollup('count', 'gone'), projectsSchema, related)).toMatch(/property/i);
    expect(rollupProblem(rollup('sum', 'tags'), projectsSchema, related)).toMatch(/doesn’t fit/);
    expect(rollupProblem(rollup('count', 'title'), projectsSchema, new Map())).toMatch(/available/);
    expect(compute('sum', 'tags')).toBeNull();
  });

  it('offers aggregations by target type', () => {
    expect(rollupAggregationsFor(tasksSchema.pts)).toContain('median');
    expect(rollupAggregationsFor(tasksSchema.due)).toContain('earliest');
    expect(rollupAggregationsFor(tasksSchema.done)).toContain('percent_checked');
    expect(rollupAggregationsFor(tasksSchema.note)).not.toContain('sum');
  });

  it('maps rollups to the type views should treat them as', () => {
    expect(rollupResultDef(rollup('sum', 'cost'), projectsSchema, related)).toMatchObject({ type: 'number', format: 'currency', currency: 'NGN' });
    expect(rollupResultDef(rollup('percent_checked', 'done'), projectsSchema, related)).toMatchObject({ type: 'number', format: 'percent' });
    expect(rollupResultDef(rollup('latest', 'due'), projectsSchema, related)).toMatchObject({ type: 'date' });
    expect(rollupResultDef(rollup('show_original', 'tags'), projectsSchema, related)).toMatchObject({ type: 'multi_select' });
    expect(rollupResultDef(rollup('show_original', 'owner'), projectsSchema, related)).toMatchObject({ type: 'person' });
    expect(rollupResultDef(rollup('range', 'due'), projectsSchema, related)).toMatchObject({ type: 'number' });
  });
});

describe('applyRollups + query engine', () => {
  it('lets views filter and sort by rollups', () => {
    const schema = { ...projectsSchema, prog: rollup('percent_checked', 'done'), total: rollup('sum', 'pts') };
    schema.prog = { ...schema.prog, id: 'prog' };
    schema.total = { ...schema.total, id: 'total' };
    const rows = [row('p1', { rel: ['t1', 't2'] }), row('p2', { rel: ['t3'] }), row('p3', { rel: [] })];
    const out = applyRollups(rows, schema, related, ctx);
    expect(out.rows.map((r) => r.properties.total)).toEqual([8, 1, 0]);
    const filtered = runQuery({
      rows: out.rows,
      schema: out.schema,
      filter: { kind: 'group', id: 'g', conjunction: 'and', children: [{ kind: 'condition', id: 'c', propertyId: 'total', operator: 'gt', value: 0 }] },
      sorts: [{ propertyId: 'prog', direction: 'desc' }],
      search: '',
      ctx,
    });
    expect(filtered.map((r) => r.id)).toEqual(['p2', 'p1']);
  });

  it('leaves databases without rollups untouched', () => {
    const rows = [row('p1', { rel: ['t1'] })];
    const out = applyRollups(rows, projectsSchema, related, ctx);
    expect(out.rows).toBe(rows);
    expect(out.schema).toBe(projectsSchema);
  });

  it('lists related databases', () => {
    expect(relatedDatabaseIds(projectsSchema)).toEqual(['dbTasks']);
  });

  it('searches relations by title through ctx.pageTitle', () => {
    const titled = makeContext({ ...ctx, pageTitle: (id) => (id === 't1' ? 'Write brief' : undefined) });
    const hits = runQuery({ rows: [row('p1', { rel: ['t1'] }), row('p2', { rel: ['t2'] })], schema: projectsSchema, filter: null, sorts: [], search: 'brief', ctx: titled });
    expect(hits.map((r) => r.id)).toEqual(['p1']);
  });
});

describe('percent_complete', () => {
  it('counts related rows whose status is in the Complete group', async () => {
    const { computeRollup, rollupAggregationsFor } = await import('../relations');
    const status = {
      id: 'st',
      name: 'Status',
      type: 'status',
      groups: { todo: [{ id: 'a', name: 'To do', color: 'gray' }], inProgress: [], complete: [{ id: 'd', name: 'Done', color: 'green' }] },
    } as const;
    expect(rollupAggregationsFor(status as never)).toContain('percent_complete');
    const related = new Map([
      [
        'db_t',
        {
          schema: { st: status as never },
          titlePropertyId: 'title',
          rowsById: new Map([
            ['t1', { id: 't1', title: 'T1', properties: { st: 'd' } } as never],
            ['t2', { id: 't2', title: 'T2', properties: { st: 'a' } } as never],
          ]),
        },
      ],
    ]);
    const schema = {
      rel: { id: 'rel', name: 'Tasks', type: 'relation', targetDatabaseId: 'db_t', twoWay: false },
      pc: { id: 'pc', name: 'Progress', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'st', aggregation: 'percent_complete' },
    } as never;
    const row = { id: 'p1', title: 'P', properties: { rel: ['t1', 't2'] } } as never;
    const { makeContext } = await import('../query');
    expect(computeRollup(row, (schema as Record<string, never>).pc, schema, related as never, makeContext({}))).toBe(0.5);
  });
});
