import { beforeEach, describe, expect, it } from 'vitest';
import type { AutomationAction, FilterGroup, Page } from '../../../shared/types';
import { dispatchEvent, eventsForPageWrite, runAutomation, type EngineDeps, type TriggerEvent } from '../engine';
import { FakeStore, NOW, WS, fakePorts, makeAutomation } from './fakes';

let store: FakeStore;
let deps: EngineDeps;

beforeEach(() => {
  store = new FakeStore();
  deps = { store, ports: fakePorts(), appUrl: 'https://app.test', now: () => NOW };
  const db1 = store.databases.get('db1')!;
  db1.properties.total = { id: 'total', name: 'Total', type: 'formula', expression: 'prop("Count") * 10' };
  db1.properties.overdue = { id: 'overdue', name: 'Overdue', type: 'formula', expression: 'prop("Due") < today()' };
  db1.propertyOrder.push('total', 'overdue');
});

const setNotes = (text: string): AutomationAction => ({ type: 'set_properties', values: { notes: { kind: 'literal', value: text } } });
const where = (propertyId: string, operator: string, value?: unknown): FilterGroup => ({
  kind: 'group',
  id: 'g',
  conjunction: 'and',
  children: [{ kind: 'condition', id: 'c', propertyId, operator, value } as never],
});
const event = (type: TriggerEvent['type'], page: Page, extra: Partial<TriggerEvent> = {}): TriggerEvent => ({ type, workspaceId: WS, databaseId: 'db1', page, actorId: 'bob', depth: 0, ...extra });

describe('automations and formulas', () => {
  it('conditions see formula values (evaluated fresh)', async () => {
    const big = store.addRow('r1', { properties: { count: 5 } });
    const small = store.addRow('r2', { properties: { count: 1 } });
    const a = makeAutomation('a1', { type: 'page_added' }, [setNotes('big')], { conditions: where('total', 'gte', 20) });
    expect((await runAutomation(deps, a, event('page_added', big)))?.status).toBe('success');
    expect(await runAutomation(deps, a, event('page_added', small))).toBeNull();
    expect(store.pages.get('r1')!.properties.notes).toBe('big');
    expect(store.pages.get('r2')!.properties.notes).toBeUndefined();
  });

  it('time-dependent formulas use the run’s time and the workspace zone', async () => {
    const row = store.addRow('r1', { properties: { due: { start: '2026-03-09' } } });
    const a = makeAutomation('a1', { type: 'page_added' }, [setNotes('late')], { conditions: where('overdue', 'is_checked') });
    expect((await runAutomation(deps, a, event('page_added', row)))?.status).toBe('success');
  });

  it('"property edited" can watch a formula: fires when its value changes', async () => {
    const before = store.addRow('r1', { properties: { count: 1 } });
    const after = { ...before, properties: { count: 3 } };
    store.pages.set('r1', after);
    const a = makeAutomation('a1', { type: 'property_edited', propertyId: 'total', condition: { kind: 'condition', id: 'c', propertyId: 'total', operator: 'gt', value: 20 } }, [setNotes('changed')]);
    const [ev] = eventsForPageWrite(before, after);
    expect(ev.type).toBe('property_edited');
    expect((await dispatchEvent(deps, [a], ev)).map((r) => r.status)).toEqual(['success']);

    // An edit that leaves the formula's value alone doesn't fire it.
    const again = { ...after, properties: { count: 3, notes: 'x' } };
    const [ev2] = eventsForPageWrite(after, again);
    expect(await dispatchEvent(deps, [a], ev2)).toEqual([]);
  });

  it('computed-only writes (formula cache) start no automations', () => {
    const before = store.addRow('r1', { properties: { count: 1 } });
    const after: Page = { ...before, computed: { formulas: { total: 10 }, formulaErrors: {}, timeDependent: true } };
    expect(eventsForPageWrite(before, after)).toEqual([]);
  });

  it('"edit pages" filters on server-cached formula values', async () => {
    store.addRow('r1', { properties: { count: 5 }, computed: { formulas: { total: 50 } } });
    store.addRow('r2', { properties: { count: 1 }, computed: { formulas: { total: 10 } } });
    const trigger = store.addRow('t', {});
    const a = makeAutomation('a1', { type: 'page_added' }, [
      { type: 'edit_pages', databaseId: 'db1', filter: where('total', 'gt', 20), values: { notes: { kind: 'literal', value: 'bulk' } } },
    ]);
    expect((await runAutomation(deps, a, event('page_added', trigger)))?.status).toBe('success');
    expect(store.pages.get('r1')!.properties.notes).toBe('bulk');
    expect(store.pages.get('r2')!.properties.notes).toBeUndefined();
  });
});
