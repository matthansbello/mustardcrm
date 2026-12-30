import { describe, expect, it } from 'vitest';
import type { CalendarSyncConfig, Database, Page } from '../../../shared/types';
import { eventHash, eventTimes, eventToDateValue, rowToEvent, sameDateValue, wantsMeet } from '../calendarMapping';

const TZ = 'Africa/Lagos';
const config: CalendarSyncConfig = { enabled: true, ownerUid: 'u1', calendarId: 'primary', direction: 'two_way', addAssigneesAsAttendees: true, meetPropertyId: 'meet' };
const database: Pick<Database, 'properties' | 'propertyOrder'> = {
  properties: {
    title: { id: 'title', name: 'Name', type: 'title' },
    due: { id: 'due', name: 'When', type: 'date', includeTime: true, dateFormat: 'short' },
    st: { id: 'st', name: 'Status', type: 'select', options: [{ id: 'o1', name: 'Planned', color: 'blue' }] },
    meet: { id: 'meet', name: 'Meeting?', type: 'checkbox' },
  },
  propertyOrder: ['title', 'due', 'st', 'meet'],
};
const page = (properties: Record<string, unknown>) =>
  ({ id: 'p1', title: 'Kickoff', properties, createdAt: '', createdBy: '', lastEditedAt: '', lastEditedBy: '', sortKey: 'a' }) as unknown as Page;

describe('eventTimes', () => {
  it('all-day dates use an exclusive end day', () => {
    expect(eventTimes({ start: '2026-01-31' }, TZ)).toEqual({ start: { date: '2026-01-31' }, end: { date: '2026-02-01' } });
    expect(eventTimes({ start: '2026-01-30', end: '2026-02-02' }, TZ)).toEqual({ start: { date: '2026-01-30' }, end: { date: '2026-02-03' } });
  });
  it('timed dates default to one hour and honour wall-clock times in the zone', () => {
    expect(eventTimes({ start: '2026-01-31T10:00' }, TZ)).toEqual({
      start: { dateTime: '2026-01-31T09:00:00Z', timeZone: TZ },
      end: { dateTime: '2026-01-31T10:00:00Z', timeZone: TZ },
    });
    expect(eventTimes({ start: '2026-01-31T10:00:00Z', end: '2026-01-31T12:30:00Z' }, TZ)!.end.dateTime).toBe('2026-01-31T12:30:00Z');
  });
  it('returns null for junk', () => {
    expect(eventTimes({ start: 'whenever' }, TZ)).toBeNull();
  });
});

describe('eventToDateValue', () => {
  it('maps an all-day move back (inclusive end) and keeps the reminder', () => {
    const prev = { start: '2026-01-31', end: null, reminder: { minutesBefore: 60 } };
    expect(eventToDateValue({ start: { date: '2026-02-03' }, end: { date: '2026-02-04' } }, prev, TZ)).toEqual({ start: '2026-02-03', end: null, reminder: { minutesBefore: 60 } });
    expect(eventToDateValue({ start: { date: '2026-02-03' }, end: { date: '2026-02-06' } }, prev, TZ)!.end).toBe('2026-02-05');
  });
  it('keeps the end empty while the event keeps the default hour', () => {
    const prev = { start: '2026-01-31T10:00', end: null };
    expect(eventToDateValue({ start: { dateTime: '2026-02-01T15:00:00+01:00' }, end: { dateTime: '2026-02-01T16:00:00+01:00' } }, prev, TZ)).toEqual({ start: '2026-02-01T14:00:00Z', end: null });
    expect(eventToDateValue({ start: { dateTime: '2026-02-01T15:00:00+01:00' }, end: { dateTime: '2026-02-01T17:00:00+01:00' } }, prev, TZ)!.end).toBe('2026-02-01T16:00:00Z');
  });
});

describe('sameDateValue', () => {
  it('compares instants, not strings', () => {
    expect(sameDateValue({ start: '2026-01-31T10:00' }, { start: '2026-01-31T09:00:00Z', end: null }, TZ)).toBe(true);
    expect(sameDateValue({ start: '2026-01-31' }, { start: '2026-01-31T00:00' }, TZ)).toBe(false);
    expect(sameDateValue({ start: '2026-01-31' }, { start: '2026-02-01' }, TZ)).toBe(false);
    expect(sameDateValue(null, null, TZ)).toBe(true);
  });
});

describe('rowToEvent', () => {
  const input = (properties: Record<string, unknown>) => ({
    page: page(properties),
    database,
    propertyId: 'due',
    config,
    pageUrl: 'https://app/w/org/p/p1',
    attendeeEmails: ['Ada@x.com', 'ada@x.com', 'bo@x.com'],
    timeZone: TZ,
    linkId: 'p1_due',
  });

  it('builds title, back-link, property description, attendees and private link id', () => {
    const body = rowToEvent(input({ due: { start: '2026-01-31' }, st: 'o1' }))!;
    expect(body.summary).toBe('Kickoff');
    expect(body.description).toBe('Open in Mustard Workspace: https://app/w/org/p/p1\n\nStatus: Planned');
    expect(body.attendees).toEqual([{ email: 'ada@x.com' }, { email: 'bo@x.com' }]);
    expect(body.extendedProperties.private).toEqual({ wsLinkId: 'p1_due', wsPageId: 'p1' });
    expect(body.source).toEqual({ title: 'Mustard Workspace', url: 'https://app/w/org/p/p1' });
  });

  it('is null without a date and stable for hashing', () => {
    expect(rowToEvent(input({}))).toBeNull();
    const a = rowToEvent(input({ due: { start: '2026-01-31' } }))!;
    const b = rowToEvent(input({ due: { start: '2026-01-31' } }))!;
    expect(eventHash(a, false)).toBe(eventHash(b, false));
    expect(eventHash(a, false)).not.toBe(eventHash(rowToEvent(input({ due: { start: '2026-02-01' } }))!, false));
  });

  it('only invites when attendees are enabled', () => {
    expect(rowToEvent({ ...input({ due: { start: '2026-01-31' } }), config: { ...config, addAssigneesAsAttendees: false } })!.attendees).toBeUndefined();
  });

  it('wants Meet when the meeting checkbox is ticked', () => {
    expect(wantsMeet(page({ meet: true }), database, config)).toBe(true);
    expect(wantsMeet(page({ meet: false }), database, config)).toBe(false);
    expect(wantsMeet(page({ meet: true }), database, { ...config, meetPropertyId: null })).toBe(false);
  });
});
