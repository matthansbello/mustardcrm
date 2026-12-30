import { describe, expect, it } from 'vitest';
import { nextCronRun, nextCronRuns, nextDailyRun, parseCron, validateCron } from '../cron';

const at = (iso: string) => new Date(iso);

describe('cron', () => {
  it('parses lists, ranges, steps and names', () => {
    const spec = parseCron('*/15 9-17 1,15 JAN-MAR MON-FRI');
    expect([...spec.minutes]).toEqual([0, 15, 30, 45]);
    expect([...spec.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...spec.daysOfMonth]).toEqual([1, 15]);
    expect([...spec.months]).toEqual([1, 2, 3]);
    expect([...spec.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
  });

  it('rejects bad expressions with readable messages', () => {
    expect(validateCron('* * * *')).toMatch(/5 fields/);
    expect(validateCron('60 * * * *')).toMatch(/out of range/);
    expect(validateCron('*/0 * * * *')).toMatch(/step/);
    expect(validateCron('0 9 * * 1-5')).toBeNull();
  });

  it('computes the next run in Africa/Lagos (UTC+1)', () => {
    // 2026-03-10 is a Tuesday. 07:00Z = 08:00 Lagos.
    expect(nextCronRun('0 9 * * *', 'Africa/Lagos', at('2026-03-10T07:00:00Z'))?.toISOString()).toBe('2026-03-10T08:00:00.000Z');
    expect(nextCronRun('0 9 * * *', 'Africa/Lagos', at('2026-03-10T08:00:00Z'))?.toISOString()).toBe('2026-03-11T08:00:00.000Z');
    // Weekdays only: Friday evening → Monday.
    expect(nextCronRun('30 8 * * 1-5', 'Africa/Lagos', at('2026-03-13T18:00:00Z'))?.toISOString()).toBe('2026-03-16T07:30:00.000Z');
  });

  it('day-of-month OR day-of-week when both are restricted', () => {
    // 1st of the month or any Sunday, from Tue 2026-03-10 → Sun 2026-03-15.
    expect(nextCronRun('0 0 1 * 0', 'UTC', at('2026-03-10T12:00:00Z'))?.toISOString()).toBe('2026-03-15T00:00:00.000Z');
  });

  it('handles DST zones and impossible dates', () => {
    // New York: 9am EDT after the March switch (2026-03-08) is 13:00Z.
    expect(nextCronRun('0 9 * * *', 'America/New_York', at('2026-03-10T00:00:00Z'))?.toISOString()).toBe('2026-03-10T13:00:00.000Z');
    expect(nextCronRun('0 0 31 2 *', 'UTC', at('2026-01-01T00:00:00Z'))).toBeNull();
  });

  it('lists upcoming runs and daily times', () => {
    expect(nextCronRuns('0 */6 * * *', 'UTC', at('2026-03-10T01:00:00Z'), 3).map((d) => d.toISOString())).toEqual([
      '2026-03-10T06:00:00.000Z',
      '2026-03-10T12:00:00.000Z',
      '2026-03-10T18:00:00.000Z',
    ]);
    expect(nextDailyRun('07:45', 'Africa/Lagos', at('2026-03-10T10:00:00Z')).toISOString()).toBe('2026-03-11T06:45:00.000Z');
  });
});
