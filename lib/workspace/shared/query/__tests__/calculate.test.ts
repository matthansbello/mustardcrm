import { describe, expect, it } from 'vitest';
import type { CalculationType, PropertyDef } from '../../types';
import { calculate, calculationsFor } from '../index';
import { P, ctx, row } from './fixtures';

const calc = (rows: ReturnType<typeof row>[], prop: PropertyDef, c: CalculationType) => calculate(rows, prop, c, ctx());

describe('calculate: generic counts', () => {
  const rows = [
    row({ title: 'A', props: { notes: 'x', tags: ['t_a', 't_b'], owner: ['u_ada'], files: [{ name: 'f', url: 'u' }] } }),
    row({ title: 'B', props: { notes: '', tags: ['t_c', 'gone'] } }),
    row({ title: '', props: { tags: [] } }),
  ];

  it('none returns an empty display', () => {
    expect(calc(rows, P.text, 'none')).toEqual({ value: null, display: '' });
  });

  it('count is the row count', () => {
    expect(calc(rows, P.text, 'count')).toEqual({ value: 3, display: '3' });
    expect(calc([], P.text, 'count')).toEqual({ value: 0, display: '0' });
  });

  it('count formats thousands', () => {
    const many = Array.from({ length: 1234 }, () => row());
    expect(calc(many, P.title, 'count').display).toBe('1,234');
  });

  it('count_values counts non-empty, multi-valued types count each known item', () => {
    expect(calc(rows, P.text, 'count_values').value).toBe(1);
    expect(calc(rows, P.title, 'count_values').value).toBe(2);
    expect(calc(rows, P.multi, 'count_values').value).toBe(3);
    expect(calc(rows, P.person, 'count_values').value).toBe(1);
    expect(calc(rows, P.files, 'count_values').value).toBe(1);
  });

  it('count_empty / count_not_empty', () => {
    expect(calc(rows, P.text, 'count_empty').value).toBe(2);
    expect(calc(rows, P.text, 'count_not_empty').value).toBe(1);
    expect(calc(rows, P.multi, 'count_empty').value).toBe(1);
  });

  it('percent_empty / percent_not_empty with 0–1 decimals', () => {
    expect(calc(rows, P.text, 'percent_empty')).toEqual({ value: (2 / 3) * 100, display: '66.7%' });
    expect(calc(rows, P.text, 'percent_not_empty').display).toBe('33.3%');
    expect(calc(rows.slice(0, 2), P.text, 'percent_empty').display).toBe('50%');
    expect(calc(rows.slice(0, 1), P.text, 'percent_not_empty').display).toBe('100%');
  });

  it('percent of zero rows is "—" not NaN', () => {
    expect(calc([], P.text, 'percent_empty')).toEqual({ value: null, display: '—' });
    expect(calc([], P.text, 'percent_not_empty')).toEqual({ value: null, display: '—' });
  });

  it('calculation not valid for the type returns n/a', () => {
    expect(calc(rows, P.text, 'sum')).toEqual({ value: null, display: '' });
    expect(calc(rows, P.checkbox, 'count_empty')).toEqual({ value: null, display: '' });
  });
});

describe('calculate: numbers', () => {
  const rows = [row({ props: { amount: 4 } }), row({ props: { amount: 1 } }), row({ props: { amount: 10 } }), row({ props: {} })];

  it.each([
    ['sum', 15, '15'],
    ['avg', 5, '5'],
    ['min', 1, '1'],
    ['max', 10, '10'],
    ['median', 4, '4'],
    ['range', 9, '9'],
  ] as const)('%s', (c, value, display) => {
    expect(calc(rows, P.number, c)).toEqual({ value, display });
  });

  it('median of an even count averages the middle pair', () => {
    expect(calc(rows.concat(row({ props: { amount: 7 } })), P.number, 'median').value).toBe(5.5);
  });

  it('avg keeps fractions', () => {
    expect(calc([row({ props: { amount: 1 } }), row({ props: { amount: 2 } })], P.number, 'avg')).toEqual({ value: 1.5, display: '1.5' });
  });

  it('formats with the property format (NGN currency)', () => {
    const r = [row({ props: { budget: 1500 } }), row({ props: { budget: 250.5 } })];
    expect(calc(r, P.money, 'sum').display).toBe('₦1,750.50');
    expect(calc(r, P.money, 'max').display).toBe('₦1,500.00');
  });

  it('no values: sum is 0, others are "—"', () => {
    const empty = [row({ props: {} })];
    expect(calc(empty, P.number, 'sum')).toEqual({ value: 0, display: '0' });
    for (const c of ['avg', 'min', 'max', 'median', 'range'] as const) {
      expect(calc(empty, P.number, c)).toEqual({ value: null, display: '—' });
      expect(calc([], P.number, c)).toEqual({ value: null, display: '—' });
    }
  });

  it('negative numbers and empties counted', () => {
    const r = [row({ props: { amount: -5 } }), row({ props: { amount: 5 } }), row({})];
    expect(calc(r, P.number, 'range').value).toBe(10);
    expect(calc(r, P.number, 'count_empty').value).toBe(1);
    expect(calc(r, P.number, 'percent_not_empty').display).toBe('66.7%');
  });

  it('unique_id uses rowNumber', () => {
    const r = [row({ rowNumber: 1 }), row({ rowNumber: 2 }), row({ rowNumber: 4 })];
    expect(calc(r, P.uid, 'max').value).toBe(4);
    expect(calc(r, P.uid, 'avg')).toEqual({ value: 7 / 3, display: '2.33' });
  });
});

describe('calculate: dates', () => {
  const rows = [
    row({ props: { due: '2026-03-10', meet: { start: '2026-03-10T23:30:00Z' } } }),
    row({ props: { due: { start: '2026-01-05', end: '2026-01-09' }, meet: { start: '2026-01-05T08:15:00Z' } } }),
    row({ props: { due: '2026-02-01' } }),
    row({ props: {} }),
  ];

  it('earliest / latest return the stored string and a formatted display', () => {
    expect(calc(rows, P.date, 'earliest')).toEqual({ value: '2026-01-05', display: 'Jan 5, 2026' });
    expect(calc(rows, P.date, 'latest')).toEqual({ value: '2026-03-10', display: 'Mar 10, 2026' });
  });

  it('date-time display is in the context zone', () => {
    expect(calc(rows, P.dateTime, 'latest').display).toBe('Mar 11, 2026, 12:30 AM');
    expect(calc(rows, P.dateTime, 'earliest').display).toBe('Jan 5, 2026, 9:15 AM');
  });

  it('range in calendar days', () => {
    expect(calc(rows, P.date, 'range')).toEqual({ value: 64, display: '64 days' });
    expect(calc(rows.slice(0, 1), P.date, 'range')).toEqual({ value: 0, display: '0 days' });
    expect(calc([row({ props: { due: '2026-01-01' } }), row({ props: { due: '2026-01-02' } })], P.date, 'range').display).toBe('1 day');
  });

  it('range uses calendar days in the zone for date-times', () => {
    // Mar 10 23:30Z = Mar 11 Lagos; Jan 5 → Mar 11 = 65 days
    expect(calc(rows, P.dateTime, 'range').value).toBe(65);
  });

  it('created_time / last_edited_time', () => {
    const r = [row({ createdAt: '2026-01-01T10:00:00Z' }), row({ createdAt: '2026-01-03T10:00:00Z' })];
    expect(calc(r, P.createdTime, 'earliest').value).toBe('2026-01-01T10:00:00Z');
    expect(calc(r, P.createdTime, 'range').value).toBe(2);
  });

  it('no dates: "—"', () => {
    for (const c of ['earliest', 'latest', 'range'] as const) {
      expect(calc([row()], P.date, c)).toEqual({ value: null, display: '—' });
      expect(calc([], P.date, c)).toEqual({ value: null, display: '—' });
    }
  });

  it('count_empty treats missing dates as empty', () => {
    expect(calc(rows, P.date, 'count_empty').value).toBe(1);
  });
});

describe('calculate: checkbox', () => {
  const rows = [row({ props: { done: true } }), row({ props: { done: false } }), row({ props: {} })];
  it('checked / unchecked / percent_checked', () => {
    expect(calc(rows, P.checkbox, 'checked')).toEqual({ value: 1, display: '1' });
    expect(calc(rows, P.checkbox, 'unchecked')).toEqual({ value: 2, display: '2' });
    expect(calc(rows, P.checkbox, 'percent_checked').display).toBe('33.3%');
    expect(calc([], P.checkbox, 'percent_checked')).toEqual({ value: null, display: '—' });
    expect(calc([], P.checkbox, 'checked')).toEqual({ value: 0, display: '0' });
  });
});

describe('calculationsFor', () => {
  it('always starts with none, count', () => {
    for (const p of Object.values(P)) expect(calculationsFor(p as PropertyDef).slice(0, 2)).toEqual(['none', 'count']);
  });
  it('per type', () => {
    expect(calculationsFor(P.number)).toEqual(expect.arrayContaining(['sum', 'avg', 'min', 'max', 'median', 'range']));
    expect(calculationsFor(P.uid)).toContain('median');
    expect(calculationsFor(P.date)).toEqual(expect.arrayContaining(['earliest', 'latest', 'range']));
    expect(calculationsFor(P.date)).not.toContain('sum');
    expect(calculationsFor(P.checkbox)).toEqual(['none', 'count', 'checked', 'unchecked', 'percent_checked']);
    expect(calculationsFor(P.text)).not.toContain('earliest');
    expect(calculationsFor(P.select)).toContain('percent_empty');
  });
});
