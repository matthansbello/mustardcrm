import { describe, expect, it } from 'vitest';
import { addMonths, hiddenCounts, layoutWeek, monthWeeks, startOfWeek, visibleDays, weekOf, weekRangeLabel } from '../calendar';
import { addDays, editSpan, shiftDateString, spanOf, toDateValue, weekday, withDay } from '../dates';

const LAGOS = 'Africa/Lagos';
const LONDON = 'Europe/London';

describe('day arithmetic', () => {
  it('adds days across months and years', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
  });
  it('knows weekdays', () => {
    expect(weekday('2026-01-01')).toBe(4); // Thursday
    expect(weekday('2026-01-04')).toBe(0); // Sunday
  });
});

describe('shiftDateString', () => {
  it('shifts plain dates', () => {
    expect(shiftDateString('2026-03-30', 3, LAGOS)).toBe('2026-04-02');
  });
  it('shifts wall-clock date-times textually', () => {
    expect(shiftDateString('2026-03-30T14:30', -1, LAGOS)).toBe('2026-03-29T14:30');
  });
  it('keeps the time of day of an instant in the zone', () => {
    // 10:00 in Lagos (UTC+1) = 09:00Z
    expect(shiftDateString('2026-05-10T09:00:00.000Z', 2, LAGOS)).toBe('2026-05-12T09:00:00.000Z');
  });
  it('keeps the wall-clock time across a DST change', () => {
    // 09:00 GMT on 28 Mar 2026 → 09:00 BST on 30 Mar (= 08:00Z)
    expect(shiftDateString('2026-03-28T09:00:00.000Z', 2, LONDON)).toBe('2026-03-30T08:00:00.000Z');
  });
  it('returns unparseable values unchanged', () => {
    expect(shiftDateString('nope', 2, LAGOS)).toBe('nope');
  });
  it('withDay moves to a given day', () => {
    expect(withDay('2026-05-10T09:00:00.000Z', '2026-05-01', LAGOS)).toBe('2026-05-01T09:00:00.000Z');
  });
});

describe('spanOf', () => {
  it('reads a range from one property', () => {
    expect(spanOf({ start: '2026-01-05', end: '2026-01-07' }, LAGOS)).toEqual({ start: '2026-01-05', end: '2026-01-07', startDay: '2026-01-05', endDay: '2026-01-07' });
  });
  it('reads the end from a separate property', () => {
    expect(spanOf({ start: '2026-01-05' }, LAGOS, { start: '2026-01-09' })?.endDay).toBe('2026-01-09');
  });
  it('never ends before it starts', () => {
    expect(spanOf({ start: '2026-01-05', end: '2026-01-01' }, LAGOS)?.endDay).toBe('2026-01-05');
  });
  it('is null without a start', () => {
    expect(spanOf(null, LAGOS)).toBeNull();
    expect(spanOf({ start: '' }, LAGOS)).toBeNull();
  });
  it('maps instants to the zone’s day', () => {
    expect(spanOf({ start: '2026-01-05T23:30:00Z' }, LAGOS)?.startDay).toBe('2026-01-06');
  });
});

describe('editSpan', () => {
  const span = { start: '2026-01-05', end: '2026-01-07' };
  it('moves keeping the length', () => {
    expect(editSpan(span, { kind: 'move', deltaDays: 3 }, LAGOS)).toEqual({ start: '2026-01-08', end: '2026-01-10' });
  });
  it('moves single dates', () => {
    expect(editSpan({ start: '2026-01-05T10:00', end: null }, { kind: 'move', deltaDays: -5 }, LAGOS)).toEqual({ start: '2025-12-31T10:00', end: null });
  });
  it('resizes the end', () => {
    expect(editSpan(span, { kind: 'resize-end', toDay: '2026-01-12' }, LAGOS)).toEqual({ start: '2026-01-05', end: '2026-01-12' });
  });
  it('adds an end to a single date', () => {
    expect(editSpan({ start: '2026-01-05T09:00', end: null }, { kind: 'resize-end', toDay: '2026-01-06' }, LAGOS)).toEqual({ start: '2026-01-05T09:00', end: '2026-01-06T09:00' });
  });
  it('collapses to a single day instead of inverting', () => {
    expect(editSpan(span, { kind: 'resize-end', toDay: '2026-01-01' }, LAGOS)).toEqual({ start: '2026-01-05', end: null });
  });
  it('resizes the start', () => {
    expect(editSpan(span, { kind: 'resize-start', toDay: '2026-01-02' }, LAGOS)).toEqual({ start: '2026-01-02', end: '2026-01-07' });
    expect(editSpan(span, { kind: 'resize-start', toDay: '2026-01-20' }, LAGOS)).toEqual({ start: '2026-01-07', end: null });
  });
  it('turns a single date into a range when the start moves earlier', () => {
    expect(editSpan({ start: '2026-01-05', end: null }, { kind: 'resize-start', toDay: '2026-01-03' }, LAGOS)).toEqual({ start: '2026-01-03', end: '2026-01-05' });
  });
  it('toDateValue keeps the reminder', () => {
    expect(toDateValue({ start: 'x', end: null, reminder: { minutesBefore: 10 } }, { start: '2026-01-01', end: null })).toEqual({
      start: '2026-01-01',
      end: null,
      reminder: { minutesBefore: 10 },
    });
  });
});

describe('calendar grids', () => {
  it('starts weeks on Monday', () => {
    expect(startOfWeek('2026-01-04')).toBe('2025-12-29');
    expect(weekOf('2026-01-07')[0]).toBe('2026-01-05');
  });
  it('builds full weeks covering a month', () => {
    const weeks = monthWeeks(2026, 2);
    expect(weeks[0][0]).toBe('2026-01-26');
    expect(weeks.at(-1)!.at(-1)).toBe('2026-03-01');
    expect(weeks.every((w) => w.length === 7)).toBe(true);
  });
  it('hides weekends', () => {
    expect(visibleDays(weekOf('2026-01-07'), false)).toEqual(['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09']);
  });
  it('adds months across years', () => {
    expect(addMonths(2026, 1, -1)).toEqual({ year: 2025, month: 12 });
    expect(addMonths(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
  });
  it('labels week ranges', () => {
    expect(weekRangeLabel(weekOf('2026-01-07'))).toBe('5 – 11 Jan 2026');
    expect(weekRangeLabel(weekOf('2026-01-01'))).toBe('29 Dec 2025 – 4 Jan 2026');
  });
});

describe('layoutWeek', () => {
  const days = weekOf('2026-01-07');
  it('packs overlapping items into lanes', () => {
    const { segments, laneCount } = layoutWeek(days, [
      { id: 'a', startDay: '2026-01-05', endDay: '2026-01-07' },
      { id: 'b', startDay: '2026-01-06', endDay: '2026-01-06' },
      { id: 'c', startDay: '2026-01-08', endDay: '2026-01-08' },
    ]);
    expect(laneCount).toBe(2);
    expect(segments.find((s) => s.id === 'a')).toMatchObject({ startCol: 0, endCol: 2, lane: 0 });
    expect(segments.find((s) => s.id === 'b')).toMatchObject({ lane: 1 });
    expect(segments.find((s) => s.id === 'c')).toMatchObject({ lane: 0 });
  });
  it('marks segments that continue across weeks', () => {
    const { segments } = layoutWeek(days, [{ id: 'a', startDay: '2026-01-01', endDay: '2026-01-20' }]);
    expect(segments[0]).toMatchObject({ startCol: 0, endCol: 6, continuesBefore: true, continuesAfter: true });
  });
  it('clips to visible days when weekends are hidden', () => {
    const weekdays = visibleDays(days, false);
    const { segments } = layoutWeek(weekdays, [
      { id: 'sat', startDay: '2026-01-10', endDay: '2026-01-11' },
      { id: 'fri-sun', startDay: '2026-01-09', endDay: '2026-01-11' },
    ]);
    expect(segments.map((s) => s.id)).toEqual(['fri-sun']);
    expect(segments[0]).toMatchObject({ startCol: 4, endCol: 4, continuesAfter: true });
  });
  it('counts hidden lanes per column', () => {
    const items = ['a', 'b', 'c', 'd'].map((id) => ({ id, startDay: '2026-01-06', endDay: '2026-01-06' }));
    const { segments } = layoutWeek(days, items);
    expect(hiddenCounts(segments, 7, 3)).toEqual([0, 1, 0, 0, 0, 0, 0]);
  });
});
