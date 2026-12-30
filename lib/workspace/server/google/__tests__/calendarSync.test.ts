import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Database, Page } from '../../../shared/types';
import { calendarSyncId, handleNotification, syncRowWrite, type CalendarSyncRecord, type SyncEnv } from '../calendarSync';
import { encryptSecret, hashSecret } from '../crypto';
import { secretAad } from '../store';
import { clearTokenCache, getAccessToken, GoogleNotConnectedError } from '../tokens';
import { FakeFirestore, fetchRouter } from './fakeFirestore';

const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

const database: Database = {
  id: 'db1',
  workspaceId: 'org',
  containerPageId: 'c1',
  inline: false,
  title: 'Meetings',
  description: '',
  properties: {
    title: { id: 'title', name: 'Name', type: 'title' },
    due: {
      id: 'due',
      name: 'When',
      type: 'date',
      includeTime: true,
      dateFormat: 'short',
      syncToGoogleCalendar: { enabled: true, ownerUid: 'u1', calendarId: 'primary', direction: 'two_way', addAssigneesAsAttendees: true },
    },
    who: { id: 'who', name: 'Owner', type: 'person', allowMultiple: true },
  },
  propertyOrder: ['title', 'due', 'who'],
  titlePropertyId: 'title',
  rowCount: 1,
  rowCounter: 1,
  createdAt: '',
  createdBy: 'u1',
  updatedAt: '',
  updatedBy: 'u1',
};

const record: CalendarSyncRecord = {
  kind: 'calendar_sync',
  id: calendarSyncId('db1', 'due'),
  workspaceId: 'org',
  databaseId: 'db1',
  propertyId: 'due',
  containerPageId: 'c1',
  config: { enabled: true, ownerUid: 'u1', calendarId: 'primary', direction: 'two_way', addAssigneesAsAttendees: true },
  updatedAt: '',
  updatedBy: 'u1',
  lastSyncAt: null,
  lastError: null,
};

const row = (over: Partial<Page> = {}): Page =>
  ({
    id: 'p1',
    workspaceId: 'org',
    databaseId: 'db1',
    title: 'Kickoff',
    properties: { due: { start: '2026-01-31T10:00', end: null }, who: ['u2'] },
    deletedAt: null,
    archivedAt: null,
    createdAt: '',
    createdBy: 'u1',
    lastEditedAt: '',
    lastEditedBy: 'u1',
    sortKey: 'a',
    ...over,
  }) as Page;

let fake: FakeFirestore;
let env: SyncEnv;
let router: ReturnType<typeof fetchRouter>;
let eventStore: Record<string, unknown>;

beforeEach(async () => {
  vi.stubEnv('GOOGLE_CLIENT_ID', 'cid');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'csecret');
  vi.stubEnv('WS_TOKEN_ENC_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('WS_KMS_KEY_NAME', '');
  clearTokenCache('u1');
  fake = new FakeFirestore();
  env = { db: fake.asFirestore(), appUrl: 'https://app.example', webhookUrl: 'https://app.example/notify' };
  fake.write('ws_workspaces/org', { settings: { timezone: 'Africa/Lagos' } });
  fake.write('ws_integrations/u1_google', { id: 'u1_google', uid: 'u1', status: 'connected', scopes: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.readonly'], features: ['calendar'] });
  fake.write('ws_secrets_oauth/u1_google', { uid: 'u1', refreshToken: await encryptSecret('refresh-1', secretAad('u1')) });
  fake.write('ws_members/org_u2', { uid: 'u2', email: 'bo@x.com', displayName: 'Bo', status: 'active' });
  fake.write('ws_databases/db1', database as unknown as Record<string, unknown>);
  fake.write(`ws_secrets_integrations/${record.id}`, record as unknown as Record<string, unknown>);
  eventStore = {};
  router = fetchRouter({
    'POST https://oauth2.googleapis.com/token': (_u, init) => {
      expect(String(init.body)).toContain('refresh_token=refresh-1');
      return { access_token: 'access-1', expires_in: 3600 };
    },
    [`POST ${CAL}`]: (_u, init) => {
      eventStore.ev1 = JSON.parse(String(init.body));
      return { id: 'ev1', etag: '"1"', htmlLink: 'https://calendar.google.com/e/ev1' };
    },
    [`PATCH ${CAL}/ev1`]: () => ({ id: 'ev1', etag: '"2"' }),
    [`DELETE ${CAL}/ev1`]: () => undefined,
  });
  vi.stubGlobal('fetch', router.impl);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const googleCalls = () => router.calls.filter((c) => c.url.startsWith('https://www.googleapis.com/calendar'));

describe('row → event', () => {
  it('creates the event with attendees, then skips no-op writes', async () => {
    expect(await syncRowWrite(env, 'p1', null, row())).toEqual(['created']);
    const insert = googleCalls()[0];
    expect(insert.url).toContain('sendUpdates=all');
    expect(insert.body).toMatchObject({
      summary: 'Kickoff',
      start: { dateTime: '2026-01-31T09:00:00Z', timeZone: 'Africa/Lagos' },
      attendees: [{ email: 'bo@x.com' }],
      extendedProperties: { private: { wsLinkId: 'p1_due', wsPageId: 'p1' } },
    });
    expect(String((insert.body as { description: string }).description)).toContain('https://app.example/w/org/p/p1');
    expect(fake.get('ws_calendar_links/p1_due')).toMatchObject({ googleEventId: 'ev1', ownerUid: 'u1', calendarId: 'primary' });

    // Same content (e.g. a content save that also bumped lastEditedAt): nothing sent.
    const n = googleCalls().length;
    expect(await syncRowWrite(env, 'p1', row(), row({ lastEditedAt: 'later' }))).toEqual([]);
    expect(await syncRowWrite(env, 'p1', row({ title: 'x' }), row())).toEqual(['unchanged']);
    expect(googleCalls().length).toBe(n);
  });

  it('patches title changes without resending the guest list or notifying', async () => {
    await syncRowWrite(env, 'p1', null, row());
    expect(await syncRowWrite(env, 'p1', row(), row({ title: 'Kickoff v2' }))).toEqual(['updated']);
    const patch = googleCalls().find((c) => c.method === 'PATCH')!;
    expect(patch.url).toContain('sendUpdates=none');
    expect(patch.body).toMatchObject({ summary: 'Kickoff v2' });
    expect((patch.body as Record<string, unknown>).attendees).toBeUndefined();
  });

  it('deletes the event when the row is trashed or its date cleared', async () => {
    await syncRowWrite(env, 'p1', null, row());
    expect(await syncRowWrite(env, 'p1', row(), row({ deletedAt: '2026-01-01' }))).toEqual(['deleted']);
    expect(googleCalls().some((c) => c.method === 'DELETE')).toBe(true);
    expect(fake.get('ws_calendar_links/p1_due')).toBeUndefined();
  });

  it('ignores a sync flag on the property that has no server-side record (client-forged)', async () => {
    fake.store.delete(`ws_secrets_integrations/${record.id}`);
    expect(await syncRowWrite(env, 'p1', null, row())).toEqual([]);
    expect(googleCalls()).toHaveLength(0);
  });

  it('records an error instead of syncing when the owner is not connected', async () => {
    fake.write('ws_integrations/u1_google', { uid: 'u1', status: 'revoked', scopes: [], features: [] });
    expect(await syncRowWrite(env, 'p1', null, row())).toEqual(['skipped']);
    expect(String(fake.get(`ws_secrets_integrations/${record.id}`)?.lastError)).toMatch(/isn’t connected/);
  });
});

describe('event → row (push notifications)', () => {
  const channelToken = 'channel-secret';
  beforeEach(() => {
    fake.write('ws_calendar_channels/ch1', {
      id: 'ch1',
      workspaceId: 'org',
      ownerUid: 'u1',
      calendarId: 'primary',
      resourceId: 'res1',
      tokenHash: hashSecret(channelToken),
      expiration: '2099-01-01T00:00:00Z',
      syncToken: 'sync-1',
    });
  });
  const headers = (over: Record<string, string | null> = {}) => ({ channelId: 'ch1', channelToken, resourceId: 'res1', resourceState: 'exists', ...over });

  it('rejects unknown channels and wrong tokens without calling Google', async () => {
    expect((await handleNotification(env, headers({ channelToken: 'guess' }))).status).toBe(403);
    expect((await handleNotification(env, headers({ resourceId: 'other' }))).status).toBe(403);
    expect((await handleNotification(env, headers({ channelId: 'nope' }))).status).toBe(404);
    expect((await handleNotification(env, headers({ channelToken: null }))).status).toBe(400);
    expect((await handleNotification(env, headers({ resourceState: 'sync' }))).status).toBe(200);
    expect(router.calls).toHaveLength(0);
  });

  it('applies a moved event to the row, without echoing it back', async () => {
    await syncRowWrite(env, 'p1', null, row());
    fake.write('ws_pages/p1', row() as unknown as Record<string, unknown>);
    router = fetchRouter({
      'POST https://oauth2.googleapis.com/token': () => ({ access_token: 'access-1', expires_in: 3600 }),
      [`GET ${CAL}`]: (u) => {
        expect(u.searchParams.get('syncToken')).toBe('sync-1');
        return {
          items: [
            { id: 'ev1', etag: '"3"', status: 'confirmed', start: { dateTime: '2026-02-02T15:00:00+01:00' }, end: { dateTime: '2026-02-02T16:00:00+01:00' }, extendedProperties: { private: { wsLinkId: 'p1_due' } } },
            // Not ours / spoofed link ids are ignored.
            { id: 'evX', status: 'confirmed', start: { dateTime: '2026-02-09T15:00:00Z' }, extendedProperties: { private: { wsLinkId: 'p1_due' } } },
            { id: 'evY', status: 'confirmed', start: { dateTime: '2026-02-09T15:00:00Z' } },
          ],
          nextSyncToken: 'sync-2',
        };
      },
    });
    vi.stubGlobal('fetch', router.impl);
    clearTokenCache('u1');

    const res = await handleNotification(env, headers());
    expect(res).toEqual({ status: 200, applied: 1 });
    const updated = fake.get('ws_pages/p1') as unknown as Page;
    expect(updated.properties.due).toEqual({ start: '2026-02-02T14:00:00Z', end: null });
    expect(updated.updatedBy).toBe('google-calendar');
    expect(fake.get('ws_calendar_channels/ch1')?.syncToken).toBe('sync-2');

    // The row trigger fired by that write must not patch the event again.
    const n = router.calls.length;
    expect(await syncRowWrite(env, 'p1', row(), updated)).toEqual(['unchanged']);
    expect(router.calls.length).toBe(n);
  });

  it('ignores calendar changes for push-only syncs', async () => {
    await syncRowWrite(env, 'p1', null, row());
    fake.write('ws_pages/p1', row() as unknown as Record<string, unknown>);
    fake.write(`ws_secrets_integrations/${record.id}`, { ...record, config: { ...record.config, direction: 'push' } } as unknown as Record<string, unknown>);
    router = fetchRouter({
      'POST https://oauth2.googleapis.com/token': () => ({ access_token: 'a', expires_in: 3600 }),
      [`GET ${CAL}`]: () => ({ items: [{ id: 'ev1', start: { date: '2026-03-01' }, end: { date: '2026-03-02' }, extendedProperties: { private: { wsLinkId: 'p1_due' } } }], nextSyncToken: 's' }),
    });
    vi.stubGlobal('fetch', router.impl);
    expect((await handleNotification(env, headers())).applied).toBe(0);
    expect((fake.get('ws_pages/p1') as unknown as Page).properties.due).toEqual({ start: '2026-01-31T10:00', end: null });
  });
});

describe('access tokens', () => {
  it('refreshes once and caches in memory; a revoked grant asks to reconnect', async () => {
    await getAccessToken(env.db, 'u1', 'calendar');
    await getAccessToken(env.db, 'u1', 'calendar');
    expect(router.calls.filter((c) => c.url.includes('oauth2')).length).toBe(1);

    clearTokenCache('u1');
    vi.stubGlobal('fetch', fetchRouter({ 'POST https://oauth2.googleapis.com/token': () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }), { status: 400 }) }).impl);
    await expect(getAccessToken(env.db, 'u1', 'calendar')).rejects.toBeInstanceOf(GoogleNotConnectedError);
    expect(fake.get('ws_integrations/u1_google')).toMatchObject({ status: 'error' });
  });

  it('refuses features that were not granted or turned off', async () => {
    await expect(getAccessToken(env.db, 'u1', 'gmail')).rejects.toThrow(/Turn on Gmail/);
  });
});
