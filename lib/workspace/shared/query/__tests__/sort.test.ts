import { describe, expect, it } from 'vitest';
import type { SortSpec } from '../../types';
import { sortRows } from '../index';
import { ctx, ids, row, schema } from './fixtures';

const sort = (rows: ReturnType<typeof row>[], sorts: SortSpec[], c = ctx()) => ids(sortRows(rows, sorts, schema, c));
const asc = (propertyId: string): SortSpec => ({ propertyId, direction: 'asc' });
const desc = (propertyId: string): SortSpec => ({ propertyId, direction: 'desc' });

describe('sortRows', () => {
  it('no sorts: manual order by sortKey (code unit, not locale)', () => {
    const rows = [row({ id: 'x', sortKey: 'a1' }), row({ id: 'y', sortKey: 'Zz' }), row({ id: 'z', sortKey: 'a0' })];
    // 'Z' (0x5A) < 'a' (0x61) by code unit, whereas localeCompare would put 'Zz' last.
    expect(sort(rows, [])).toEqual(['y', 'z', 'x']);
  });

  it('null sorts behave like no sorts', () => {
    const rows = [row({ id: 'b', sortKey: 'b' }), row({ id: 'a', sortKey: 'a' })];
    expect(ids(sortRows(rows, null, schema, ctx()))).toEqual(['a', 'b']);
  });

  it('does not mutate the input', () => {
    const rows = [row({ id: 'b', props: { amount: 2 } }), row({ id: 'a', props: { amount: 1 } })];
    sortRows(rows, [asc('amount')], schema, ctx());
    expect(ids(rows)).toEqual(['b', 'a']);
  });

  it('numbers asc / desc', () => {
    const rows = [row({ id: 'a', props: { amount: 10 } }), row({ id: 'b', props: { amount: -2 } }), row({ id: 'c', props: { amount: 3.5 } })];
    expect(sort(rows, [asc('amount')])).toEqual(['b', 'c', 'a']);
    expect(sort(rows, [desc('amount')])).toEqual(['a', 'c', 'b']);
  });

  it('empty values are last in both directions', () => {
    const rows = [
      row({ id: 'e1', props: {} }),
      row({ id: 'a', props: { amount: 1 } }),
      row({ id: 'e2', props: { amount: null } }),
      row({ id: 'b', props: { amount: 2 } }),
    ];
    expect(sort(rows, [asc('amount')])).toEqual(['a', 'b', 'e1', 'e2']);
    expect(sort(rows, [desc('amount')])).toEqual(['b', 'a', 'e1', 'e2']);
  });

  it('text: natural, case-insensitive', () => {
    const rows = [row({ id: '10', title: 'Item 10' }), row({ id: '2', title: 'item 2' }), row({ id: '1', title: 'Item 1' }), row({ id: 'e', title: '  ' })];
    expect(sort(rows, [asc('title')])).toEqual(['1', '2', '10', 'e']);
    expect(sort(rows, [desc('title')])).toEqual(['10', '2', '1', 'e']);
  });

  it('stable: ties keep manual order, then input order', () => {
    const rows = [
      row({ id: 'p', title: 'same', sortKey: 'a2' }),
      row({ id: 'q', title: 'same', sortKey: 'a1' }),
      row({ id: 'r', title: 'same', sortKey: 'a1' }),
      row({ id: 's', title: 'same', sortKey: 'a1' }),
    ];
    expect(sort(rows, [asc('title')])).toEqual(['q', 'r', 's', 'p']);
    expect(sort(rows, [desc('title')])).toEqual(['q', 'r', 's', 'p']);
  });

  it('multi-key sort', () => {
    const rows = [
      row({ id: 'a', props: { priority: 'p_low', amount: 1 } }),
      row({ id: 'b', props: { priority: 'p_high', amount: 1 } }),
      row({ id: 'c', props: { priority: 'p_high', amount: 9 } }),
      row({ id: 'd', props: { priority: 'p_low', amount: 5 } }),
      row({ id: 'e', props: { amount: 3 } }),
    ];
    expect(sort(rows, [asc('priority'), desc('amount')])).toEqual(['c', 'b', 'd', 'a', 'e']);
    expect(sort(rows, [desc('amount'), asc('priority')])).toEqual(['c', 'd', 'e', 'b', 'a']);
  });

  it('select by option order in schema, not by name', () => {
    const rows = [row({ id: 'low', props: { priority: 'p_low' } }), row({ id: 'high', props: { priority: 'p_high' } }), row({ id: 'med', props: { priority: 'p_med' } })];
    expect(sort(rows, [asc('priority')])).toEqual(['high', 'med', 'low']);
    expect(sort(rows, [desc('priority')])).toEqual(['low', 'med', 'high']);
  });

  it('select with a deleted option sorts as empty', () => {
    const rows = [row({ id: 'gone', props: { priority: 'deleted' } }), row({ id: 'low', props: { priority: 'p_low' } })];
    expect(sort(rows, [desc('priority')])).toEqual(['low', 'gone']);
  });

  it('status by group order todo → inProgress → complete', () => {
    const rows = [
      row({ id: 'done', props: { status: 's_done' } }),
      row({ id: 'review', props: { status: 's_review' } }),
      row({ id: 'todo', props: { status: 's_todo' } }),
      row({ id: 'doing', props: { status: 's_doing' } }),
    ];
    expect(sort(rows, [asc('status')])).toEqual(['todo', 'doing', 'review', 'done']);
  });

  it('multi_select by first option', () => {
    const rows = [
      row({ id: 'gb', props: { tags: ['t_c', 't_a'] } }),
      row({ id: 'b', props: { tags: ['t_b'] } }),
      row({ id: 'none', props: { tags: [] } }),
      row({ id: 'a', props: { tags: ['t_a', 't_c'] } }),
    ];
    expect(sort(rows, [asc('tags')])).toEqual(['a', 'b', 'gb', 'none']);
  });

  it('dates chronologically, mixing date-only and date-time', () => {
    const rows = [
      row({ id: 'late', props: { meet: { start: '2026-03-10T15:00:00Z' } } }),
      row({ id: 'day', props: { meet: { start: '2026-03-10' } } }),
      row({ id: 'early', props: { meet: { start: '2026-03-09T23:30:00Z' } } }), // 00:30 Mar 10 Lagos
      row({ id: 'prev', props: { meet: '2026-03-01' } }),
      row({ id: 'none', props: {} }),
    ];
    expect(sort(rows, [asc('meet')])).toEqual(['prev', 'day', 'early', 'late', 'none']);
    expect(sort(rows, [desc('meet')])).toEqual(['late', 'early', 'day', 'prev', 'none']);
  });

  it('created_time / last_edited_time', () => {
    const rows = [row({ id: 'b', createdAt: '2026-02-01T00:00:00Z' }), row({ id: 'a', createdAt: '2026-01-01T00:00:00Z' })];
    expect(sort(rows, [asc('created')])).toEqual(['a', 'b']);
    expect(sort(rows, [desc('created')])).toEqual(['b', 'a']);
  });

  it('checkbox: false before true', () => {
    const rows = [row({ id: 't', props: { done: true } }), row({ id: 'f', props: { done: false } }), row({ id: 'u', props: {} })];
    expect(sort(rows, [asc('done')])).toEqual(['f', 'u', 't']);
    expect(sort(rows, [desc('done')])).toEqual(['t', 'f', 'u']);
  });

  it('person by display name (falls back to uid)', () => {
    const rows = [
      row({ id: 'c', props: { owner: ['u_chidi'] } }),
      row({ id: 'z', props: { owner: ['u_zed'] } }),
      row({ id: 'a', props: { owner: ['u_ada', 'u_zed'] } }),
      row({ id: 'n', props: { owner: [] } }),
    ];
    expect(sort(rows, [asc('owner')])).toEqual(['a', 'c', 'z', 'n']);
    expect(sort(rows, [asc('owner')], ctx({ userName: undefined }))).toEqual(['a', 'c', 'z', 'n']);
  });

  it('unique_id by rowNumber', () => {
    const rows = [row({ id: 'b', rowNumber: 10 }), row({ id: 'a', rowNumber: 2 }), row({ id: 'n' })];
    expect(sort(rows, [asc('uid')])).toEqual(['a', 'b', 'n']);
  });

  it('sorts on unknown properties are skipped', () => {
    const rows = [row({ id: 'b', sortKey: 'b', props: { amount: 1 } }), row({ id: 'a', sortKey: 'a', props: { amount: 2 } })];
    expect(sort(rows, [asc('ghost')])).toEqual(['a', 'b']);
    expect(sort(rows, [asc('ghost'), asc('amount')])).toEqual(['b', 'a']);
  });

  it('handles 5,000 rows quickly', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => row({ id: String(i), title: `Row ${(i * 7919) % 5000}`, props: { amount: (i * 31) % 97 } }));
    const t = performance.now();
    const out = sortRows(rows, [asc('amount'), asc('title')], schema, ctx());
    expect(out).toHaveLength(5000);
    expect(performance.now() - t).toBeLessThan(1000);
  });
});
