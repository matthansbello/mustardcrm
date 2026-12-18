import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import {
  calendarDay,
  formatDateForDisplay,
  formatNumber,
  formatPercent,
  getRowValue,
  isEmptyValue,
  makeContext,
  matchesSearch,
  runQuery,
  toInstant,
  valueToText,
} from '../index';
import { P, and, cond, ctx, ids, row, schema } from './fixtures';

describe('getRowValue', () => {
  const r = row({
    title: 'T',
    props: { notes: 'n' },
    createdAt: 'C',
    lastEditedAt: 'E',
    createdBy: 'u1',
    lastEditedBy: 'u2',
    rowNumber: 9,
  });
  it('resolves computed types from the row', () => {
    expect(getRowValue(r, P.title)).toBe('T');
    expect(getRowValue(r, P.createdTime)).toBe('C');
    expect(getRowValue(r, P.editedTime)).toBe('E');
    expect(getRowValue(r, P.createdBy)).toEqual(['u1']);
    expect(getRowValue(r, P.editedBy)).toEqual(['u2']);
    expect(getRowValue(r, P.uid)).toBe(9);
  });
  it('reads stored properties, null when missing', () => {
    expect(getRowValue(r, P.text)).toBe('n');
    expect(getRowValue(r, P.number)).toBeNull();
    expect(getRowValue(row(), P.uid)).toBeNull();
  });
});

describe('isEmptyValue', () => {
  it.each([
    [P.text, null, true],
    [P.text, '  ', true],
    [P.text, 'a', false],
    [P.number, 0, false],
    [P.number, null, true],
    [P.number, Number.NaN, true],
    [P.select, 'p_low', false],
    [P.select, 'deleted', true],
    [P.multi, ['deleted'], true],
    [P.multi, ['t_a'], false],
    [P.person, [], true],
    [P.date, { start: '' }, true],
    [P.date, { start: '2026-01-01' }, false],
    [P.date, '2026-13-45', true],
    [P.files, [], true],
    [P.checkbox, false, false],
    [P.checkbox, null, false],
    [P.formula, null, true],
  ] as [PropertyDef, unknown, boolean][])('%s %j → %s', (prop, value, expected) => {
    expect(isEmptyValue(value, prop)).toBe(expected);
  });
});

describe('valueToText', () => {
  const c = ctx();
  it.each([
    [P.title, 'Hello', 'Hello'],
    [P.number, 1234.5, '1234.5'],
    [P.number, null, ''],
    [P.select, 'p_high', 'High'],
    [P.select, 'deleted', ''],
    [P.status, 's_review', 'In review'],
    [P.multi, ['t_a', 'gone', 't_c'], 'Alpha, Gamma'],
    [P.person, ['u_ada', 'u_unknown'], 'Ada, u_unknown'],
    [P.date, { start: '2026-01-01' }, '2026-01-01'],
    [P.date, { start: '2026-01-01', end: '2026-01-05' }, '2026-01-01 → 2026-01-05'],
    [P.date, null, ''],
    [P.checkbox, true, 'Yes'],
    [P.checkbox, null, 'No'],
    [P.files, [{ name: 'a.pdf', url: 'x' }, { name: '', url: 'https://y' }], 'a.pdf, https://y'],
    [P.uid, 12, 'TASK-12'],
    [P.relation, ['p1', 'p2'], 'p1, p2'],
  ] as [PropertyDef, unknown, string][])('%s %j → %s', (prop, value, expected) => {
    expect(valueToText(value, prop, c)).toBe(expected);
  });

  it('unique_id without prefix and person without ctx', () => {
    expect(valueToText(3, { id: 'x', name: 'ID', type: 'unique_id' }, c)).toBe('3');
    expect(valueToText(['u_ada'], P.person)).toBe('u_ada');
  });
});

describe('formatNumber', () => {
  it('plain number with grouping', () => {
    expect(formatNumber(1234567.891, { format: 'number' })).toBe('1,234,567.891');
    expect(formatNumber(0.1 + 0.2, { format: 'number' })).toBe('0.3');
    expect(formatNumber(-5, { format: 'number' })).toBe('-5');
  });
  it('fixed decimals', () => {
    expect(formatNumber(2, { format: 'number', decimals: 2 })).toBe('2.00');
    expect(formatNumber(2.567, { format: 'number', decimals: 0 })).toBe('3');
  });
  it('percent treats the value as a ratio', () => {
    expect(formatNumber(0.25, { format: 'percent' })).toBe('25%');
    expect(formatNumber(0.12345, { format: 'percent' })).toBe('12.35%');
    expect(formatNumber(0.5, { format: 'percent', decimals: 1 })).toBe('50.0%');
  });
  it('currencies', () => {
    expect(formatNumber(1234.5, { format: 'currency', currency: 'NGN' })).toBe('₦1,234.50');
    expect(formatNumber(1234.5, { format: 'currency' })).toBe('₦1,234.50');
    expect(formatNumber(1234.5, { format: 'currency', currency: 'USD' })).toBe('$1,234.50');
    expect(formatNumber(1234.5, { format: 'currency', currency: 'GBP' })).toBe('£1,234.50');
    expect(formatNumber(1234.5, { format: 'currency', currency: 'EUR' })).toBe('€1,234.50');
    expect(formatNumber(1000000, { format: 'currency', currency: 'NGN', decimals: 0 })).toBe('₦1,000,000');
  });
  it('non-finite → empty string', () => {
    expect(formatNumber(Number.NaN, { format: 'number' })).toBe('');
    expect(formatNumber(Infinity, { format: 'currency' })).toBe('');
  });
  it('formatPercent', () => {
    expect(formatPercent(100 / 3)).toBe('33.3%');
    expect(formatPercent(50)).toBe('50%');
    expect(formatPercent(Number.NaN)).toBe('');
  });
});

describe('dates helpers', () => {
  it('calendarDay', () => {
    expect(calendarDay('2026-03-10T23:30:00Z', 'Africa/Lagos')).toBe('2026-03-11');
    expect(calendarDay('2026-03-10T23:30:00Z', 'UTC')).toBe('2026-03-10');
    expect(calendarDay('2026-12-31T23:00:00Z', 'Africa/Lagos')).toBe('2027-01-01');
    expect(calendarDay('2026-02-30', 'UTC')).toBeNull();
    expect(calendarDay('nope', 'UTC')).toBeNull();
  });
  it('toInstant: a plain date is midnight in the zone', () => {
    expect(toInstant('2026-03-10', 'Africa/Lagos')).toBe(Date.parse('2026-03-09T23:00:00Z'));
    expect(toInstant('2026-03-10T08:00:00', 'Africa/Lagos')).toBe(Date.parse('2026-03-10T07:00:00Z'));
    expect(toInstant('2026-07-01', 'America/New_York')).toBe(Date.parse('2026-07-01T04:00:00Z'));
  });
  it('formatDateForDisplay', () => {
    expect(formatDateForDisplay('2026-03-10', 'Pacific/Kiritimati')).toBe('Mar 10, 2026');
    expect(formatDateForDisplay('2026-03-10T23:30:00Z', 'Africa/Lagos')).toBe('Mar 11, 2026, 12:30 AM');
    expect(formatDateForDisplay('2026-03-10T23:30:00Z', 'Africa/Lagos', false)).toBe('Mar 11, 2026');
    expect(formatDateForDisplay('bad', 'UTC')).toBe('');
  });
  it('makeContext defaults', () => {
    const c = makeContext();
    expect(c.timezone).toBe('Africa/Lagos');
    expect(c.now).toBeInstanceOf(Date);
    expect(c.currentUserId).toBe('');
  });
});

describe('matchesSearch', () => {
  const r = row({
    title: 'Quarterly Plan',
    props: { notes: 'Budget review', priority: 'p_high', tags: ['t_b'], owner: ['u_chidi'], done: false, amount: 4200 },
  });
  it('empty / whitespace query matches', () => {
    expect(matchesSearch(r, '', schema, ctx())).toBe(true);
    expect(matchesSearch(r, '   ', schema, ctx())).toBe(true);
    expect(matchesSearch(r, null, schema, ctx())).toBe(true);
  });
  it('title and text values, case-insensitive', () => {
    expect(matchesSearch(r, 'quarterly', schema, ctx())).toBe(true);
    expect(matchesSearch(r, 'BUDGET', schema, ctx())).toBe(true);
    expect(matchesSearch(r, '  review ', schema, ctx())).toBe(true);
  });
  it('option names, people names and numbers', () => {
    expect(matchesSearch(r, 'high', schema, ctx())).toBe(true);
    expect(matchesSearch(r, 'beta', schema, ctx())).toBe(true);
    expect(matchesSearch(r, 'chidi', schema, ctx())).toBe(true);
    expect(matchesSearch(r, '4200', schema, ctx())).toBe(true);
  });
  it('does not match option ids, checkbox text or timestamps', () => {
    expect(matchesSearch(r, 'p_high', schema, ctx())).toBe(false);
    expect(matchesSearch(r, 'no', schema, ctx())).toBe(false);
    expect(matchesSearch(r, '2026-01-01', schema, ctx())).toBe(false);
  });
  it('no match', () => {
    expect(matchesSearch(r, 'zebra', schema, ctx())).toBe(false);
  });
});

describe('runQuery', () => {
  const rows = [
    row({ id: 'a', title: 'Alpha report', sortKey: 'a3', props: { amount: 30, priority: 'p_high' } }),
    row({ id: 'b', title: 'Beta report', sortKey: 'a1', props: { amount: 10, priority: 'p_low' } }),
    row({ id: 'c', title: 'Gamma memo', sortKey: 'a2', props: { amount: 20, priority: 'p_high' } }),
    row({ id: 'd', title: 'Delta report', sortKey: 'a0', props: { priority: 'p_high' } }),
  ];

  it('search → filter → sort', () => {
    const out = runQuery({
      rows,
      schema,
      search: 'report',
      filter: and(cond('priority', 'is', 'p_high')),
      sorts: [{ propertyId: 'amount', direction: 'desc' }],
      ctx: ctx(),
    });
    expect(ids(out)).toEqual(['a', 'd']);
  });

  it('defaults: manual order', () => {
    expect(ids(runQuery({ rows, schema, ctx: ctx() }))).toEqual(['d', 'b', 'c', 'a']);
  });

  it('returns a new array and leaves input untouched', () => {
    const out = runQuery({ rows, schema, ctx: ctx() });
    expect(out).not.toBe(rows);
    expect(ids(rows)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('5,000 rows with search + filter + sort stays fast', () => {
    const big = Array.from({ length: 5000 }, (_, i) =>
      row({ id: String(i), title: `Task ${i}`, props: { amount: i % 100, priority: i % 2 ? 'p_high' : 'p_low', notes: `note ${i}` } }),
    );
    const t = performance.now();
    const out = runQuery({
      rows: big,
      schema,
      search: 'task',
      filter: and(cond('priority', 'is', 'p_high'), cond('amount', 'gte', 50)),
      sorts: [{ propertyId: 'amount', direction: 'asc' }, { propertyId: 'title', direction: 'desc' }],
      ctx: ctx(),
    });
    expect(out).toHaveLength(1250);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
