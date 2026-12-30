import { describe, expect, it } from 'vitest';
import { deriveComputed, describeRecurrence, dueProperty, nextRecurrence, reminderFireAt, reminderTargets } from '../workItems';
import type { Database, PropertyDef, Recurrence } from '../types';

const props: Record<string, PropertyDef> = {
  t: { id: 't', name: 'Name', type: 'title' },
  start: { id: 'start', name: 'Start', type: 'date', includeTime: false, dateFormat: 'short' },
  due: { id: 'due', name: 'Due date', type: 'date', includeTime: false, dateFormat: 'short' },
  who: { id: 'who', name: 'Assignee', type: 'person', allowMultiple: true },
  rev: { id: 'rev', name: 'Reviewer', type: 'person', allowMultiple: false },
  st: {
    id: 'st',
    name: 'Status',
    type: 'status',
    groups: {
      todo: [{ id: 'todo', name: 'Not started', color: 'gray' }],
      inProgress: [{ id: 'doing', name: 'In progress', color: 'blue' }],
      complete: [{ id: 'done', name: 'Done', color: 'green' }],
    },
  },
};
const database: Pick<Database, 'properties' | 'propertyOrder'> = { properties: props, propertyOrder: ['t', 'start', 'due', 'who', 'rev', 'st'] };

describe('deriveComputed', () => {
  it('prefers a date named like "Due" over the first date', () => {
    expect(dueProperty(database)?.id).toBe('due');
    expect(dueProperty({ properties: { start: props.start }, propertyOrder: ['start'] })?.id).toBe('start');
  });

  it('collects every person, the due date and done-ness', () => {
    const c = deriveComputed(database, { properties: { who: ['b', 'a'], rev: ['a'], due: { start: '2027-01-05' }, st: 'done' } });
    expect(c).toEqual({ assigneeIds: ['a', 'b'], dueAt: '2027-01-05', done: true });
  });

  it('treats a status outside Complete as not done, and uses a Done checkbox when there is no status', () => {
    expect(deriveComputed(database, { properties: { st: 'doing' } }).done).toBe(false);
    const box = { properties: { d: { id: 'd', name: 'Done', type: 'checkbox' } as PropertyDef }, propertyOrder: ['d'] };
    expect(deriveComputed(box, { properties: { d: true } }).done).toBe(true);
  });

  it('gives templates no assignees or due date', () => {
    expect(deriveComputed(database, { properties: { who: ['a'], due: '2027-01-05' }, isTemplate: true })).toMatchObject({ assigneeIds: [], dueAt: null });
  });
});

describe('reminders', () => {
  it('fires at 09:00 local on an all-day date by default, minus the lead time', () => {
    // Lagos is UTC+1 all year.
    expect(new Date(reminderFireAt({ start: '2027-01-05', reminder: { minutesBefore: 0 } }, 'Africa/Lagos')!).toISOString()).toBe('2027-01-05T08:00:00.000Z');
    expect(new Date(reminderFireAt({ start: '2027-01-05', reminder: { minutesBefore: 1440, atTime: '10:30' } }, 'Africa/Lagos')!).toISOString()).toBe('2027-01-04T09:30:00.000Z');
  });

  it('counts back from a date-time', () => {
    expect(new Date(reminderFireAt({ start: '2027-01-05T14:00:00.000Z', reminder: { minutesBefore: 30 } }, 'Africa/Lagos')!).toISOString()).toBe('2027-01-05T13:30:00.000Z');
  });

  it('ignores dates without a reminder, templates and trashed rows', () => {
    expect(reminderFireAt({ start: '2027-01-05' }, 'UTC')).toBeNull();
    const page = { title: 'Ship', properties: { due: { start: '2027-01-05', reminder: { minutesBefore: 0 } } }, deletedAt: null };
    expect(reminderTargets(database, page, 'UTC')).toEqual([{ propertyId: 'due', fireAt: '2027-01-05T09:00:00.000Z', label: 'Due date: Ship' }]);
    expect(reminderTargets(database, { ...page, isTemplate: true }, 'UTC')).toEqual([]);
    expect(reminderTargets(database, { ...page, deletedAt: '2027-01-01' }, 'UTC')).toEqual([]);
  });
});

describe('nextRecurrence', () => {
  const base: Recurrence = { frequency: 'daily', interval: 1, time: '09:00', timezone: 'Africa/Lagos', enabled: true };
  const at = (iso: string) => Date.parse(iso);

  it('daily: later today if the time has not passed, else tomorrow', () => {
    expect(nextRecurrence(base, at('2027-01-05T06:00:00Z'))).toBe('2027-01-05T08:00:00.000Z');
    expect(nextRecurrence(base, at('2027-01-05T08:00:00Z'))).toBe('2027-01-06T08:00:00.000Z');
  });

  it('every 3 days keeps the anchor rhythm', () => {
    const rule = { ...base, interval: 3 };
    expect(nextRecurrence(rule, at('2027-01-06T12:00:00Z'), '2027-01-05')).toBe('2027-01-08T08:00:00.000Z');
  });

  it('weekly on chosen weekdays', () => {
    const rule: Recurrence = { ...base, frequency: 'weekly', weekdays: [1, 3] }; // Mon, Wed
    // 2027-01-05 is a Tuesday.
    expect(nextRecurrence(rule, at('2027-01-05T12:00:00Z'), '2027-01-04')).toBe('2027-01-06T08:00:00.000Z');
    expect(nextRecurrence(rule, at('2027-01-06T12:00:00Z'), '2027-01-04')).toBe('2027-01-11T08:00:00.000Z');
  });

  it('every 2 weeks skips the off week', () => {
    const rule: Recurrence = { ...base, frequency: 'weekly', interval: 2, weekdays: [1] };
    expect(nextRecurrence(rule, at('2027-01-04T12:00:00Z'), '2027-01-04')).toBe('2027-01-18T08:00:00.000Z');
  });

  it('monthly on the 31st falls back to the last day of short months', () => {
    const rule: Recurrence = { ...base, frequency: 'monthly', dayOfMonth: 31 };
    expect(nextRecurrence(rule, at('2027-02-01T00:00:00Z'), '2027-01-31')).toBe('2027-02-28T08:00:00.000Z');
    expect(nextRecurrence(rule, at('2027-01-01T00:00:00Z'), '2027-01-01')).toBe('2027-01-31T08:00:00.000Z');
  });

  it('is null when disabled', () => {
    expect(nextRecurrence({ ...base, enabled: false }, Date.now())).toBeNull();
  });

  it('describes rules', () => {
    expect(describeRecurrence({ ...base, frequency: 'weekly', weekdays: [3, 1] })).toBe('Every week on Mon, Wed at 09:00');
    expect(describeRecurrence({ ...base, frequency: 'monthly', interval: 2, dayOfMonth: 1 })).toBe('Every 2 months on the 1st at 09:00');
  });
});

describe('taskBucket', () => {
  const now = Date.parse('2027-01-05T10:00:00Z'); // Tuesday, Lagos
  it('groups by calendar day in the workspace zone', async () => {
    const { taskBucket } = await import('../workItems');
    expect(taskBucket('2027-01-04', now, 'Africa/Lagos')).toBe('overdue');
    expect(taskBucket('2027-01-05', now, 'Africa/Lagos')).toBe('today');
    expect(taskBucket('2027-01-12', now, 'Africa/Lagos')).toBe('week');
    expect(taskBucket('2027-01-13', now, 'Africa/Lagos')).toBe('later');
    expect(taskBucket(null, now, 'Africa/Lagos')).toBe('none');
  });
});
