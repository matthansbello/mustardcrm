import { beforeEach, describe, expect, it } from 'vitest';
import { memberToken } from '../../shared/permissions';
import type { Database, PropertyDef } from '../../shared/types';
import { FakeStore, NOW, WS } from '../automations/__tests__/fakes';
import { MAX_ROLLUP_ROWS, computePageFormulas, computeRollupValues, conditionRowView, relatedRowShareable } from '../formulas';

let store: FakeStore;

const addProps = (db: Database, list: PropertyDef[]) => {
  for (const p of list) {
    db.properties[p.id] = p;
    db.propertyOrder.push(p.id);
  }
};

beforeEach(() => {
  store = new FakeStore();
  const db1 = store.databases.get('db1')!;
  addProps(db1, [
    { id: 'hours', name: 'Hours', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'count', aggregation: 'sum' },
    { id: 'total', name: 'Total', type: 'formula', expression: 'prop("Count") * 2' },
    { id: 'cost', name: 'Cost', type: 'formula', expression: 'prop("Hours") * 100' },
    { id: 'late', name: 'Late', type: 'formula', expression: 'prop("Due") < today()' },
  ]);
  store.addRow('p1', { databaseId: 'db2', parentId: 'db2', properties: { count: 3 } });
  store.addRow('p2', { databaseId: 'db2', parentId: 'db2', properties: { count: 4 } });
});

describe('computePageFormulas', () => {
  it('evaluates formulas, with the rollups they read', async () => {
    const row = store.addRow('r1', { properties: { count: 5, rel: ['p1', 'p2'], due: { start: '2026-03-01' } } });
    const cache = await computePageFormulas(store, store.databases.get('db1')!, row, { timezone: 'Africa/Lagos', now: NOW });
    expect(cache).toEqual({ formulas: { cost: 700, late: true, total: 10 }, formulaErrors: {}, timeDependent: true });
  });

  it('returns null for databases without formulas', async () => {
    const row = store.addRow('q1', { databaseId: 'db2', parentId: 'db2' });
    expect(await computePageFormulas(store, store.databases.get('db2')!, row)).toBeNull();
  });

  it('ignores related rows that readers of the row could not see, trashed rows and other databases', async () => {
    store.addRow('secret', { databaseId: 'db2', parentId: 'db2', properties: { count: 100 } }, { owners: ['carol'], editors: [], commenters: [], viewers: [] });
    store.addRow('trashed', { databaseId: 'db2', parentId: 'db2', properties: { count: 100 }, deletedAt: NOW.toISOString() });
    store.addRow('other', { databaseId: 'db1', properties: { count: 100 } });
    const row = store.addRow('r1', { properties: { rel: ['p1', 'secret', 'trashed', 'other'] } });
    const values = await computeRollupValues(store, store.databases.get('db1')!, row, ['hours']);
    expect(values).toEqual({ hours: 3 });
  });

  it('caps the related rows it loads', async () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_ROLLUP_ROWS + 20; i++) {
      store.addRow(`m${i}`, { databaseId: 'db2', parentId: 'db2', properties: { count: 1 } });
      ids.push(`m${i}`);
    }
    const row = store.addRow('r1', { properties: { rel: ids } });
    const values = await computeRollupValues(store, store.databases.get('db1')!, row, ['hours']);
    expect(values.hours).toBe(MAX_ROLLUP_ROWS);
  });

  it('rolls up a related database’s cached formula values', async () => {
    const db2 = store.databases.get('db2')!;
    addProps(db2, [{ id: 'score', name: 'Score', type: 'formula', expression: 'prop("Count") + 1', resultType: 'number' }]);
    store.pages.get('p1')!.computed = { formulas: { score: 4 } };
    store.pages.get('p2')!.computed = { formulas: { score: 5 } };
    addProps(store.databases.get('db1')!, [{ id: 'scores', name: 'Scores', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'score', aggregation: 'sum' }]);
    const row = store.addRow('r1', { properties: { rel: ['p1', 'p2'] } });
    expect(await computeRollupValues(store, store.databases.get('db1')!, row, ['scores'])).toEqual({ scores: 9 });
  });
});

describe('relatedRowShareable', () => {
  const page = (aclReaders: string[]) => ({ workspaceId: WS, aclReaders });
  it('requires every reader of the source row to read the related row', () => {
    expect(relatedRowShareable(page(['alice', memberToken(WS)]), page(['alice', memberToken(WS), 'bob']))).toBe(true);
    expect(relatedRowShareable(page(['alice', memberToken(WS)]), page(['alice']))).toBe(false);
    expect(relatedRowShareable(page(['ts:team1']), page([memberToken(WS)]))).toBe(true);
    expect(relatedRowShareable(page(['guest1']), page([memberToken(WS)]))).toBe(false);
    expect(relatedRowShareable(page(['alice']), { workspaceId: 'other', aclReaders: ['alice'] })).toBe(false);
  });
});

describe('conditionRowView', () => {
  it('replaces formulas by result definitions with fresh values', async () => {
    const row = store.addRow('r1', { properties: { count: 5, rel: ['p1'] } });
    const view = await conditionRowView(store, store.databases.get('db1')!, row, { timezone: 'Africa/Lagos', now: NOW });
    expect(view.schema.total.type).toBe('number');
    expect(view.schema.late.type).toBe('checkbox');
    expect(view.row.properties).toMatchObject({ total: 10, cost: 300, hours: 3 });
  });

  it('is the stored row when no formula or rollup is mentioned', async () => {
    const row = store.addRow('r1', { properties: { count: 5 } });
    const database = store.databases.get('db1')!;
    const filter = { kind: 'group' as const, id: 'g', conjunction: 'and' as const, children: [{ kind: 'condition' as const, id: 'c', propertyId: 'count', operator: 'gt' as const, value: 1 }] };
    const view = await conditionRowView(store, database, row, { filter });
    expect(view.schema).toBe(database.properties);
  });
});
