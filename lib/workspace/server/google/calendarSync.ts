/**
 * Two-way Google Calendar sync for database date properties (notionprd.md §8.3).
 *
 *  Row → event   syncRowWrite() runs from the ws_pages Firestore trigger (functions-workspace
 *                src/google.ts): rows with a date in a synced property get an event; edits
 *                patch it; trash/delete/clearing the date deletes it. A hash of the event body
 *                (stored on the link) skips no-op writes and our own echoes.
 *  Event → row   Calendar push notifications (events.watch) arrive at handleNotification();
 *                the channel is verified by its id + a per-channel secret (stored hashed) and
 *                changes are read with events.list + syncToken (never from the request body).
 *                Time changes update the row's date (`updatedBy: 'google-calendar'`).
 *  Upkeep        renewChannels() (scheduled) replaces channels before they expire;
 *                nightlyResync() re-pushes drifted rows and pulls missed calendar changes.
 *
 * The authoritative sync settings live server-side in ws_secrets_integrations/
 * calendarSync_{databaseId}_{propertyId}: the property's `syncToGoogleCalendar` field is a
 * display copy that clients could edit (ws_databases accepts client writes to `properties`),
 * so it is only used as a cheap hint and never decides whose Google account is used.
 * Framework-free (Admin Firestore passed in).
 */
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../shared/config';
import { newId } from '../../shared/ids';
import { safeTimeZone } from '../../shared/query/dates';
import type { CalendarLink, CalendarSyncConfig, Database, DateValue, Page, PropertyDef, WorkspaceMember } from '../../shared/types';
import { deleteEvent, insertEvent, listEvents, patchEvent, stopChannel, watchEvents } from './calendar';
import { eventHash, eventTimesHash, eventToDateValue, meetLink, rowToEvent, sameDateValue, wantsMeet, type GoogleEvent, type GoogleEventBody } from './calendarMapping';
import { hashSecret, randomSecret, secretMatchesHash } from './crypto';
import { GoogleApiError, isNotFound } from './http';
import { touchIntegration } from './store';
import { getAccessToken, GoogleNotConnectedError } from './tokens';

/** `updatedBy` on row writes that came from Google Calendar. */
export const CALENDAR_ACTOR = 'google-calendar';
/** Channel lifetime requested from Google (Calendar caps it; renewal runs well before). */
export const CHANNEL_TTL_SECONDS = 7 * 24 * 3600;
/** Renew channels expiring within this window. */
export const RENEW_WINDOW_MS = 36 * 3600 * 1000;

export interface CalendarSyncRecord {
  kind: 'calendar_sync';
  id: string;
  workspaceId: string;
  databaseId: string;
  propertyId: string;
  containerPageId: string;
  config: CalendarSyncConfig;
  updatedAt: string;
  updatedBy: string;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface StoredCalendarLink extends CalendarLink {
  ownerUid: string;
  contentHash: string;
  timesHash: string;
  attendeesHash: string;
  hasMeet: boolean;
  htmlLink: string | null;
  meetLink: string | null;
}

export interface CalendarChannel {
  id: string;
  workspaceId: string;
  ownerUid: string;
  calendarId: string;
  /** Null for a poll-only channel (no public HTTPS address configured). */
  resourceId: string | null;
  /** SHA-256 of the channel's X-Goog-Channel-Token. */
  tokenHash: string | null;
  expiration: string | null;
  syncToken: string | null;
  createdAt: string;
  updatedAt: string;
  lastNotifiedAt: string | null;
  lastError: string | null;
}

export interface SyncEnv {
  db: Firestore;
  /** Absolute app URL for links back to rows. */
  appUrl: string;
  /** Public HTTPS push address, or null (poll-only: changes arrive with the nightly resync). */
  webhookUrl: string | null;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export const calendarSyncId = (databaseId: string, propertyId: string) => `calendarSync_${databaseId}_${propertyId}`;
export const calendarLinkId = (pageId: string, propertyId: string) => `${pageId}_${propertyId}`;
export const rowUrl = (appUrl: string, workspaceId: string, pageId: string) => `${appUrl.replace(/\/+$/, '')}/w/${workspaceId}/p/${pageId}`;

const nowIso = () => new Date().toISOString();
const errMessage = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

const recordsCol = (db: Firestore) => db.collection(COLLECTIONS.integrationSecrets);
const linksCol = (db: Firestore) => db.collection(COLLECTIONS.calendarLinks);
const channelsCol = (db: Firestore) => db.collection(COLLECTIONS.calendarChannels);

export async function loadSyncRecord(db: Firestore, databaseId: string, propertyId: string): Promise<CalendarSyncRecord | null> {
  const snap = await recordsCol(db).doc(calendarSyncId(databaseId, propertyId)).get();
  const rec = snap.exists ? (snap.data() as CalendarSyncRecord) : null;
  return rec && rec.kind === 'calendar_sync' ? rec : null;
}

export async function listSyncRecords(db: Firestore): Promise<CalendarSyncRecord[]> {
  const snap = await recordsCol(db).where('kind', '==', 'calendar_sync').limit(2000).get();
  return snap.docs.map((d) => d.data() as CalendarSyncRecord);
}

async function setRecordStatus(db: Firestore, record: CalendarSyncRecord, error: string | null) {
  await recordsCol(db)
    .doc(record.id)
    .set({ lastError: error, ...(error ? {} : { lastSyncAt: nowIso() }) }, { merge: true })
    .catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Row → event
// ---------------------------------------------------------------------------

const tzCache = new Map<string, { tz: string; at: number }>();
async function workspaceTimeZone(db: Firestore, workspaceId: string): Promise<string> {
  const hit = tzCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.tz;
  const snap = await db.collection(COLLECTIONS.workspaces).doc(workspaceId).get();
  const tz = safeTimeZone((snap.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE);
  tzCache.set(workspaceId, { tz, at: Date.now() });
  return tz;
}

async function propertyTimeZone(db: Firestore, workspaceId: string, prop: PropertyDef | undefined): Promise<string> {
  if (prop?.type === 'date' && prop.timezone) return safeTimeZone(prop.timezone);
  return workspaceTimeZone(db, workspaceId);
}

async function membersFor(db: Firestore, workspaceId: string, uids: string[]): Promise<Map<string, WorkspaceMember>> {
  const out = new Map<string, WorkspaceMember>();
  const unique = [...new Set(uids)].slice(0, 100);
  if (!unique.length) return out;
  const snaps = await db.getAll(...unique.map((u) => db.collection(COLLECTIONS.members).doc(`${workspaceId}_${u}`)));
  for (const s of snaps) if (s.exists) out.set(String(s.get('uid')), s.data() as WorkspaceMember);
  return out;
}

/** The event body (and its hashes) for a row, or null when it has no date. */
export async function buildRowEvent(
  env: SyncEnv,
  page: Page,
  database: Database,
  record: CalendarSyncRecord
): Promise<{ body: GoogleEventBody; meet: boolean; hash: string; timesHash: string; attendeesHash: string } | null> {
  const prop = database.properties[record.propertyId];
  if (!prop || prop.type !== 'date') return null;
  const timeZone = await propertyTimeZone(env.db, page.workspaceId, prop);
  const personUids: string[] = [];
  for (const def of Object.values(database.properties)) {
    if (def.type !== 'person') continue;
    const v = page.properties?.[def.id];
    if (Array.isArray(v)) v.forEach((u) => typeof u === 'string' && personUids.push(u));
  }
  const members = await membersFor(env.db, page.workspaceId, personUids);
  const attendeeEmails = record.config.addAssigneesAsAttendees
    ? personUids.map((u) => members.get(u)).filter((m): m is WorkspaceMember => !!m && m.status === 'active' && !!m.email).map((m) => m.email)
    : [];
  const body = rowToEvent({
    page,
    database,
    propertyId: record.propertyId,
    config: record.config,
    pageUrl: rowUrl(env.appUrl, page.workspaceId, page.id),
    attendeeEmails,
    timeZone,
    linkId: calendarLinkId(page.id, record.propertyId),
    ctx: { userName: (uid) => members.get(uid)?.displayName || '' },
  });
  if (!body) return null;
  const meet = wantsMeet(page, database, record.config);
  return {
    body,
    meet,
    hash: eventHash(body, meet),
    timesHash: eventTimesHash({ ...body, attendees: [] }),
    attendeesHash: eventTimesHash({ ...body, start: {}, end: {} }),
  };
}

export type RowSyncResult = 'created' | 'updated' | 'deleted' | 'unchanged' | 'skipped' | 'error';

function isActiveRow(page: Page | null, record: CalendarSyncRecord): page is Page {
  return !!page && !page.deletedAt && !page.archivedAt && !page.isTemplate && page.databaseId === record.databaseId && record.config.enabled;
}

async function deleteLinkedEvent(env: SyncEnv, link: StoredCalendarLink): Promise<void> {
  try {
    const token = await getAccessToken(env.db, link.ownerUid, 'calendar');
    await deleteEvent(token, link.calendarId, link.googleEventId);
  } catch (err) {
    // A disconnected owner can't delete; the link goes anyway so the row can sync afresh.
    env.log?.('calendar: could not delete event', { linkId: link.id, message: errMessage(err) });
  }
  await linksCol(env.db).doc(link.id).delete();
}

/** Bring one row's event for one synced property in line with the row. */
export async function syncRowProperty(env: SyncEnv, input: { pageId: string; page: Page | null; database: Database; record: CalendarSyncRecord }): Promise<RowSyncResult> {
  const { record, database } = input;
  const linkRef = linksCol(env.db).doc(calendarLinkId(input.pageId, record.propertyId));
  const linkSnap = await linkRef.get();
  let link = linkSnap.exists ? (linkSnap.data() as StoredCalendarLink) : null;
  const cfg = record.config;

  const built = isActiveRow(input.page, record) ? await buildRowEvent(env, input.page, database, record) : null;
  if (!built) {
    if (!link) return 'unchanged';
    await deleteLinkedEvent(env, link);
    return 'deleted';
  }
  const page = input.page as Page;

  // Calendar or owner changed: remove the old event and start over.
  if (link && (link.calendarId !== cfg.calendarId || link.ownerUid !== cfg.ownerUid)) {
    await deleteLinkedEvent(env, link);
    link = null;
  }
  if (link && link.contentHash === built.hash) return 'unchanged';

  let token: string;
  try {
    token = await getAccessToken(env.db, cfg.ownerUid, 'calendar');
  } catch (err) {
    if (err instanceof GoogleNotConnectedError) {
      await setRecordStatus(env.db, record, `The calendar owner’s Google account isn’t connected: ${err.message}`);
      return 'skipped';
    }
    throw err;
  }

  const body: GoogleEventBody = { ...built.body };
  const addMeet = built.meet && !link?.hasMeet;
  if (addMeet) body.conferenceData = { createRequest: { requestId: `${link?.id || page.id}-${newId(8)}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } };
  const timesChanged = !link || link.timesHash !== built.timesHash;
  const attendeesChanged = !link || link.attendeesHash !== built.attendeesHash;
  // Re-sending an unchanged guest list would reset their RSVP; only send it when it changed.
  if (link && !attendeesChanged) delete body.attendees;
  const notify = !!built.body.attendees?.length && (timesChanged || attendeesChanged) ? 'all' : 'none';

  let event: GoogleEvent;
  let result: RowSyncResult;
  try {
    if (link) {
      try {
        event = await patchEvent(token, cfg.calendarId, link.googleEventId, body, notify);
        result = 'updated';
      } catch (err) {
        if (!isNotFound(err)) throw err;
        // Deleted in Google Calendar: recreate it from the row.
        event = await insertEvent(token, cfg.calendarId, { ...built.body, ...(built.meet ? { conferenceData: body.conferenceData } : {}) }, notify);
        result = 'created';
      }
    } else {
      event = await insertEvent(token, cfg.calendarId, body, notify);
      result = 'created';
    }
  } catch (err) {
    await setRecordStatus(env.db, record, `Couldn’t update Google Calendar: ${errMessage(err)}`);
    if (err instanceof GoogleApiError) return 'error';
    throw err;
  }

  const now = nowIso();
  const stored: StoredCalendarLink = {
    id: linkRef.id,
    workspaceId: page.workspaceId,
    pageId: page.id,
    databaseId: database.id,
    propertyId: record.propertyId,
    calendarId: cfg.calendarId,
    googleEventId: event.id,
    etag: event.etag || '',
    lastSyncedAt: now,
    direction: cfg.direction,
    ownerUid: cfg.ownerUid,
    contentHash: built.hash,
    timesHash: built.timesHash,
    attendeesHash: built.attendeesHash,
    hasMeet: built.meet ? true : !!link?.hasMeet || !!meetLink(event),
    htmlLink: event.htmlLink || null,
    meetLink: meetLink(event) || link?.meetLink || null,
  };
  await linkRef.set(stored);
  await Promise.all([setRecordStatus(env.db, record, null), touchIntegration(env.db, cfg.ownerUid)]);
  return result;
}

const RELEVANT: (keyof Page)[] = ['title', 'properties', 'deletedAt', 'archivedAt', 'isTemplate', 'databaseId'];

/** Did anything an event depends on change? (Content saves only touch other fields.) */
export function rowChangeMatters(before: Page | null, after: Page | null): boolean {
  if (!before || !after) return true;
  return RELEVANT.some((k) => JSON.stringify(before[k] ?? null) !== JSON.stringify(after[k] ?? null));
}

async function syncedProperties(env: SyncEnv, database: Database): Promise<CalendarSyncRecord[]> {
  const ids = Object.values(database.properties)
    .filter((p) => p.type === 'date' && p.syncToGoogleCalendar?.enabled)
    .map((p) => p.id);
  const records = await Promise.all(ids.map((id) => loadSyncRecord(env.db, database.id, id)));
  return records.filter((r): r is CalendarSyncRecord => !!r && r.config.enabled && r.workspaceId === database.workspaceId);
}

/** Entry point for the ws_pages write trigger. */
export async function syncRowWrite(env: SyncEnv, pageId: string, before: Page | null, after: Page | null): Promise<RowSyncResult[]> {
  if (!before?.databaseId && !after?.databaseId) return [];
  if (!rowChangeMatters(before, after)) return [];
  const results: RowSyncResult[] = [];
  const databaseIds = [...new Set([before?.databaseId, after?.databaseId].filter((v): v is string => !!v))];
  for (const databaseId of databaseIds) {
    const dbSnap = await env.db.collection(COLLECTIONS.databases).doc(databaseId).get();
    if (!dbSnap.exists) continue;
    const database = dbSnap.data() as Database;
    for (const record of await syncedProperties(env, database)) {
      const page = after && after.databaseId === databaseId ? after : null;
      results.push(await syncRowProperty(env, { pageId, page, database, record }));
    }
  }
  return results;
}

/** Push every row of a synced property (initial sync, nightly drift check) and drop orphaned links. */
export async function backfillProperty(env: SyncEnv, record: CalendarSyncRecord): Promise<Record<RowSyncResult, number>> {
  const counts: Record<RowSyncResult, number> = { created: 0, updated: 0, deleted: 0, unchanged: 0, skipped: 0, error: 0 };
  const dbSnap = await env.db.collection(COLLECTIONS.databases).doc(record.databaseId).get();
  if (!dbSnap.exists) return counts;
  const database = dbSnap.data() as Database;
  const rows = await env.db.collection(COLLECTIONS.pages).where('databaseId', '==', record.databaseId).limit(5000).get();
  const seen = new Set<string>();
  for (const d of rows.docs) {
    const page = d.data() as Page;
    seen.add(page.id);
    try {
      const r = await syncRowProperty(env, { pageId: page.id, page, database, record });
      counts[r]++;
      if (r === 'skipped') break; // owner not connected: no point continuing
    } catch (err) {
      counts.error++;
      env.log?.('calendar: row sync failed', { pageId: page.id, message: errMessage(err) });
    }
  }
  const links = await linksCol(env.db).where('databaseId', '==', record.databaseId).where('propertyId', '==', record.propertyId).get();
  for (const l of links.docs) {
    const link = l.data() as StoredCalendarLink;
    if (!seen.has(link.pageId)) {
      await deleteLinkedEvent(env, link);
      counts.deleted++;
    }
  }
  return counts;
}

/** Sync turned off for a property: forget its links (events stay in the calendar). */
export async function forgetLinks(env: SyncEnv, databaseId: string, propertyId: string): Promise<number> {
  const links = await linksCol(env.db).where('databaseId', '==', databaseId).where('propertyId', '==', propertyId).get();
  const batch = env.db.batch();
  links.docs.slice(0, 450).forEach((d) => batch.delete(d.ref));
  await batch.commit();
  return links.size;
}

// ---------------------------------------------------------------------------
// Push channels
// ---------------------------------------------------------------------------

async function initialSyncToken(token: string, calendarId: string): Promise<string | null> {
  let pageToken: string | undefined;
  for (let i = 0; i < 50; i++) {
    const res = await listEvents(token, calendarId, { pageToken, maxResults: 2500, fields: 'nextPageToken,nextSyncToken' });
    if (res.nextSyncToken) return res.nextSyncToken;
    pageToken = res.nextPageToken;
    if (!pageToken) break;
  }
  return null;
}

async function channelsFor(env: SyncEnv, ownerUid: string, calendarId: string): Promise<CalendarChannel[]> {
  const snap = await channelsCol(env.db).where('ownerUid', '==', ownerUid).where('calendarId', '==', calendarId).get();
  return snap.docs.map((d) => d.data() as CalendarChannel);
}

/**
 * Make sure a live push channel exists for (owner, calendar). Replaces channels that expire
 * soon (or `force`); keeps the previous syncToken so no change is missed in between.
 */
export async function ensureChannel(env: SyncEnv, input: { workspaceId: string; ownerUid: string; calendarId: string }, opts: { force?: boolean } = {}): Promise<CalendarChannel> {
  const existing = await channelsFor(env, input.ownerUid, input.calendarId);
  const soon = Date.now() + RENEW_WINDOW_MS;
  const usable = existing.find((c) => (c.resourceId ? !!c.expiration && Date.parse(c.expiration) > soon : !env.webhookUrl));
  if (usable && !opts.force) return usable;

  const token = await getAccessToken(env.db, input.ownerUid, 'calendar');
  const syncToken = existing.find((c) => c.syncToken)?.syncToken || (await initialSyncToken(token, input.calendarId));
  const id = newId(24);
  const secret = randomSecret();
  let resourceId: string | null = null;
  let expiration: string | null = null;
  if (env.webhookUrl) {
    const w = await watchEvents(token, input.calendarId, { id, token: secret, address: env.webhookUrl, ttlSeconds: CHANNEL_TTL_SECONDS });
    resourceId = w.resourceId;
    expiration = w.expiration ? new Date(Number(w.expiration)).toISOString() : new Date(Date.now() + CHANNEL_TTL_SECONDS * 1000).toISOString();
  }
  const now = nowIso();
  const channel: CalendarChannel = {
    id,
    workspaceId: input.workspaceId,
    ownerUid: input.ownerUid,
    calendarId: input.calendarId,
    resourceId,
    tokenHash: resourceId ? hashSecret(secret) : null,
    expiration,
    syncToken,
    createdAt: now,
    updatedAt: now,
    lastNotifiedAt: null,
    lastError: null,
  };
  await channelsCol(env.db).doc(id).set(channel);
  for (const old of existing) await retireChannel(env, old, token);
  return channel;
}

async function retireChannel(env: SyncEnv, channel: CalendarChannel, token?: string) {
  if (channel.resourceId) {
    try {
      await stopChannel(token || (await getAccessToken(env.db, channel.ownerUid, 'calendar')), { id: channel.id, resourceId: channel.resourceId });
    } catch (err) {
      env.log?.('calendar: stop channel failed', { channelId: channel.id, message: errMessage(err) });
    }
  }
  await channelsCol(env.db).doc(channel.id).delete();
}

/** Stop the channel for (owner, calendar) when no two-way sync uses it any more. */
export async function releaseChannelIfUnused(env: SyncEnv, ownerUid: string, calendarId: string): Promise<void> {
  const inUse = (await listSyncRecords(env.db)).some(
    (r) => r.config.enabled && r.config.direction === 'two_way' && r.config.ownerUid === ownerUid && r.config.calendarId === calendarId
  );
  if (inUse) return;
  for (const c of await channelsFor(env, ownerUid, calendarId)) await retireChannel(env, c);
}

/** All of a member's channels (on disconnect, before the token is revoked). */
export async function stopChannelsOf(env: SyncEnv, ownerUid: string): Promise<number> {
  const snap = await channelsCol(env.db).where('ownerUid', '==', ownerUid).get();
  for (const d of snap.docs) await retireChannel(env, d.data() as CalendarChannel);
  return snap.size;
}

/** Scheduled: replace channels that expire within RENEW_WINDOW_MS. */
export async function renewChannels(env: SyncEnv): Promise<{ renewed: number; failed: number }> {
  const cutoff = new Date(Date.now() + RENEW_WINDOW_MS).toISOString();
  const snap = await channelsCol(env.db).where('expiration', '<', cutoff).limit(200).get();
  let renewed = 0;
  let failed = 0;
  for (const d of snap.docs) {
    const c = d.data() as CalendarChannel;
    try {
      await ensureChannel(env, c, { force: true });
      renewed++;
    } catch (err) {
      failed++;
      await d.ref.set({ lastError: errMessage(err), updatedAt: nowIso() }, { merge: true });
    }
  }
  return { renewed, failed };
}

// ---------------------------------------------------------------------------
// Event → row
// ---------------------------------------------------------------------------

/** Apply one changed event to its row. Returns true when the row changed. */
export async function applyEvent(env: SyncEnv, channel: Pick<CalendarChannel, 'ownerUid' | 'calendarId'>, event: GoogleEvent): Promise<boolean> {
  const linkId = event.extendedProperties?.private?.wsLinkId;
  if (!linkId) return false;
  const linkRef = linksCol(env.db).doc(linkId);
  const linkSnap = await linkRef.get();
  if (!linkSnap.exists) return false;
  const link = linkSnap.data() as StoredCalendarLink;
  // The event must be the one we linked, in the channel's calendar, for the channel's owner.
  if (link.googleEventId !== event.id || link.calendarId !== channel.calendarId || link.ownerUid !== channel.ownerUid) return false;
  const record = await loadSyncRecord(env.db, link.databaseId, link.propertyId);
  if (!record || !record.config.enabled || record.config.direction !== 'two_way' || record.config.ownerUid !== channel.ownerUid) return false;

  if (event.status === 'cancelled') {
    // Deleted in Calendar: stop linking (the row keeps its date; the next row edit recreates it).
    await linkRef.delete();
    return false;
  }
  const pageRef = env.db.collection(COLLECTIONS.pages).doc(link.pageId);
  const [pageSnap, dbSnap] = await Promise.all([pageRef.get(), env.db.collection(COLLECTIONS.databases).doc(link.databaseId).get()]);
  if (!pageSnap.exists || !dbSnap.exists) return false;
  const page = pageSnap.data() as Page;
  const database = dbSnap.data() as Database;
  if (page.deletedAt || page.databaseId !== database.id) return false;
  const prop = database.properties[link.propertyId];
  if (!prop || prop.type !== 'date') return false;

  const tz = await propertyTimeZone(env.db, page.workspaceId, prop);
  const previous = (page.properties?.[link.propertyId] as DateValue | null | undefined) ?? null;
  const next = eventToDateValue(event, previous, tz);
  if (!next || sameDateValue(previous, next, tz)) {
    if (event.etag && event.etag !== link.etag) await linkRef.update({ etag: event.etag, lastSyncedAt: nowIso() });
    return false;
  }

  // Store the hash of the event as the updated row would produce it, so the row trigger
  // that this write fires sees "unchanged" and doesn't echo the change back to Google.
  const updated: Page = { ...page, properties: { ...page.properties, [link.propertyId]: next } };
  const built = await buildRowEvent(env, updated, database, record);
  const now = nowIso();
  const batch = env.db.batch();
  batch.update(pageRef, new FieldPath('properties', link.propertyId), next, 'updatedAt', now, 'updatedBy', CALENDAR_ACTOR, 'lastEditedAt', now);
  batch.update(linkRef, {
    etag: event.etag || link.etag,
    lastSyncedAt: now,
    ...(built ? { contentHash: built.hash, timesHash: built.timesHash, attendeesHash: built.attendeesHash } : {}),
  });
  await batch.commit();
  return true;
}

/** Read the calendar's changes since the channel's syncToken and apply them. */
export async function pullCalendarChanges(env: SyncEnv, channel: CalendarChannel): Promise<{ applied: number; seen: number }> {
  const token = await getAccessToken(env.db, channel.ownerUid, 'calendar');
  let syncToken = channel.syncToken;
  let pageToken: string | undefined;
  let applied = 0;
  let seen = 0;
  let restarted = false;
  let nextSyncToken: string | undefined;
  for (let i = 0; i < 100; i++) {
    let res;
    try {
      res = await listEvents(token, channel.calendarId, syncToken ? { syncToken, pageToken, showDeleted: true } : { pageToken, maxResults: 2500 });
    } catch (err) {
      if (err instanceof GoogleApiError && err.status === 410 && !restarted) {
        // Sync token expired: full listing (applied too, so nothing is missed).
        restarted = true;
        syncToken = null;
        pageToken = undefined;
        continue;
      }
      throw err;
    }
    for (const ev of res.items) {
      seen++;
      if (ev.extendedProperties?.private?.wsLinkId && (await applyEvent(env, channel, ev))) applied++;
    }
    pageToken = res.nextPageToken;
    if (!pageToken) {
      nextSyncToken = res.nextSyncToken;
      break;
    }
  }
  await channelsCol(env.db)
    .doc(channel.id)
    .set({ syncToken: nextSyncToken || channel.syncToken, updatedAt: nowIso(), lastError: null }, { merge: true });
  if (applied) await touchIntegration(env.db, channel.ownerUid);
  return { applied, seen };
}

export interface NotificationHeaders {
  channelId: string | null;
  channelToken: string | null;
  resourceId: string | null;
  resourceState: string | null;
}

/**
 * Calendar push notification receiver (shared by the Cloud Function and the Next.js route).
 * Trusts nothing in the request except the channel id + secret token pair; the changes
 * themselves are fetched from Google with the channel owner's token.
 */
export async function handleNotification(env: SyncEnv, h: NotificationHeaders): Promise<{ status: number; applied?: number }> {
  if (!h.channelId || !h.channelToken || h.channelId.length > 128) return { status: 400 };
  const ref = channelsCol(env.db).doc(h.channelId);
  const snap = await ref.get();
  if (!snap.exists) return { status: 404 };
  const channel = snap.data() as CalendarChannel;
  if (!secretMatchesHash(h.channelToken, channel.tokenHash) || !channel.resourceId || h.resourceId !== channel.resourceId) return { status: 403 };
  if (h.resourceState === 'sync') return { status: 200 };
  await ref.set({ lastNotifiedAt: nowIso() }, { merge: true });
  try {
    const { applied } = await pullCalendarChanges(env, channel);
    return { status: 200, applied };
  } catch (err) {
    // 200 anyway: Google would retry, and the nightly resync catches up.
    await ref.set({ lastError: errMessage(err), updatedAt: nowIso() }, { merge: true });
    env.log?.('calendar: notification processing failed', { channelId: channel.id, message: errMessage(err) });
    return { status: 200, applied: 0 };
  }
}

// ---------------------------------------------------------------------------
// Config changes + nightly resync
// ---------------------------------------------------------------------------

/** React to a sync record being created, changed or removed (Firestore trigger). */
export async function onSyncRecordWritten(env: SyncEnv, before: CalendarSyncRecord | null, after: CalendarSyncRecord | null): Promise<void> {
  const b = before?.config;
  const a = after?.config;
  const twoWay = (c?: CalendarSyncConfig) => !!c?.enabled && c.direction === 'two_way';
  const sameTarget = !!a && !!b && a.ownerUid === b.ownerUid && a.calendarId === b.calendarId;

  if (after && twoWay(a)) {
    try {
      await ensureChannel(env, { workspaceId: after.workspaceId, ownerUid: a!.ownerUid, calendarId: a!.calendarId });
    } catch (err) {
      await setRecordStatus(env.db, after, `Two-way sync couldn’t start: ${errMessage(err)}`);
    }
  }
  if (before && twoWay(b) && !(twoWay(a) && sameTarget)) await releaseChannelIfUnused(env, b!.ownerUid, b!.calendarId);

  if (after && a?.enabled) {
    const changed = !b || !b.enabled || !sameTarget || a.addAssigneesAsAttendees !== b.addAssigneesAsAttendees || a.meetPropertyId !== b.meetPropertyId;
    if (changed) await backfillProperty(env, after);
  } else if (before) {
    await forgetLinks(env, before.databaseId, before.propertyId);
  }
}

/** Nightly: re-push drifted rows, make sure channels exist, and pull changes pushes may have missed. */
export async function nightlyResync(env: SyncEnv): Promise<{ properties: number; channels: number; errors: number }> {
  let properties = 0;
  let errors = 0;
  const pairs = new Map<string, { workspaceId: string; ownerUid: string; calendarId: string }>();
  for (const record of await listSyncRecords(env.db)) {
    if (!record.config.enabled) continue;
    properties++;
    try {
      await backfillProperty(env, record);
      if (record.config.direction === 'two_way') {
        pairs.set(`${record.config.ownerUid}|${record.config.calendarId}`, { workspaceId: record.workspaceId, ownerUid: record.config.ownerUid, calendarId: record.config.calendarId });
      }
    } catch (err) {
      errors++;
      await setRecordStatus(env.db, record, errMessage(err));
    }
  }
  let channels = 0;
  for (const pair of pairs.values()) {
    try {
      const channel = await ensureChannel(env, pair);
      await pullCalendarChanges(env, channel);
      channels++;
    } catch (err) {
      errors++;
      env.log?.('calendar: nightly channel check failed', { ...pair, message: errMessage(err) });
    }
  }
  return { properties, channels, errors };
}
