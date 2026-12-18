import { describe, expect, it } from 'vitest';
import { EMPTY_GROUP_KEY, groupRows, isGroupable } from '../index';
import { P, ctx, ids, row } from './fixtures';

const summary = (groups: ReturnType<typeof groupRows>) => groups.map((g) => [g.key, ids(g.rows)]);

describe('groupRows', () => {
  const rows = [
    row({ id: 'a', props: { priority: 'p_low', tags: ['t_a', 't_b'], status: 's_done', owner: ['u_bola'], done: true } }),
    row({ id: 'b', props: { priority: 'p_high', tags: ['t_b'], status: 's_todo', owner: ['u_ada', 'u_bola'] } }),
    row({ id: 'c', props: { tags: [], status: 's_review', done: false } }),
    row({ id: 'd', props: { priority: 'p_low', tags: ['t_a', 't_a'], status: 'gone' } }),
  ];

  it('select: empty group first, then options in schema order; labels and colors', () => {
    const groups = groupRows(rows, P.select, ctx());
    expect(summary(groups)).toEqual([
      [EMPTY_GROUP_KEY, ['c']],
      ['p_high', ['b']],
      ['p_med', []],
      ['p_low', ['a', 'd']],
    ]);
    expect(groups[0].label).toBe('No Priority');
    expect(groups[1]).toMatchObject({ label: 'High', color: 'red' });
  });

  it('hideEmpty drops groups with no rows', () => {
    expect(summary(groupRows(rows, P.select, ctx(), { hideEmpty: true }))).toEqual([
      [EMPTY_GROUP_KEY, ['c']],
      ['p_high', ['b']],
      ['p_low', ['a', 'd']],
    ]);
    const full = rows.filter((r) => r.id !== 'c');
    expect(groupRows(full, P.select, ctx(), { hideEmpty: true }).map((g) => g.key)).toEqual(['p_high', 'p_low']);
  });

  it('order overrides; unknown keys ignored; unlisted groups follow in default order', () => {
    const groups = groupRows(rows, P.select, ctx(), { order: ['p_low', 'nope', EMPTY_GROUP_KEY] });
    expect(groups.map((g) => g.key)).toEqual(['p_low', EMPTY_GROUP_KEY, 'p_high', 'p_med']);
  });

  it('status: options in todo → inProgress → complete order with statusGroup', () => {
    const groups = groupRows(rows, P.status, ctx());
    expect(summary(groups)).toEqual([
      [EMPTY_GROUP_KEY, ['d']],
      ['s_todo', ['b']],
      ['s_doing', []],
      ['s_review', ['c']],
      ['s_done', ['a']],
    ]);
    expect(groups.map((g) => g.statusGroup)).toEqual([undefined, 'todo', 'inProgress', 'inProgress', 'complete']);
  });

  it('multi_select: a row appears in each of its option groups (once)', () => {
    expect(summary(groupRows(rows, P.multi, ctx()))).toEqual([
      [EMPTY_GROUP_KEY, ['c']],
      ['t_a', ['a', 'd']],
      ['t_b', ['a', 'b']],
      ['t_c', []],
    ]);
  });

  it('person: one group per uid seen, ordered by display name', () => {
    const groups = groupRows(rows, P.person, ctx());
    expect(summary(groups)).toEqual([
      [EMPTY_GROUP_KEY, ['c', 'd']],
      ['u_ada', ['b']],
      ['u_bola', ['a', 'b']],
    ]);
    expect(groups.map((g) => g.label)).toEqual(['No Owner', 'Ada', 'Bola']);
    const owned = rows.filter((r) => r.id === 'a' || r.id === 'b');
    expect(groupRows(owned, P.person, ctx(), { hideEmpty: true }).map((g) => g.key)).toEqual(['u_ada', 'u_bola']);
  });

  it('created_by groups by creator', () => {
    const rs = [row({ id: 'x', createdBy: 'u_chidi' }), row({ id: 'y', createdBy: 'u_ada' })];
    expect(summary(groupRows(rs, P.createdBy, ctx(), { hideEmpty: true }))).toEqual([
      ['u_ada', ['y']],
      ['u_chidi', ['x']],
    ]);
  });

  it('checkbox: checked then unchecked, no empty group', () => {
    expect(summary(groupRows(rows, P.checkbox, ctx()))).toEqual([
      ['checked', ['a']],
      ['unchecked', ['b', 'c', 'd']],
    ]);
  });

  it('fallback: groups other types by plain text', () => {
    const rs = [row({ id: 'x', props: { notes: 'b' } }), row({ id: 'y', props: { notes: 'a' } }), row({ id: 'z', props: { notes: 'b' } }), row({ id: 'w' })];
    expect(summary(groupRows(rs, P.text, ctx()))).toEqual([
      [EMPTY_GROUP_KEY, ['w']],
      ['a', ['y']],
      ['b', ['x', 'z']],
    ]);
  });

  it('keeps input row order inside groups and handles no rows', () => {
    expect(summary(groupRows([], P.select, ctx(), { hideEmpty: true }))).toEqual([]);
    expect(groupRows([], P.select, ctx())).toHaveLength(4);
  });

  it('isGroupable', () => {
    expect(isGroupable(P.select)).toBe(true);
    expect(isGroupable(P.status)).toBe(true);
    expect(isGroupable(P.person)).toBe(true);
    expect(isGroupable(P.text)).toBe(false);
  });
});
