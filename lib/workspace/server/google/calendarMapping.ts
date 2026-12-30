/**
 * Row ↔ Google Calendar event mapping (notionprd.md §8.3 "Sync a date property to a
 * calendar"). Pure: no Firestore, no fetch.
 *
 *  - A plain date (`2026-01-31`, or a start → end range) is an all-day event; Google's
 *    all-day `end.date` is exclusive, so one day is added / removed.
 *  - A date-time is a timed event; without an end it lasts one hour, and moving it in
 *    Calendar keeps the row's end empty as long as the event still lasts that default hour.
 */
import { createHash } from 'node:crypto';
import { calendarDay, dayFromIndex, dayIndex, hasTime, toInstant } from '../../shared/query/dates';
import { getRowValue, valueToText, type QueryContext } from '../../shared/query';
import type { CalendarSyncConfig, Database, DateValue, Page, PropertyDef } from '../../shared/types';

export const DEFAULT_EVENT_MINUTES = 60;
const HOUR_MS = DEFAULT_EVENT_MINUTES * 60_000;

export interface EventTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}

export interface GoogleEventBody {
  summary: string;
  description: string;
  start: EventTime;
  end: EventTime;
  attendees?: { email: string }[];
  source?: { title: string; url: string };
  extendedProperties: { private: Record<string, string> };
  conferenceData?: { createRequest: { requestId: string; conferenceSolutionKey: { type: 'hangoutsMeet' } } };
}

/** The subset of a Calendar API event we read. */
export interface GoogleEvent {
  id: string;
  status?: 'confirmed' | 'tentative' | 'cancelled';
  etag?: string;
  summary?: string;
  description?: string;
  htmlLink?: string;
  start?: EventTime;
  end?: EventTime;
  updated?: string;
  hangoutLink?: string;
  attendees?: { email?: string; displayName?: string; responseStatus?: string; self?: boolean }[];
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  extendedProperties?: { private?: Record<string, string> };
  location?: string;
  organizer?: { email?: string; displayName?: string };
}

const isoUtc = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** Google event start/end for a stored DateValue. */
export function eventTimes(value: DateValue, timeZone: string): { start: EventTime; end: EventTime } | null {
  const start = (value.start || '').trim();
  if (!start) return null;
  if (!hasTime(start)) {
    const startDay = calendarDay(start, timeZone);
    if (!startDay) return null;
    let endDay = value.end ? calendarDay(value.end, timeZone) : null;
    if (!endDay || dayIndex(endDay) < dayIndex(startDay)) endDay = startDay;
    return { start: { date: startDay }, end: { date: dayFromIndex(dayIndex(endDay) + 1) } };
  }
  const startMs = toInstant(start, timeZone);
  if (startMs === null) return null;
  let endMs = value.end && hasTime(value.end) ? toInstant(value.end, timeZone) : null;
  if (endMs === null || endMs <= startMs) endMs = startMs + HOUR_MS;
  return { start: { dateTime: isoUtc(startMs), timeZone }, end: { dateTime: isoUtc(endMs), timeZone } };
}

/** Stored DateValue for an event's start/end, keeping the previous value's reminder and end style. */
export function eventToDateValue(event: Pick<GoogleEvent, 'start' | 'end'>, previous: DateValue | null, timeZone: string): DateValue | null {
  const reminder = previous?.reminder ?? null;
  const withReminder = (v: DateValue): DateValue => (reminder ? { ...v, reminder } : v);
  if (event.start?.date) {
    const start = event.start.date;
    const endExclusive = event.end?.date;
    const endInclusive = endExclusive ? dayFromIndex(dayIndex(endExclusive) - 1) : null;
    return withReminder({ start, end: endInclusive && endInclusive > start ? endInclusive : null });
  }
  if (event.start?.dateTime) {
    const startMs = Date.parse(event.start.dateTime);
    if (Number.isNaN(startMs)) return null;
    const endMs = event.end?.dateTime ? Date.parse(event.end.dateTime) : NaN;
    const hadEnd = !!previous?.end && hasTime(previous.end);
    const defaultLength = !Number.isNaN(endMs) && endMs - startMs === HOUR_MS;
    const end = Number.isNaN(endMs) || endMs <= startMs || (!hadEnd && defaultLength) ? null : isoUtc(endMs);
    void timeZone;
    return withReminder({ start: isoUtc(startMs), end });
  }
  return null;
}

/** Same calendar position (instants for times, days for dates)? Reminders are ignored. */
export function sameDateValue(a: DateValue | null | undefined, b: DateValue | null | undefined, timeZone: string): boolean {
  if (!a?.start || !b?.start) return !a?.start && !b?.start;
  const key = (s: string | null | undefined) => {
    if (!s) return '';
    return hasTime(s) ? String(toInstant(s, timeZone)) : calendarDay(s, timeZone) || s;
  };
  if (hasTime(a.start) !== hasTime(b.start)) return false;
  return key(a.start) === key(b.start) && key(a.end) === key(b.end);
}

/** True when the meet property says this row is a meeting (checkbox ticked, or a select/status option that mentions a meeting/call). */
export function wantsMeet(page: Pick<Page, 'properties'>, database: Pick<Database, 'properties'>, config: CalendarSyncConfig): boolean {
  const id = config.meetPropertyId;
  if (!id) return false;
  const prop = database.properties[id];
  const value = page.properties?.[id];
  if (!prop) return false;
  if (prop.type === 'checkbox') return value === true;
  if (prop.type === 'select' || prop.type === 'status' || prop.type === 'multi_select') {
    return /meet|call|meeting|sync|interview/i.test(valueToText(value, prop));
  }
  return false;
}

const SKIP_IN_DESCRIPTION = new Set<PropertyDef['type']>(['title', 'button', 'created_time', 'last_edited_time', 'created_by', 'last_edited_by']);

export interface RowEventInput {
  page: Pick<Page, 'id' | 'title' | 'properties' | 'createdAt' | 'createdBy' | 'lastEditedAt' | 'lastEditedBy' | 'rowNumber' | 'sortKey'>;
  database: Pick<Database, 'properties' | 'propertyOrder'>;
  propertyId: string;
  config: CalendarSyncConfig;
  /** Absolute link to the row. */
  pageUrl: string;
  attendeeEmails: string[];
  timeZone: string;
  linkId: string;
  ctx?: Pick<QueryContext, 'userName' | 'pageTitle'>;
}

/** Event body for a row, or null when the row has no date for the synced property. */
export function rowToEvent(input: RowEventInput): GoogleEventBody | null {
  const value = input.page.properties?.[input.propertyId] as DateValue | null | undefined;
  if (!value || typeof value !== 'object' || !('start' in value)) return null;
  const times = eventTimes(value, input.timeZone);
  if (!times) return null;

  const row = {
    id: input.page.id,
    title: input.page.title,
    properties: input.page.properties || {},
    createdAt: input.page.createdAt,
    createdBy: input.page.createdBy,
    lastEditedAt: input.page.lastEditedAt,
    lastEditedBy: input.page.lastEditedBy,
    rowNumber: input.page.rowNumber,
    sortKey: input.page.sortKey,
  };
  const lines: string[] = [];
  for (const id of input.database.propertyOrder) {
    const prop = input.database.properties[id];
    if (!prop || id === input.propertyId || SKIP_IN_DESCRIPTION.has(prop.type)) continue;
    const text = valueToText(getRowValue(row, prop), prop, input.ctx);
    if (text && text !== 'No') lines.push(`${prop.name}: ${text}`);
  }
  const description = [`Open in Mustard Workspace: ${input.pageUrl}`, ...(lines.length ? ['', ...lines] : [])].join('\n').slice(0, 8000);

  const body: GoogleEventBody = {
    summary: (input.page.title || 'Untitled').slice(0, 1000),
    description,
    start: times.start,
    end: times.end,
    source: { title: 'Mustard Workspace', url: input.pageUrl },
    extendedProperties: { private: { wsLinkId: input.linkId, wsPageId: input.page.id } },
  };
  const emails = [...new Set(input.attendeeEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 100);
  if (input.config.addAssigneesAsAttendees && emails.length) body.attendees = emails.map((email) => ({ email }));
  return body;
}

function digest(v: unknown): string {
  return createHash('sha256').update(JSON.stringify(v)).digest('base64url').slice(0, 32);
}

/** Hash of what we'd send (without the Meet request), to skip no-op updates and echoes. */
export function eventHash(body: GoogleEventBody, meet: boolean): string {
  const { conferenceData: _ignored, ...rest } = body;
  void _ignored;
  return digest({ ...rest, meet });
}

/** Hash of the parts that should notify attendees when they change (time and guest list). */
export function eventTimesHash(body: GoogleEventBody): string {
  return digest({ start: body.start, end: body.end, attendees: body.attendees || [] });
}

/** Meet link of an event (hangoutLink or a video entry point). */
export function meetLink(event: GoogleEvent): string | null {
  return event.hangoutLink || event.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video')?.uri || null;
}
