import { describe, expect, it } from 'vitest';
import type { FilterCondition, FilterGroup, PropertyDef, RowRecord } from '../../types';
import {
  filterDepth,
  filterRows,
  isConditionActive,
  matchesFilter,
  operatorNeedsValue,
  operatorsFor,
  resolveFilterDay,
  validateFilter,
} from '../index';
import { P, and, cond, ctx, ids, or, row, schema } from './fixtures';

const m = (r: RowRecord, c: FilterCondition | FilterGroup, context = ctx()) =>
  matchesFilter(r, c.kind === 'group' ? c : and(c), schema, context);

describe('matchesFilter basics', () => {
  it('null / undefined filter matches everything', () => {
    expect(matchesFilter(row(), null, schema, ctx())).toBe(true);
    expect(matchesFilter(row(), undefined, schema, ctx())).toBe(true);
  });

  it('empty group matches everything (and / or)', () => {
    expect(m(row(), and())).toBe(true);
    expect(m(row(), or())).toBe(true);
  });

  it('condition on a property missing from the schema is ignored', () => {
    expect(m(row(), cond('ghost', 'is', 'x'))).toBe(true);
  });

  it('operator not valid for the type is ignored', () => {
    expect(m(row({ props: { amount: 1 } }), cond('amount', 'contains', 'x'))).toBe(true);
  });

  it('operator needing a value with no value is ignored', () => {
    expect(m(row({ title: 'a' }), cond('title', 'is'))).toBe(true);
    expect(m(row({ title: 'a' }), cond('title', 'is', '   '))).toBe(true);
    expect(m(row({ props: { amount: 1 } }), cond('amount', 'gt', ''))).toBe(true);
    expect(m(row({ props: { priority: 'p_low' } }), cond('priority', 'is', []))).toBe(true);
  });

  it('ignored conditions inside OR do not make the group match everything', () => {
    const f = or(cond('title', 'is', 'apple'), cond('title', 'contains', ''));
    expect(m(row({ title: 'apple' }), f)).toBe(true);
    expect(m(row({ title: 'pear' }), f)).toBe(false);
  });

  it('group with only ignored children matches all', () => {
    expect(m(row(), or(cond('ghost', 'is', 'x'), cond('title', 'is', '')))).toBe(true);
  });

  it('isConditionActive reflects completeness', () => {
    expect(isConditionActive(cond('title', 'is', 'x'), schema)).toBe(true);
    expect(isConditionActive(cond('title', 'is', ''), schema)).toBe(false);
    expect(isConditionActive(cond('title', 'is_empty'), schema)).toBe(true);
    expect(isConditionActive(cond('ghost', 'is_empty'), schema)).toBe(false);
  });
});

describe('text operators', () => {
  const r = row({ title: '  Hello World ', props: { notes: 'Quarterly Report', url: 'https://Mustard.ng', email: 'Ada@Mustard.ng', phone: '+234 801' } });

  it('is / is_not: case-insensitive and trimmed', () => {
    expect(m(r, cond('title', 'is', 'hello world'))).toBe(true);
    expect(m(r, cond('title', 'is', ' HELLO WORLD  '))).toBe(true);
    expect(m(r, cond('title', 'is', 'hello'))).toBe(false);
    expect(m(r, cond('title', 'is_not', 'hello'))).toBe(true);
    expect(m(r, cond('title', 'is_not', 'HELLO world'))).toBe(false);
  });

  it('contains / does_not_contain', () => {
    expect(m(r, cond('notes', 'contains', 'TERLY'))).toBe(true);
    expect(m(r, cond('notes', 'contains', 'annual'))).toBe(false);
    expect(m(r, cond('notes', 'does_not_contain', 'annual'))).toBe(true);
    expect(m(r, cond('notes', 'does_not_contain', 'report'))).toBe(false);
  });

  it('starts_with / ends_with', () => {
    expect(m(r, cond('notes', 'starts_with', 'quart'))).toBe(true);
    expect(m(r, cond('notes', 'starts_with', 'report'))).toBe(false);
    expect(m(r, cond('notes', 'ends_with', 'REPORT'))).toBe(true);
    expect(m(r, cond('notes', 'ends_with', 'quarter'))).toBe(false);
  });

  it('url / email / phone behave as text', () => {
    expect(m(r, cond('url', 'contains', 'mustard'))).toBe(true);
    expect(m(r, cond('email', 'ends_with', '@mustard.ng'))).toBe(true);
    expect(m(r, cond('phone', 'starts_with', '+234'))).toBe(true);
  });

  it('is_empty / is_not_empty treat whitespace as empty', () => {
    const blank = row({ title: '   ', props: { notes: '' } });
    expect(m(blank, cond('title', 'is_empty'))).toBe(true);
    expect(m(blank, cond('notes', 'is_empty'))).toBe(true);
    expect(m(row({ props: {} }), cond('notes', 'is_empty'))).toBe(true);
    expect(m(r, cond('notes', 'is_not_empty'))).toBe(true);
    expect(m(blank, cond('notes', 'is_not_empty'))).toBe(false);
  });

  it('empty row value with value operators', () => {
    const blank = row({ props: {} });
    expect(m(blank, cond('notes', 'is', 'x'))).toBe(false);
    expect(m(blank, cond('notes', 'is_not', 'x'))).toBe(true);
    expect(m(blank, cond('notes', 'contains', 'x'))).toBe(false);
    expect(m(blank, cond('notes', 'does_not_contain', 'x'))).toBe(true);
    expect(m(blank, cond('notes', 'starts_with', 'x'))).toBe(false);
    expect(m(blank, cond('notes', 'ends_with', 'x'))).toBe(false);
  });

  it('numeric filter value is matched as text', () => {
    expect(m(row({ props: { notes: 'Room 42' } }), cond('notes', 'contains', 42))).toBe(true);
  });
});

describe('number operators', () => {
  const r = row({ props: { amount: 10 } });
  it.each([
    ['eq', 10, true],
    ['eq', 11, false],
    ['neq', 11, true],
    ['neq', 10, false],
    ['gt', 9, true],
    ['gt', 10, false],
    ['gte', 10, true],
    ['gte', 11, false],
    ['lt', 11, true],
    ['lt', 10, false],
    ['lte', 10, true],
    ['lte', 9, false],
  ] as const)('%s %s → %s', (op, v, expected) => {
    expect(m(r, cond('amount', op, v))).toBe(expected);
  });

  it('accepts numeric strings as filter value', () => {
    expect(m(r, cond('amount', 'gt', '9.5'))).toBe(true);
  });

  it('non-numeric filter value is ignored', () => {
    expect(m(r, cond('amount', 'eq', 'abc'))).toBe(true);
  });

  it('empty row value: only neq matches', () => {
    const blank = row({ props: {} });
    expect(m(blank, cond('amount', 'eq', 0))).toBe(false);
    expect(m(blank, cond('amount', 'gt', -1))).toBe(false);
    expect(m(blank, cond('amount', 'lt', 1))).toBe(false);
    expect(m(blank, cond('amount', 'neq', 0))).toBe(true);
  });

  it('zero is not empty', () => {
    expect(m(row({ props: { amount: 0 } }), cond('amount', 'is_empty'))).toBe(false);
    expect(m(row({ props: { amount: 0 } }), cond('amount', 'is_not_empty'))).toBe(true);
    expect(m(row({ props: {} }), cond('amount', 'is_empty'))).toBe(true);
  });

  it('unique_id uses rowNumber', () => {
    expect(m(row({ rowNumber: 7 }), cond('uid', 'gte', 7))).toBe(true);
    expect(m(row({ rowNumber: 7 }), cond('uid', 'lt', 7))).toBe(false);
    expect(m(row({}), cond('uid', 'is_empty'))).toBe(true);
  });
});

describe('select and status operators', () => {
  const high = row({ props: { priority: 'p_high', status: 's_review' } });
  const none = row({ props: {} });
  const dangling = row({ props: { priority: 'deleted_opt' } });

  it('is / is_not by option id', () => {
    expect(m(high, cond('priority', 'is', 'p_high'))).toBe(true);
    expect(m(high, cond('priority', 'is', 'p_low'))).toBe(false);
    expect(m(high, cond('priority', 'is_not', 'p_low'))).toBe(true);
    expect(m(high, cond('priority', 'is_not', 'p_high'))).toBe(false);
  });

  it('is accepts a list of ids (any of)', () => {
    expect(m(high, cond('priority', 'is', ['p_low', 'p_high']))).toBe(true);
    expect(m(high, cond('priority', 'is_not', ['p_low', 'p_high']))).toBe(false);
  });

  it('empty select: is → false, is_not → true', () => {
    expect(m(none, cond('priority', 'is', 'p_high'))).toBe(false);
    expect(m(none, cond('priority', 'is_not', 'p_high'))).toBe(true);
  });

  it('is_empty / is_not_empty; dangling option id counts as empty', () => {
    expect(m(none, cond('priority', 'is_empty'))).toBe(true);
    expect(m(dangling, cond('priority', 'is_empty'))).toBe(true);
    expect(m(high, cond('priority', 'is_not_empty'))).toBe(true);
  });

  it('status is / is_not', () => {
    expect(m(high, cond('status', 'is', 's_review'))).toBe(true);
    expect(m(high, cond('status', 'is_not', 's_review'))).toBe(false);
  });

  it('status_group_is looks the option up in prop.groups', () => {
    expect(m(high, cond('status', 'status_group_is', 'inProgress'))).toBe(true);
    expect(m(high, cond('status', 'status_group_is', 'todo'))).toBe(false);
    expect(m(row({ props: { status: 's_done' } }), cond('status', 'status_group_is', 'complete'))).toBe(true);
    expect(m(row({ props: { status: 's_todo' } }), cond('status', 'status_group_is', 'todo'))).toBe(true);
    expect(m(none, cond('status', 'status_group_is', 'todo'))).toBe(false);
  });

  it('status_group_is with an invalid group is ignored', () => {
    expect(m(high, cond('status', 'status_group_is', 'nope'))).toBe(true);
  });

  it('status_group_is is not valid on a plain select', () => {
    expect(m(high, cond('priority', 'status_group_is', 'todo'))).toBe(true);
    expect(operatorsFor(P.select)).not.toContain('status_group_is');
  });
});

describe('multi_select operators', () => {
  const r = row({ props: { tags: ['t_a', 't_c'] } });
  it('contains / does_not_contain', () => {
    expect(m(r, cond('tags', 'contains', 't_a'))).toBe(true);
    expect(m(r, cond('tags', 'contains', 't_b'))).toBe(false);
    expect(m(r, cond('tags', 'does_not_contain', 't_b'))).toBe(true);
    expect(m(r, cond('tags', 'does_not_contain', 't_c'))).toBe(false);
  });
  it('contains with a list matches any', () => {
    expect(m(r, cond('tags', 'contains', ['t_b', 't_c']))).toBe(true);
    expect(m(r, cond('tags', 'does_not_contain', ['t_b', 't_c']))).toBe(false);
  });
  it('is_empty / is_not_empty', () => {
    expect(m(row({ props: { tags: [] } }), cond('tags', 'is_empty'))).toBe(true);
    expect(m(row({ props: { tags: ['gone'] } }), cond('tags', 'is_empty'))).toBe(true);
    expect(m(r, cond('tags', 'is_not_empty'))).toBe(true);
  });
  it('empty row: contains false, does_not_contain true', () => {
    expect(m(row({}), cond('tags', 'contains', 't_a'))).toBe(false);
    expect(m(row({}), cond('tags', 'does_not_contain', 't_a'))).toBe(true);
  });
});

describe('person operators', () => {
  const r = row({ props: { owner: ['u_ada', 'u_bola'] }, createdBy: 'u_chidi', lastEditedBy: 'u_bola' });
  it('contains / does_not_contain uid', () => {
    expect(m(r, cond('owner', 'contains', 'u_bola'))).toBe(true);
    expect(m(r, cond('owner', 'contains', 'u_chidi'))).toBe(false);
    expect(m(r, cond('owner', 'does_not_contain', 'u_chidi'))).toBe(true);
    expect(m(r, cond('owner', 'does_not_contain', 'u_ada'))).toBe(false);
  });
  it('is_me / is_not_me use ctx.currentUserId', () => {
    expect(m(r, cond('owner', 'is_me'))).toBe(true);
    expect(m(r, cond('owner', 'is_not_me'))).toBe(false);
    expect(m(r, cond('owner', 'is_me'), ctx({ currentUserId: 'u_chidi' }))).toBe(false);
    expect(m(r, cond('owner', 'is_not_me'), ctx({ currentUserId: 'u_chidi' }))).toBe(true);
  });
  it('is_empty / is_not_empty', () => {
    expect(m(row({ props: { owner: [] } }), cond('owner', 'is_empty'))).toBe(true);
    expect(m(row({}), cond('owner', 'is_empty'))).toBe(true);
    expect(m(r, cond('owner', 'is_not_empty'))).toBe(true);
  });
  it('created_by / last_edited_by resolve from the row', () => {
    expect(m(r, cond('creator', 'contains', 'u_chidi'))).toBe(true);
    expect(m(r, cond('creator', 'is_me'))).toBe(false);
    expect(m(r, cond('editor', 'contains', 'u_bola'))).toBe(true);
    expect(m(r, cond('editor', 'is_not_me'))).toBe(true);
  });
});

describe('date operators', () => {
  const r = row({ props: { due: { start: '2026-03-10' } } });

  it.each([
    ['is', '2026-03-10', true],
    ['is', '2026-03-11', false],
    ['before', '2026-03-11', true],
    ['before', '2026-03-10', false],
    ['after', '2026-03-09', true],
    ['after', '2026-03-10', false],
    ['on_or_before', '2026-03-10', true],
    ['on_or_before', '2026-03-09', false],
    ['on_or_after', '2026-03-10', true],
    ['on_or_after', '2026-03-11', false],
  ] as const)('%s %s → %s', (op, v, expected) => {
    expect(m(r, cond('due', op, v))).toBe(expected);
  });

  it('accepts a DateValue or ISO date-time as filter value', () => {
    expect(m(r, cond('due', 'is', { start: '2026-03-10' }))).toBe(true);
    expect(m(r, cond('due', 'is', '2026-03-10T15:00:00Z'))).toBe(true);
  });

  it('a range compares by its start', () => {
    const range = row({ props: { due: { start: '2026-03-01', end: '2026-03-31' } } });
    expect(m(range, cond('due', 'is', '2026-03-01'))).toBe(true);
    expect(m(range, cond('due', 'after', '2026-03-15'))).toBe(false);
  });

  it('timezone: 23:30 UTC is the next calendar day in Africa/Lagos', () => {
    const late = row({ props: { meet: { start: '2026-03-10T23:30:00Z' } } });
    expect(m(late, cond('meet', 'is', '2026-03-11'))).toBe(true);
    expect(m(late, cond('meet', 'is', '2026-03-10'))).toBe(false);
    expect(m(late, cond('meet', 'is', '2026-03-10'), ctx({ timezone: 'UTC' }))).toBe(true);
  });

  it('timezone: 22:59 UTC is still the same day in Lagos', () => {
    const r2 = row({ props: { meet: { start: '2026-03-10T22:59:00Z' } } });
    expect(m(r2, cond('meet', 'is', '2026-03-10'))).toBe(true);
  });

  it('timezone: honours an explicit offset in the stored value', () => {
    const r2 = row({ props: { meet: { start: '2026-03-10T01:00:00+05:00' } } }); // 20:00Z on the 9th → 21:00 Lagos
    expect(m(r2, cond('meet', 'is', '2026-03-09'))).toBe(true);
  });

  it('timezone: other zones (America/New_York)', () => {
    const r2 = row({ props: { meet: { start: '2026-03-11T03:00:00Z' } } });
    expect(m(r2, cond('meet', 'is', '2026-03-10'), ctx({ timezone: 'America/New_York' }))).toBe(true);
  });

  it('a date-time without offset is wall-clock time (no shift)', () => {
    const r2 = row({ props: { meet: { start: '2026-03-10T23:30:00' } } });
    expect(m(r2, cond('meet', 'is', '2026-03-10'))).toBe(true);
  });

  it('a plain date never shifts with the time zone', () => {
    expect(m(r, cond('due', 'is', '2026-03-10'), ctx({ timezone: 'Pacific/Kiritimati' }))).toBe(true);
    expect(m(r, cond('due', 'is', '2026-03-10'), ctx({ timezone: 'Pacific/Pago_Pago' }))).toBe(true);
  });

  it('invalid timezone falls back to Africa/Lagos', () => {
    const late = row({ props: { meet: { start: '2026-03-10T23:30:00Z' } } });
    expect(m(late, cond('meet', 'is', '2026-03-11'), ctx({ timezone: 'Not/AZone' }))).toBe(true);
  });

  it('empty or invalid dates fail comparisons and count as empty', () => {
    const none = row({});
    const bad = row({ props: { due: { start: 'not a date' } } });
    expect(m(none, cond('due', 'before', '2030-01-01'))).toBe(false);
    expect(m(bad, cond('due', 'after', '2000-01-01'))).toBe(false);
    expect(m(none, cond('due', 'is_empty'))).toBe(true);
    expect(m(bad, cond('due', 'is_empty'))).toBe(true);
    expect(m(r, cond('due', 'is_not_empty'))).toBe(true);
  });

  it('unparseable filter value is ignored', () => {
    expect(m(r, cond('due', 'is', 'garbage'))).toBe(true);
  });

  it('relative keywords resolve against ctx.now in the zone', () => {
    // NOW = 2026-03-15 12:00 Lagos
    expect(m(row({ props: { due: '2026-03-15' } }), cond('due', 'is', 'today'))).toBe(true);
    expect(m(row({ props: { due: '2026-03-16' } }), cond('due', 'is', 'tomorrow'))).toBe(true);
    expect(m(row({ props: { due: '2026-03-14' } }), cond('due', 'is', 'yesterday'))).toBe(true);
    expect(m(row({ props: { due: '2026-03-08' } }), cond('due', 'is', 'one_week_ago'))).toBe(true);
    expect(m(row({ props: { due: '2026-03-22' } }), cond('due', 'is', 'one_week_from_now'))).toBe(true);
    expect(m(row({ props: { due: '2026-03-14' } }), cond('due', 'before', 'today'))).toBe(true);
  });

  it('today depends on the zone: 23:30Z on Mar 14 is already Mar 15 in Lagos', () => {
    const c = ctx({ now: new Date('2026-03-14T23:30:00Z') });
    expect(resolveFilterDay('today', c)).toBe('2026-03-15');
    expect(resolveFilterDay('today', { ...c, timezone: 'UTC' })).toBe('2026-03-14');
  });

  it('created_time / last_edited_time use row timestamps', () => {
    const r2 = row({ createdAt: '2026-02-28T23:15:00.000Z', lastEditedAt: '2026-03-01T09:00:00.000Z' });
    expect(m(r2, cond('created', 'is', '2026-03-01'))).toBe(true);
    expect(m(r2, cond('edited', 'on_or_after', '2026-03-01'))).toBe(true);
    expect(m(r2, cond('edited', 'before', '2026-03-01'))).toBe(false);
  });
});

describe('within_past_days / within_next_days', () => {
  // NOW = 2026-03-15 (Lagos)
  const on = (d: string) => row({ props: { due: d } });

  it('past 7 days includes today and 7 days ago, excludes 8 days ago and tomorrow', () => {
    expect(m(on('2026-03-15'), cond('due', 'within_past_days', 7))).toBe(true);
    expect(m(on('2026-03-08'), cond('due', 'within_past_days', 7))).toBe(true);
    expect(m(on('2026-03-07'), cond('due', 'within_past_days', 7))).toBe(false);
    expect(m(on('2026-03-16'), cond('due', 'within_past_days', 7))).toBe(false);
  });

  it('next 7 days includes today and +7, excludes +8 and yesterday', () => {
    expect(m(on('2026-03-15'), cond('due', 'within_next_days', 7))).toBe(true);
    expect(m(on('2026-03-22'), cond('due', 'within_next_days', 7))).toBe(true);
    expect(m(on('2026-03-23'), cond('due', 'within_next_days', 7))).toBe(false);
    expect(m(on('2026-03-14'), cond('due', 'within_next_days', 7))).toBe(false);
  });

  it('N = 0 means today only', () => {
    expect(m(on('2026-03-15'), cond('due', 'within_past_days', 0))).toBe(true);
    expect(m(on('2026-03-14'), cond('due', 'within_past_days', 0))).toBe(false);
  });

  it('crosses month boundaries', () => {
    const c = ctx({ now: new Date('2026-03-02T10:00:00Z') });
    expect(m(on('2026-02-27'), cond('due', 'within_past_days', 3), c)).toBe(true);
    expect(m(on('2026-02-26'), cond('due', 'within_past_days', 3), c)).toBe(false);
  });

  it('uses the zone for both "today" and the row value', () => {
    const c = ctx({ now: new Date('2026-03-14T23:30:00Z') }); // Mar 15 in Lagos
    const r = row({ props: { meet: { start: '2026-03-07T23:30:00Z' } } }); // Mar 8 in Lagos
    expect(m(r, cond('meet', 'within_past_days', 7), c)).toBe(true);
    expect(m(r, cond('meet', 'within_past_days', 7), { ...c, timezone: 'UTC' })).toBe(true);
    const r2 = row({ props: { meet: { start: '2026-03-07T22:00:00Z' } } }); // Mar 7 23:00 Lagos
    expect(m(r2, cond('meet', 'within_past_days', 7), c)).toBe(false);
  });

  it('numeric string, fractional and invalid N', () => {
    expect(m(on('2026-03-12'), cond('due', 'within_past_days', '3'))).toBe(true);
    expect(m(on('2026-03-12'), cond('due', 'within_past_days', 3.9))).toBe(true);
    expect(m(on('2026-01-01'), cond('due', 'within_past_days', -1))).toBe(true); // ignored
    expect(m(on('2026-01-01'), cond('due', 'within_past_days', 'x'))).toBe(true); // ignored
  });

  it('empty date does not match', () => {
    expect(m(row({}), cond('due', 'within_next_days', 30))).toBe(false);
  });
});

describe('checkbox, files, relation, other', () => {
  it('is_checked / is_not_checked', () => {
    expect(m(row({ props: { done: true } }), cond('done', 'is_checked'))).toBe(true);
    expect(m(row({ props: { done: false } }), cond('done', 'is_checked'))).toBe(false);
    expect(m(row({ props: {} }), cond('done', 'is_not_checked'))).toBe(true);
    expect(m(row({ props: { done: true } }), cond('done', 'is_not_checked'))).toBe(false);
  });

  it('files is_empty / is_not_empty', () => {
    const f = row({ props: { files: [{ name: 'a.pdf', url: 'https://x/a.pdf' }] } });
    expect(m(f, cond('files', 'is_not_empty'))).toBe(true);
    expect(m(f, cond('files', 'is_empty'))).toBe(false);
    expect(m(row({ props: { files: [] } }), cond('files', 'is_empty'))).toBe(true);
  });

  it('relation contains page id', () => {
    const r = row({ props: { rel: ['page1', 'page2'] } });
    expect(m(r, cond('rel', 'contains', 'page2'))).toBe(true);
    expect(m(r, cond('rel', 'does_not_contain', 'page2'))).toBe(false);
  });

  it('formula only supports emptiness', () => {
    expect(operatorsFor(P.formula)).toEqual(['is_empty', 'is_not_empty']);
    expect(m(row({}), cond('f', 'is_empty'))).toBe(true);
  });
});

describe('nested groups', () => {
  const rows = [
    row({ id: 'a', title: 'Alpha', props: { amount: 5, priority: 'p_high', done: true } }),
    row({ id: 'b', title: 'Beta', props: { amount: 15, priority: 'p_low', done: false } }),
    row({ id: 'c', title: 'Gamma', props: { amount: 25, priority: 'p_high', done: false } }),
    row({ id: 'd', title: 'Delta', props: { priority: 'p_med', done: true } }),
  ];
  const run = (f: FilterGroup) => ids(filterRows(rows, f, schema, ctx()));

  it('AND of conditions', () => {
    expect(run(and(cond('priority', 'is', 'p_high'), cond('amount', 'gt', 10)))).toEqual(['c']);
  });

  it('OR of conditions', () => {
    expect(run(or(cond('priority', 'is', 'p_low'), cond('done', 'is_checked')))).toEqual(['a', 'b', 'd']);
  });

  it('AND containing an OR', () => {
    const f = and(cond('done', 'is_not_checked'), or(cond('title', 'starts_with', 'g'), cond('amount', 'lt', 20)));
    expect(run(f)).toEqual(['b', 'c']);
  });

  it('OR containing ANDs', () => {
    const f = or(and(cond('priority', 'is', 'p_high'), cond('done', 'is_checked')), and(cond('priority', 'is', 'p_med'), cond('amount', 'is_empty')));
    expect(run(f)).toEqual(['a', 'd']);
  });

  it('depth-3 nesting evaluates', () => {
    const f = and(or(and(cond('amount', 'gte', 15), cond('amount', 'lte', 25)), cond('title', 'is', 'delta')));
    expect(run(f)).toEqual(['b', 'c', 'd']);
  });

  it('deeper-than-allowed trees still evaluate', () => {
    const f = and(and(and(and(cond('title', 'is', 'alpha')))));
    expect(run(f)).toEqual(['a']);
  });

  it('nested empty group is ignored', () => {
    expect(run(and(cond('title', 'is', 'beta'), or()))).toEqual(['b']);
    expect(run(or(cond('title', 'is', 'beta'), and()))).toEqual(['b']);
  });

  it('filterRows with null filter returns a copy', () => {
    const out = filterRows(rows, null, schema, ctx());
    expect(out).toEqual(rows);
    expect(out).not.toBe(rows);
  });
});

describe('validateFilter / filterDepth', () => {
  it('valid tree has no errors', () => {
    expect(validateFilter(and(cond('title', 'is', 'x'), or(cond('amount', 'gt', 1))), schema)).toEqual([]);
  });

  it('depth 3 is allowed, depth 4 is reported once', () => {
    expect(validateFilter(and(or(and(cond('title', 'is', 'x')))))).toEqual([]);
    const errs = validateFilter(and(or(and(or(cond('title', 'is', 'x')), or()))));
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatch(/at most 3/);
  });

  it('filterDepth', () => {
    expect(filterDepth(null)).toBe(0);
    expect(filterDepth(and())).toBe(1);
    expect(filterDepth(and(cond('title', 'is', 'x'), or(and())))).toBe(3);
  });

  it('reports unknown properties and wrong operators with a schema', () => {
    const errs = validateFilter(and(cond('ghost', 'is', 'x'), cond('amount', 'contains', 'x')), schema);
    expect(errs).toHaveLength(2);
    expect(errs[1]).toMatch(/Amount/);
  });

  it('without a schema only checks structure', () => {
    expect(validateFilter(and(cond('ghost', 'is', 'x')))).toEqual([]);
  });

  it('incomplete values are not errors', () => {
    expect(validateFilter(and(cond('title', 'is')), schema)).toEqual([]);
  });

  it('reports bad conjunction, root and kinds', () => {
    const bad = { kind: 'group', id: 'g', conjunction: 'xor', children: [] } as unknown as FilterGroup;
    expect(validateFilter(bad)[0]).toMatch(/"and" or "or"/);
    expect(validateFilter(cond('title', 'is', 'x') as unknown as FilterGroup)[0]).toMatch(/root/);
    const weird = and({ kind: 'nope' } as unknown as FilterGroup);
    expect(validateFilter(weird)).toHaveLength(1);
  });
});

describe('operatorsFor / operatorNeedsValue', () => {
  it.each([
    [P.title, 'starts_with'],
    [P.url, 'contains'],
    [P.number, 'gte'],
    [P.uid, 'lt'],
    [P.select, 'is'],
    [P.status, 'status_group_is'],
    [P.multi, 'contains'],
    [P.person, 'is_me'],
    [P.createdBy, 'is_not_me'],
    [P.date, 'within_next_days'],
    [P.createdTime, 'before'],
    [P.checkbox, 'is_checked'],
    [P.files, 'is_empty'],
  ] as [PropertyDef, string][])('%s supports %s', (prop, op) => {
    expect(operatorsFor(prop)).toContain(op);
  });

  it('checkbox has only checked ops; files only emptiness', () => {
    expect(operatorsFor(P.checkbox)).toEqual(['is_checked', 'is_not_checked']);
    expect(operatorsFor(P.files)).toEqual(['is_empty', 'is_not_empty']);
  });

  it('returns a fresh array each call', () => {
    operatorsFor(P.title).push('eq');
    expect(operatorsFor(P.title)).not.toContain('eq');
  });

  it('operatorNeedsValue', () => {
    for (const op of ['is_empty', 'is_not_empty', 'is_checked', 'is_not_checked', 'is_me', 'is_not_me'] as const) {
      expect(operatorNeedsValue(op)).toBe(false);
    }
    for (const op of ['is', 'contains', 'gt', 'before', 'within_past_days', 'status_group_is'] as const) {
      expect(operatorNeedsValue(op)).toBe(true);
    }
  });
});
