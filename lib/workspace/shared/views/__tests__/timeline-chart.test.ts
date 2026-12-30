import { describe, expect, it } from 'vitest';
import { makeContext } from '../../query/context';
import type { ChartViewConfig, PropertyDef, RowRecord } from '../../types';
import { aggregate, arcPath, bucketKey, buildChartData, donutSlices, EMPTY_KEY, niceTicks, OTHER_KEY, stackTotals } from '../chart';
import { arrowPath, barRect, dayAtOffset, dependencyEdges, dragDays, timelineHeader, timelineRange } from '../timeline';

describe('timeline geometry', () => {
  it('pads and aligns the range, always including today', () => {
    const r = timelineRange([{ startDay: '2026-03-10', endDay: '2026-03-20' }], '2026-03-01', 'week');
    expect(r.start <= '2026-02-08').toBe(true);
    expect(new Date(r.start).getUTCDay()).toBe(1); // a Monday
    expect(r.end >= '2026-04-10').toBe(true);
  });
  it('aligns month and quarter ranges to period starts', () => {
    expect(timelineRange([], '2026-05-15', 'month').start.endsWith('-01')).toBe(true);
    expect(['01', '04', '07', '10']).toContain(timelineRange([], '2026-05-15', 'quarter').start.slice(5, 7));
  });
  it('places bars inclusively', () => {
    expect(barRect('2026-01-03', '2026-01-05', '2026-01-01', 10)).toEqual({ left: 20, width: 30 });
    expect(barRect('2026-01-01', '2026-01-01', '2026-01-01', 10)).toEqual({ left: 0, width: 10 });
  });
  it('maps offsets and drags to days', () => {
    expect(dayAtOffset(25, '2026-01-01', 10)).toBe('2026-01-03');
    expect(dragDays(14, 10)).toBe(1);
    expect(dragDays(-16, 10)).toBe(-2);
    expect(dragDays(2, 10)).toBe(0);
  });
  it('builds header rows covering the range', () => {
    const { major, minor } = timelineHeader('2026-01-26', '2026-03-08', 'week', 10);
    expect(major.map((c) => c.label)).toEqual(['Jan 2026', 'Feb 2026', 'Mar 2026']);
    expect(major[0]).toMatchObject({ left: 0, width: 60 });
    expect(minor[0]).toMatchObject({ label: '26 Jan', left: 0, width: 70 });
    const total = minor.reduce((s, c) => s + c.width, 0);
    expect(total).toBe(42 * 10);
  });
  it('labels quarters', () => {
    expect(timelineHeader('2026-01-01', '2026-12-31', 'quarter', 1).minor.map((c) => c.label)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
  });
  it('lists dependency edges between drawn rows only', () => {
    const edges = dependencyEdges(
      [
        { id: 'b', blockedBy: ['a', 'x', 'b'] },
        { id: 'c', blockedBy: ['b', 'b'] },
      ],
      new Set(['a', 'b', 'c'])
    );
    expect(edges).toEqual([
      { from: 'a', to: 'b' },
      { from: 'b', to: 'c' },
    ]);
  });
  it('routes arrows forwards and around', () => {
    expect(arrowPath(0, 10, 100, 40)).toBe('M0,10 H50 V40 H100');
    expect(arrowPath(100, 10, 50, 40)).toBe('M100,10 H110 V25 H40 V40 H50');
  });
});

const opt = (id: string, name: string, color: 'red' | 'blue' | 'green' = 'blue') => ({ id, name, color });
const status: PropertyDef = { id: 'status', name: 'Status', type: 'status', groups: { todo: [opt('todo', 'To do', 'red')], inProgress: [opt('doing', 'Doing')], complete: [opt('done', 'Done', 'green')] } };
const tags: PropertyDef = { id: 'tags', name: 'Tags', type: 'multi_select', options: Array.from({ length: 10 }, (_, i) => opt(`t${i}`, `Tag ${i}`)) };
const amount: PropertyDef = { id: 'amount', name: 'Amount', type: 'number', format: 'number' };
const due: PropertyDef = { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' };
const done: PropertyDef = { id: 'done', name: 'Done', type: 'checkbox' };
const schema = { status, tags, amount, due, done };
const ctx = makeContext({ timezone: 'Africa/Lagos' });
let n = 0;
const row = (props: RowRecord['properties']): RowRecord => ({ id: `r${n++}`, title: '', properties: props, createdAt: '2026-01-01T00:00:00Z', createdBy: 'u', lastEditedAt: '2026-01-01T00:00:00Z', lastEditedBy: 'u', sortKey: 'a0' });
const cfg = (c: Partial<ChartViewConfig>): ChartViewConfig => ({ chartType: 'bar', xPropertyId: 'status', yAggregation: 'count', ...c });

describe('chart data', () => {
  const rows = [row({ status: 'todo', amount: 10, done: true }), row({ status: 'todo', amount: 30 }), row({ status: 'done', amount: 5, done: true }), row({ amount: 7 })];

  it('counts rows per option, in option order, with an empty bucket last', () => {
    const d = buildChartData(rows, schema, cfg({}), ctx)!;
    expect(d.categories.map((c) => c.key)).toEqual(['todo', 'doing', 'done', EMPTY_KEY]);
    expect(d.categories[3].label).toBe('No Status');
    expect(d.values).toEqual([[2, 0, 1, 1]]);
    expect(d.rowCount).toBe(4);
    expect(d.measureLabel).toBe('Count');
  });
  it('aggregates a number property', () => {
    expect(buildChartData(rows, schema, cfg({ yAggregation: 'sum', yPropertyId: 'amount' }), ctx)!.values[0]).toEqual([40, 0, 5, 7]);
    const avg = buildChartData(rows, schema, cfg({ yAggregation: 'avg', yPropertyId: 'amount' }), ctx)!;
    expect(avg.values[0]).toEqual([20, null, 5, 7]);
    expect(avg.measureLabel).toBe('Average of Amount');
  });
  it('splits into series by a group property', () => {
    const d = buildChartData(rows, schema, cfg({ groupPropertyId: 'done' }), ctx)!;
    expect(d.series.map((s) => s.key)).toEqual(['checked', 'unchecked']);
    expect(d.values).toEqual([
      [1, 0, 1, 0],
      [1, 0, 0, 1],
    ]);
    expect(stackTotals(d.values)).toEqual([2, 0, 1, 1]);
  });
  it('donuts ignore the group and fold slices past eight into Other', () => {
    const many = Array.from({ length: 10 }, (_, i) => row({ tags: [`t${i}`] }));
    const d = buildChartData(many, schema, cfg({ chartType: 'donut', xPropertyId: 'tags', groupPropertyId: 'done' }), ctx)!;
    expect(d.series).toHaveLength(1);
    expect(d.categories).toHaveLength(8);
    expect(d.categories.at(-1)!.key).toBe(OTHER_KEY);
    expect(d.values[0].at(-1)).toBe(3);
  });
  it('buckets dates and fills gaps', () => {
    const d = buildChartData([row({ due: { start: '2026-01-15' } }), row({ due: { start: '2026-03-02' } })], schema, cfg({ xPropertyId: 'due', dateBucket: 'month' }), ctx)!;
    expect(d.categories.map((c) => c.label)).toEqual(['Jan 2026', 'Feb 2026', 'Mar 2026']);
    expect(d.values[0]).toEqual([1, 0, 1]);
  });
  it('bucket keys', () => {
    expect(bucketKey('2026-05-14', 'week')).toBe('2026-05-11');
    expect(bucketKey('2026-05-14', 'quarter')).toBe('2026-Q2');
    expect(bucketKey('2026-05-14', 'year')).toBe('2026');
  });
  it('returns null for a missing x property', () => {
    expect(buildChartData(rows, schema, cfg({ xPropertyId: 'gone' }), ctx)).toBeNull();
  });
  it('handles no rows', () => {
    const d = buildChartData([], schema, cfg({}), ctx)!;
    expect(d.rowCount).toBe(0);
    expect(d.values[0]).toEqual([0, 0, 0]);
  });
});

describe('chart helpers', () => {
  it('aggregates', () => {
    expect(aggregate([3, 1, 2], 'median', 3)).toBe(2);
    expect(aggregate([4, 1, 2, 3], 'median', 4)).toBe(2.5);
    expect(aggregate([], 'max', 0)).toBeNull();
    expect(aggregate([], 'sum', 2)).toBe(0);
  });
  it('makes nice ticks', () => {
    expect(niceTicks(0, 7)).toEqual([0, 2, 4, 6, 8]);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
    expect(niceTicks(-3, 10).at(0)).toBeLessThanOrEqual(-3);
    expect(niceTicks(0, 95).at(-1)).toBeGreaterThanOrEqual(95);
  });
  it('slices a donut', () => {
    const s = donutSlices([1, null, 3, 0]);
    expect(s.map((x) => x.index)).toEqual([0, 2]);
    expect(s[1].endAngle).toBeCloseTo(Math.PI * 2);
    expect(donutSlices([0, null])).toEqual([]);
    expect(arcPath(50, 50, 40, 20, 0, Math.PI * 2)).toContain('A40,40');
  });
});
