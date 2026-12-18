import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import { formulaValueToPropertyText, formulaValueToQueryValue, type FormulaDate, type Schema } from '../index';
import { NOW, env, makeRow, run, schema, wall } from './fixtures';

const NY = 'America/New_York';
const TOKYO = 'Asia/Tokyo';
const LAGOS = 'Africa/Lagos';

/** `formatDate(expr, "YYYY-MM-DD HH:mm")` in a zone. */
function fmt(expr: string, timezone = LAGOS, now: Date = NOW): string {
  return run(`formatDate(${expr}, "YYYY-MM-DD HH:mm")`, { timezone, now }) as string;
}

function day(expr: string, timezone = LAGOS, now: Date = NOW): string {
  return run(`formatDate(${expr}, "YYYY-MM-DD")`, { timezone, now }) as string;
}

describe('now() and today()', () => {
  it('now() is env.now with a time', () => {
    const v = run('now()') as FormulaDate;
    expect(v).toEqual({ type: 'date', start: NOW.getTime(), end: null, time: true });
  });

  it('today() is midnight of the current day in the zone, without time', () => {
    const v = run('today()') as FormulaDate;
    expect(v.time).toBe(false);
    expect(wall(v)).toBe('2026-03-15 00:00');
  });

  it.each([
    // now (UTC)                  zone    expected today
    ['2026-03-15T15:30:00Z', LAGOS, '2026-03-15'],
    ['2026-03-15T15:30:00Z', TOKYO, '2026-03-16'],
    ['2026-03-15T15:30:00Z', NY, '2026-03-15'],
    ['2026-03-15T03:30:00Z', NY, '2026-03-14'],
    ['2026-03-15T03:30:00Z', LAGOS, '2026-03-15'],
    ['2026-03-14T23:00:00Z', LAGOS, '2026-03-15'],
    ['2026-03-14T22:59:59Z', LAGOS, '2026-03-14'],
    ['2026-03-14T15:00:00Z', TOKYO, '2026-03-15'],
    ['2026-03-14T14:59:59Z', TOKYO, '2026-03-14'],
    ['2026-03-08T05:00:00Z', NY, '2026-03-08'],
    ['2026-03-08T04:59:59Z', NY, '2026-03-07'],
    ['2026-11-01T04:00:00Z', NY, '2026-11-01'],
    ['2026-11-01T03:59:59Z', NY, '2026-10-31'],
  ])('today() at %s in %s is %s', (iso, tz, expected) => {
    expect(day('today()', tz, new Date(iso))).toBe(expected);
  });

  it('defaults to Africa/Lagos for an invalid zone', () => {
    expect(day('today()', 'Not/AZone', new Date('2026-03-14T23:30:00Z'))).toBe('2026-03-15');
  });

  it('compares today() with now() and dates', () => {
    expect(run('today() < now()')).toBe(true);
    expect(run('prop("Due") > today()')).toBe(true);
    expect(run('prop("Due") == parseDate("2026-03-20")')).toBe(true);
    expect(run('now() == now()')).toBe(true);
  });
});

describe('date parts', () => {
  it.each([
    ['year(prop("Due"))', 2026],
    ['month(prop("Due"))', 3],
    ['date(prop("Due"))', 20],
    ['day(prop("Due"))', 5],
    ['day(today())', 7],
    ['day(parseDate("2026-03-16"))', 1],
    ['week(prop("Due"))', 12],
    ['week(parseDate("2026-01-01"))', 1],
    ['week(parseDate("2025-12-29"))', 1],
    ['week(parseDate("2027-01-01"))', 53],
    ['week(parseDate("2024-12-30"))', 1],
    ['week(parseDate("2021-01-03"))', 53],
    ['hour(prop("Meeting"))', 15],
    ['minute(prop("Meeting"))', 30],
    ['second(parseDate("2026-01-01T10:20:30"))', 30],
    ['hour(today())', 0],
    ['prop("Due").year()', 2026],
    ['month(parseDate("2026-12-31T23:30:00Z"))', 1],
    ['year(parseDate("2026-12-31T23:30:00Z"))', 2027],
  ])('%s = %j (Lagos)', (src, expected) => {
    expect(run(src)).toBe(expected);
  });

  it.each([
    [NY, 10, 15],
    [TOKYO, 23, 15],
    ['UTC', 14, 15],
    ['Asia/Kolkata', 20, 15],
  ])('hour/date of the meeting in %s', (tz, hour, date) => {
    expect(run('hour(prop("Meeting"))', { timezone: tz })).toBe(hour);
    expect(run('date(prop("Meeting"))', { timezone: tz })).toBe(date);
  });

  it('a plain stored date is the same calendar day in every zone', () => {
    for (const tz of [LAGOS, NY, TOKYO, 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      expect(run('date(prop("Due"))', { timezone: tz }), tz).toBe(20);
      expect(day('prop("Due")', tz)).toBe('2026-03-20');
    }
  });

  it('empty dates give empty parts', () => {
    expect(run('year(empty())')).toBeNull();
    expect(run('week(prop("Due"))', { row: makeRow({}) })).toBeNull();
  });
});

describe('dateAdd / dateSubtract', () => {
  it.each([
    ['dateAdd(parseDate("2026-03-20"), 1, "days")', '2026-03-21 00:00'],
    ['dateAdd(parseDate("2026-03-20"), -1, "days")', '2026-03-19 00:00'],
    ['dateAdd(parseDate("2026-12-31"), 1, "days")', '2027-01-01 00:00'],
    ['dateAdd(parseDate("2026-03-20"), 2, "weeks")', '2026-04-03 00:00'],
    ['dateAdd(parseDate("2026-01-31"), 1, "months")', '2026-02-28 00:00'],
    ['dateAdd(parseDate("2024-01-31"), 1, "months")', '2024-02-29 00:00'],
    ['dateAdd(parseDate("2026-01-31"), 13, "months")', '2027-02-28 00:00'],
    ['dateAdd(parseDate("2026-03-31"), -1, "months")', '2026-02-28 00:00'],
    ['dateAdd(parseDate("2024-02-29"), 1, "years")', '2025-02-28 00:00'],
    ['dateAdd(parseDate("2024-02-29"), 4, "years")', '2028-02-29 00:00'],
    ['dateAdd(parseDate("2026-03-20"), 1, "quarters")', '2026-06-20 00:00'],
    ['dateAdd(parseDate("2026-11-30"), 1, "quarters")', '2027-02-28 00:00'],
    ['dateAdd(parseDate("2026-03-20"), 3, "hours")', '2026-03-20 03:00'],
    ['dateAdd(parseDate("2026-03-20T23:00"), 90, "minutes")', '2026-03-21 00:30'],
    ['dateAdd(parseDate("2026-03-20"), 1.9, "days")', '2026-03-21 00:00'],
    ['dateAdd(parseDate("2026-03-20"), 1.5, "hours")', '2026-03-20 01:30'],
    ['dateAdd(parseDate("2026-03-20"), 30, "seconds")', '2026-03-20 00:00'],
    ['dateSubtract(parseDate("2026-03-01"), 1, "days")', '2026-02-28 00:00'],
    ['dateSubtract(parseDate("2026-03-31"), 1, "months")', '2026-02-28 00:00'],
    ['dateSubtract(parseDate("2026-03-20T10:00"), 2, "hours")', '2026-03-20 08:00'],
    ['prop("Due").dateAdd(1, "day")', '2026-03-21 00:00'],
    ['prop("Due").dateAdd(1, "d")', '2026-03-21 00:00'],
    ['prop("Due").dateAdd(1, "Days")', '2026-03-21 00:00'],
    ['prop("Due").dateAdd(1, "y")', '2027-03-20 00:00'],
  ])('%s → %s', (src, expected) => {
    expect(fmt(src)).toBe(expected);
  });

  it('keeps "no time" for calendar units and adds time for time units', () => {
    expect((run('dateAdd(prop("Due"), 1, "days")') as FormulaDate).time).toBe(false);
    expect((run('dateAdd(prop("Due"), 1, "hours")') as FormulaDate).time).toBe(true);
  });

  it('shifts both ends of a range', () => {
    expect(run('formatDate(dateAdd(prop("Sprint"), 7, "days"), "MMM D")')).toBe('Mar 9 → Mar 20');
  });

  it('propagates empty dates and amounts', () => {
    expect(run('dateAdd(empty(), 1, "days")')).toBeNull();
    expect(run('dateAdd(now(), prop("Blank number"), "days")')).toBeNull();
  });

  it('rejects unknown units built at runtime', () => {
    const r = run.bind(null, 'dateAdd(now(), 1, "fort" + "nights")');
    expect(r).toThrow('unknown unit "fortnights"');
  });

  describe('across DST (America/New_York)', () => {
    it('adding 1 day keeps the wall-clock time over spring-forward (23 hours elapse)', () => {
      expect(fmt('dateAdd(parseDate("2026-03-07T12:00"), 1, "days")', NY)).toBe('2026-03-08 12:00');
      expect(run('dateBetween(dateAdd(parseDate("2026-03-07T12:00"), 1, "days"), parseDate("2026-03-07T12:00"), "hours")', { timezone: NY })).toBe(23);
    });

    it('adding 24 hours over spring-forward moves the wall clock by 25 hours', () => {
      expect(fmt('dateAdd(parseDate("2026-03-07T12:00"), 24, "hours")', NY)).toBe('2026-03-08 13:00');
    });

    it('adding 1 day over fall-back keeps the wall-clock time (25 hours elapse)', () => {
      expect(fmt('dateAdd(parseDate("2026-10-31T18:00"), 1, "days")', NY)).toBe('2026-11-01 18:00');
      expect(run('dateBetween(dateAdd(parseDate("2026-10-31T18:00"), 1, "days"), parseDate("2026-10-31T18:00"), "hours")', { timezone: NY })).toBe(25);
    });

    it('midnight plus a day stays midnight across both transitions', () => {
      expect(fmt('dateAdd(parseDate("2026-03-08"), 1, "days")', NY)).toBe('2026-03-09 00:00');
      expect(fmt('dateAdd(parseDate("2026-11-01"), 1, "days")', NY)).toBe('2026-11-02 00:00');
    });

    it('adding a month across DST keeps the time of day', () => {
      expect(fmt('dateAdd(parseDate("2026-02-15T09:00"), 1, "months")', NY)).toBe('2026-03-15 09:00');
    });

    it('handles a wall time inside the spring-forward gap without failing', () => {
      const v = run('parseDate("2026-03-08T02:30")', { timezone: NY }) as FormulaDate;
      expect(v.type).toBe('date');
      expect(['2026-03-08 01:30', '2026-03-08 03:30']).toContain(wall(v, NY));
    });
  });
});

describe('dateBetween', () => {
  it.each([
    ['dateBetween(parseDate("2026-03-20"), parseDate("2026-03-15"), "days")', 5],
    ['dateBetween(parseDate("2026-03-15"), parseDate("2026-03-20"), "days")', -5],
    ['dateBetween(prop("Due"), today(), "days")', 5],
    ['dateBetween(parseDate("2026-03-29"), parseDate("2026-03-15"), "weeks")', 2],
    ['dateBetween(parseDate("2026-03-28"), parseDate("2026-03-15"), "weeks")', 1],
    ['dateBetween(parseDate("2026-03-15"), parseDate("2026-01-31"), "months")', 1],
    ['dateBetween(parseDate("2026-03-31"), parseDate("2026-01-31"), "months")', 2],
    ['dateBetween(parseDate("2026-02-28"), parseDate("2026-01-31"), "months")', 0],
    ['dateBetween(parseDate("2026-01-31"), parseDate("2026-03-15"), "months")', -1],
    ['dateBetween(parseDate("2026-03-15"), parseDate("2000-03-16"), "years")', 25],
    ['dateBetween(parseDate("2026-03-15"), parseDate("2000-03-15"), "years")', 26],
    ['dateBetween(parseDate("2026-12-31"), parseDate("2026-01-01"), "quarters")', 3],
    ['dateBetween(prop("Meeting"), now(), "hours")', 3],
    ['dateBetween(prop("Meeting"), now(), "minutes")', 210],
    ['dateBetween(now(), prop("Meeting"), "minutes")', -210],
    ['dateBetween(parseDate("2026-03-16T01:00"), parseDate("2026-03-15T23:00"), "days")', 0],
    ['dateBetween(parseDate("2026-03-16T23:00"), parseDate("2026-03-15T01:00"), "days")', 1],
    ['dateBetween(parseDate("2026-01-01T00:00:10Z"), parseDate("2026-01-01T00:00:00Z"), "seconds")', 10],
    ['dateBetween(empty(), now(), "days")', null],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toBe(expected);
  });

  it('counts calendar days in New York across spring-forward (23h day)', () => {
    expect(run('dateBetween(parseDate("2026-03-09"), parseDate("2026-03-08"), "days")', { timezone: NY })).toBe(1);
    expect(run('dateBetween(parseDate("2026-03-09"), parseDate("2026-03-08"), "hours")', { timezone: NY })).toBe(23);
  });

  it('counts calendar days in New York across fall-back (25h day)', () => {
    expect(run('dateBetween(parseDate("2026-11-02"), parseDate("2026-11-01"), "days")', { timezone: NY })).toBe(1);
    expect(run('dateBetween(parseDate("2026-11-02"), parseDate("2026-11-01"), "hours")', { timezone: NY })).toBe(25);
  });

  it('uses the zone for day boundaries of instants', () => {
    // 2026-03-15T14:30Z vs 2026-03-15T16:00Z: same day in Lagos, different days in Tokyo.
    const src = 'dateBetween(parseDate("2026-03-15T16:00:00Z"), parseDate("2026-03-15T14:30:00Z"), "days")';
    expect(run(src, { timezone: LAGOS })).toBe(0);
    expect(run('date(parseDate("2026-03-15T16:00:00Z"))', { timezone: TOKYO })).toBe(16);
    expect(run('date(parseDate("2026-03-15T14:30:00Z"))', { timezone: TOKYO })).toBe(15);
  });
});

describe('ranges', () => {
  it.each([
    ['dateRange(parseDate("2026-01-01"), parseDate("2026-01-10"))', '2026-01-01 → 2026-01-10'],
    ['dateRange(parseDate("2026-01-10"), parseDate("2026-01-01"))', '2026-01-01 → 2026-01-10'],
    ['dateStart(prop("Sprint"))', '2026-03-02'],
    ['dateEnd(prop("Sprint"))', '2026-03-13'],
    ['dateEnd(prop("Due"))', '2026-03-20'],
    ['dateStart(prop("Due"))', '2026-03-20'],
    ['dateRange(parseDate("2026-01-01"), prop("Sprint"))', '2026-01-01 → 2026-03-13'],
    ['dateRange(parseDate("2026-01-01"), parseDate("2026-01-10")).dateEnd()', '2026-01-10'],
  ])('%s → %s', (src, expected) => {
    expect(day(src)).toBe(expected);
  });

  it('dateRange with an empty side returns the other side', () => {
    expect(day('dateRange(empty(), prop("Due"))')).toBe('2026-03-20');
    expect(day('dateRange(prop("Due"), empty())')).toBe('2026-03-20');
  });

  it('a range displays as start → end', () => {
    expect(formulaValueToPropertyText(run('prop("Sprint")'))).toBe('Mar 2, 2026 → Mar 13, 2026');
  });
});

describe('formatDate', () => {
  const D = 'parseDate("2026-01-05T09:05:03")';
  it.each([
    ['YYYY', '2026'],
    ['YY', '26'],
    ['Q', '1'],
    ['MMMM', 'January'],
    ['MMM', 'Jan'],
    ['MM', '01'],
    ['M', '1'],
    ['DDDD', '005'],
    ['DDD', '5'],
    ['DD', '05'],
    ['Do', '5th'],
    ['D', '5'],
    ['dddd', 'Monday'],
    ['ddd', 'Mon'],
    ['dd', 'Mo'],
    ['d', '1'],
    ['E', '1'],
    ['WW', '02'],
    ['W', '2'],
    ['GGGG', '2026'],
    ['HH', '09'],
    ['H', '9'],
    ['hh', '09'],
    ['h', '9'],
    ['mm', '05'],
    ['m', '5'],
    ['ss', '03'],
    ['s', '3'],
    ['SSS', '000'],
    ['A', 'AM'],
    ['a', 'am'],
    ['Z', '+01:00'],
    ['ZZ', '+0100'],
    ['[Week] W', 'Week 2'],
    ['YYYY-MM-DD[T]HH:mm', '2026-01-05T09:05'],
    ['dddd, MMMM Do YYYY', 'Monday, January 5th 2026'],
  ])('token %s → %s', (format, expected) => {
    expect(run(`formatDate(${D}, "${format}")`)).toBe(expected);
  });

  it.each([
    ['1', '1st'],
    ['2', '2nd'],
    ['3', '3rd'],
    ['4', '4th'],
    ['11', '11th'],
    ['12', '12th'],
    ['13', '13th'],
    ['21', '21st'],
    ['22', '22nd'],
    ['23', '23rd'],
    ['31', '31st'],
  ])('ordinal day %s → %s', (d, expected) => {
    expect(run(`formatDate(parseDate("2026-01-${d.padStart(2, '0')}"), "Do")`)).toBe(expected);
  });

  it.each([
    ['00:00', '12 AM'],
    ['11:59', '11 AM'],
    ['12:00', '12 PM'],
    ['13:00', '1 PM'],
    ['23:00', '11 PM'],
  ])('12-hour clock %s → %s', (time, expected) => {
    expect(run(`formatDate(parseDate("2026-01-05T${time}"), "h A")`)).toBe(expected);
  });

  it.each([
    [LAGOS, '+01:00'],
    [TOKYO, '+09:00'],
    ['UTC', '+00:00'],
    ['Asia/Kolkata', '+05:30'],
  ])('offset in %s', (tz, offset) => {
    expect(run('formatDate(parseDate("2026-01-05T00:00:00Z"), "Z")', { timezone: tz })).toBe(offset);
  });

  it('shows the New York offset change across DST', () => {
    expect(run('formatDate(parseDate("2026-01-15T12:00:00Z"), "Z")', { timezone: NY })).toBe('-05:00');
    expect(run('formatDate(parseDate("2026-07-15T12:00:00Z"), "Z")', { timezone: NY })).toBe('-04:00');
  });

  it('formats unix timestamps', () => {
    expect(run('formatDate(parseDate("2026-01-01T00:00:00Z"), "X")')).toBe('1767225600');
    expect(run('formatDate(parseDate("2026-01-01T00:00:00.123Z"), "x")')).toBe('1767225600123');
  });

  it('formats the same instant differently per zone', () => {
    expect(fmt('parseDate("2026-03-15T23:30:00Z")', LAGOS)).toBe('2026-03-16 00:30');
    expect(fmt('parseDate("2026-03-15T23:30:00Z")', NY)).toBe('2026-03-15 19:30');
    expect(fmt('parseDate("2026-03-15T23:30:00Z")', TOKYO)).toBe('2026-03-16 08:30');
  });

  it('without a format uses the standard display', () => {
    expect(run('formatDate(prop("Due"))')).toBe('Mar 20, 2026');
    expect(run('formatDate(prop("Meeting"))')).toBe('Mar 15, 2026, 3:30 PM');
  });

  it('empty date formats as ""', () => {
    expect(run('formatDate(empty(), "YYYY")')).toBe('');
  });
});

describe('parseDate, timestamp, fromTimestamp', () => {
  it.each([
    ['2026-01-31', '2026-01-30T23:00:00.000Z', false],
    ['2026-01-31T14:30', '2026-01-31T13:30:00.000Z', true],
    ['2026-01-31 14:30', '2026-01-31T13:30:00.000Z', true],
    ['2026-01-31T14:30:15', '2026-01-31T13:30:15.000Z', true],
    ['2026-01-31T14:30:00Z', '2026-01-31T14:30:00.000Z', true],
    ['2026-01-31T14:30:00+05:30', '2026-01-31T09:00:00.000Z', true],
    ['2026-01-31T14:30:00.250-0500', '2026-01-31T19:30:00.250Z', true],
    ['  2026-01-31  ', '2026-01-30T23:00:00.000Z', false],
  ])('parseDate("%s") (Lagos)', (input, iso, time) => {
    const v = run(`parseDate("${input}")`) as FormulaDate;
    expect(new Date(v.start).toISOString()).toBe(iso);
    expect(v.time).toBe(time);
  });

  it.each(['2026-02-30', 'garbage', '31/01/2026', '2026-01-31T25:00', '2026-13-01', '', 'Jan 5 2026'])('parseDate("%s") is empty', (input) => {
    expect(run(`parseDate("${input}")`)).toBeNull();
  });

  it('parses a plain date as midnight in the formula zone', () => {
    expect(fmt('parseDate("2026-06-01")', TOKYO)).toBe('2026-06-01 00:00');
    expect(fmt('parseDate("2026-06-01")', NY)).toBe('2026-06-01 00:00');
  });

  it.each([
    ['timestamp(parseDate("2026-01-01T00:00:00Z"))', 1767225600000],
    ['timestamp(fromTimestamp(0))', 0],
    ['timestamp(empty())', null],
    ['fromTimestamp(timestamp(now())) == now()', true],
    ['formatDate(fromTimestamp(0), "YYYY-MM-DD HH:mm")', '1970-01-01 01:00'],
    ['fromTimestamp(1e20)', null],
    ['fromTimestamp(empty())', null],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });
});

describe('date properties', () => {
  it('reads created/edited times as date-times', () => {
    expect(fmt('prop("Created")')).toBe('2026-01-01 11:00');
    expect(fmt('prop("Edited")', NY)).toBe('2026-01-02 05:00');
    expect((run('prop("Created")') as FormulaDate).time).toBe(true);
  });

  it('reads stored date-times with an offset as instants', () => {
    expect(fmt('prop("Meeting")', TOKYO)).toBe('2026-03-15 23:30');
  });

  const tzSchema: Schema = {
    ...schema,
    local: { id: 'local', name: 'Local', type: 'date', includeTime: true, dateFormat: 'short', timezone: TOKYO } as PropertyDef,
  };

  it('reads a local date-time in the property time zone', () => {
    const e = { schema: tzSchema, row: makeRow({ local: { start: '2026-03-20T09:00' } }) };
    expect(run('formatDate(prop("Local"), "YYYY-MM-DD HH:mm")', e)).toBe('2026-03-20 01:00');
  });

  it('keeps a plain date on its calendar day even with a property time zone', () => {
    const e = { schema: tzSchema, row: makeRow({ local: { start: '2026-03-20' } }) };
    expect(run('date(prop("Local"))', e)).toBe(20);
  });

  it('treats unparseable stored dates as empty', () => {
    expect(run('prop("Due")', { row: makeRow({ due: { start: 'not a date' } }) })).toBeNull();
    expect(run('prop("Due")', { row: makeRow({ due: 'garbage' as never }) })).toBeNull();
  });
});

describe('date display and query values', () => {
  it('displays dates like the rest of the app', () => {
    expect(formulaValueToPropertyText(run('prop("Due")'))).toBe('Mar 20, 2026');
    expect(formulaValueToPropertyText(run('prop("Meeting")'))).toBe('Mar 15, 2026, 3:30 PM');
    expect(formulaValueToPropertyText(run('prop("Meeting")'), { timezone: NY })).toBe('Mar 15, 2026, 10:30 AM');
  });

  it('turns dates into sortable strings', () => {
    expect(formulaValueToQueryValue(run('prop("Due")'))).toBe('2026-03-20');
    expect(formulaValueToQueryValue(run('prop("Due")', { timezone: TOKYO }), TOKYO)).toBe('2026-03-20');
    expect(formulaValueToQueryValue(run('prop("Meeting")'))).toBe('2026-03-15T14:30:00.000Z');
  });

  it('concatenates dates as display text', () => {
    expect(run('"Due " + prop("Due")')).toBe('Due Mar 20, 2026');
  });

  it('env.timezone defaults are respected by evaluateFormula', () => {
    expect(env().timezone).toBe(LAGOS);
  });
});
