/**
 * Google Calendar API v3 over fetch. Framework-free.
 */
import { googleJson, isNotFound } from './http';
import type { GoogleEvent, GoogleEventBody } from './calendarMapping';

const BASE = 'https://www.googleapis.com/calendar/v3';
const cal = (calendarId: string) => `${BASE}/calendars/${encodeURIComponent(calendarId)}`;

export interface CalendarListEntry {
  id: string;
  summary: string;
  primary?: boolean;
  accessRole: 'owner' | 'writer' | 'reader' | 'freeBusyReader';
  backgroundColor?: string;
  timeZone?: string;
}

export async function listCalendars(token: string, minAccessRole: 'writer' | 'reader' = 'writer'): Promise<CalendarListEntry[]> {
  const out: CalendarListEntry[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < 10; i++) {
    const res = await googleJson<{ items?: CalendarListEntry[]; nextPageToken?: string }>(`${BASE}/users/me/calendarList`, {
      token,
      query: { minAccessRole, maxResults: 250, pageToken, fields: 'items(id,summary,summaryOverride,primary,accessRole,backgroundColor,timeZone),nextPageToken' },
    });
    for (const c of res.items || []) out.push({ ...c, summary: (c as { summaryOverride?: string }).summaryOverride || c.summary });
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return out.sort((a, b) => Number(!!b.primary) - Number(!!a.primary) || a.summary.localeCompare(b.summary));
}

export function insertEvent(token: string, calendarId: string, body: GoogleEventBody, sendUpdates: 'all' | 'none'): Promise<GoogleEvent> {
  return googleJson<GoogleEvent>(`${cal(calendarId)}/events`, { method: 'POST', token, json: body, query: { conferenceDataVersion: 1, sendUpdates } });
}

export function patchEvent(token: string, calendarId: string, eventId: string, body: Partial<GoogleEventBody>, sendUpdates: 'all' | 'none'): Promise<GoogleEvent> {
  return googleJson<GoogleEvent>(`${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: 'PATCH',
    token,
    json: body,
    query: { conferenceDataVersion: 1, sendUpdates },
  });
}

/** Delete an event; already-gone events count as deleted. */
export async function deleteEvent(token: string, calendarId: string, eventId: string): Promise<void> {
  try {
    await googleJson<void>(`${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE', token, query: { sendUpdates: 'none' } });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}

export function getEvent(token: string, calendarId: string, eventId: string): Promise<GoogleEvent> {
  return googleJson<GoogleEvent>(`${cal(calendarId)}/events/${encodeURIComponent(eventId)}`, { token });
}

export interface ListEventsResult {
  items: GoogleEvent[];
  nextPageToken?: string;
  nextSyncToken?: string;
}

/**
 * One page of events. With `syncToken`: incremental changes since the token (Google answers
 * 410 when the token expired; callers then do a full sync).
 */
export function listEvents(
  token: string,
  calendarId: string,
  q: { syncToken?: string; pageToken?: string; timeMin?: string; timeMax?: string; singleEvents?: boolean; orderBy?: 'startTime'; maxResults?: number; showDeleted?: boolean; fields?: string }
): Promise<ListEventsResult> {
  return googleJson<ListEventsResult>(`${cal(calendarId)}/events`, {
    token,
    query: {
      syncToken: q.syncToken,
      pageToken: q.pageToken,
      timeMin: q.timeMin,
      timeMax: q.timeMax,
      singleEvents: q.singleEvents,
      orderBy: q.orderBy,
      maxResults: q.maxResults ?? 250,
      showDeleted: q.showDeleted,
      fields: q.fields,
    },
  }).then((r) => ({ ...r, items: r.items || [] }));
}

export interface WatchResult {
  id: string;
  resourceId: string;
  /** Epoch ms as a string. */
  expiration?: string;
}

/** Start a push-notification channel for a calendar's events (events.watch). */
export function watchEvents(token: string, calendarId: string, channel: { id: string; token: string; address: string; ttlSeconds: number }): Promise<WatchResult> {
  return googleJson<WatchResult>(`${cal(calendarId)}/events/watch`, {
    method: 'POST',
    token,
    json: { id: channel.id, type: 'web_hook', address: channel.address, token: channel.token, params: { ttl: String(channel.ttlSeconds) } },
  });
}

export async function stopChannel(token: string, channel: { id: string; resourceId: string }): Promise<void> {
  try {
    await googleJson<void>(`${BASE}/channels/stop`, { method: 'POST', token, json: { id: channel.id, resourceId: channel.resourceId } });
  } catch (err) {
    if (!isNotFound(err)) throw err;
  }
}
