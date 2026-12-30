import { NextResponse } from 'next/server';
import { FieldPath } from 'firebase-admin/firestore';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { CalendarSyncConfig, WorkspaceMember } from '@/lib/workspace/shared/types';
import { getWsContext, handle, HttpError, memberDocId, nowIso, readJson } from '@/lib/workspace/server/context';
import { listCalendars } from '@/lib/workspace/server/google/calendar';
import { calendarSyncId, loadSyncRecord, type CalendarChannel, type CalendarSyncRecord } from '@/lib/workspace/server/google/calendarSync';
import { calendarWebhookUrl } from '@/lib/workspace/server/google/env';
import { google, loadDatabaseForEdit, loadDatabaseForView, token } from '@/lib/workspace/server/google/workspaceOps';

const id = z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);

const bodySchema = z.object({
  databaseId: id,
  propertyId: id,
  config: z
    .object({
      enabled: z.boolean(),
      calendarId: z.string().min(1).max(300),
      calendarName: z.string().max(300).optional(),
      direction: z.enum(['push', 'two_way']),
      addAssigneesAsAttendees: z.boolean(),
      meetPropertyId: id.nullish(),
    })
    .nullable(),
});

/** GET ?databaseId&propertyId — the property's sync settings and health. */
export async function GET(request: Request) {
  return handle('google.calendarSync.get', async () => {
    const ctx = await getWsContext(request);
    const params = new URL(request.url).searchParams;
    const databaseId = id.parse(params.get('databaseId'));
    const propertyId = id.parse(params.get('propertyId'));
    await loadDatabaseForView(ctx, databaseId);
    const record = await loadSyncRecord(ctx.db, databaseId, propertyId);
    if (!record) return NextResponse.json({ sync: null });
    const [ownerSnap, channelSnap] = await Promise.all([
      ctx.db.collection(COLLECTIONS.members).doc(memberDocId(ctx.workspaceId, record.config.ownerUid)).get(),
      ctx.db.collection(COLLECTIONS.calendarChannels).where('ownerUid', '==', record.config.ownerUid).where('calendarId', '==', record.config.calendarId).limit(1).get(),
    ]);
    const owner = ownerSnap.exists ? (ownerSnap.data() as WorkspaceMember) : null;
    const channel = channelSnap.empty ? null : (channelSnap.docs[0].data() as CalendarChannel);
    return NextResponse.json({
      sync: {
        config: record.config,
        isMine: record.config.ownerUid === ctx.uid,
        ownerName: owner?.displayName || owner?.email || 'Former member',
        lastSyncAt: record.lastSyncAt,
        lastError: record.lastError,
        twoWayStatus:
          record.config.direction !== 'two_way' ? 'off' : channel?.resourceId ? 'live' : channel ? 'nightly' : 'starting',
        channelExpiresAt: channel?.expiration || null,
      },
    });
  });
}

/**
 * POST { databaseId, propertyId, config | null } — turn calendar sync on/off for a date
 * property (edit access on the database required). The caller becomes the sync's owner: their
 * Google account creates the events, so they must be connected and able to write to the
 * calendar. Writes the authoritative record (server-only) and the display copy on the
 * property (`syncToGoogleCalendar`). The Cloud Function trigger then backfills rows and starts
 * the push channel.
 */
export async function POST(request: Request) {
  return handle('google.calendarSync.set', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => bodySchema.parse(d));
    const { database, container } = await loadDatabaseForEdit(ctx, input.databaseId);
    const prop = database.properties[input.propertyId];
    if (!prop || prop.type !== 'date') throw new HttpError(400, 'Calendar sync works on date properties only.', 'bad_request');

    const recordRef = ctx.db.collection(COLLECTIONS.integrationSecrets).doc(calendarSyncId(database.id, prop.id));
    const propField = new FieldPath('properties', prop.id, 'syncToGoogleCalendar');
    const now = nowIso();

    if (!input.config || !input.config.enabled) {
      const batch = ctx.db.batch();
      batch.delete(recordRef);
      batch.update(ctx.db.collection(COLLECTIONS.databases).doc(database.id), propField, null, 'updatedAt', now, 'updatedBy', ctx.uid);
      await batch.commit();
      return NextResponse.json({ config: null });
    }

    const c = input.config;
    if (c.meetPropertyId) {
      const meet = database.properties[c.meetPropertyId];
      if (!meet || !['checkbox', 'select', 'status', 'multi_select'].includes(meet.type)) {
        throw new HttpError(400, 'The meeting property must be a checkbox, select or status property.', 'bad_request');
      }
    }
    const tok = await token(ctx, 'calendar');
    const calendars = await google(() => listCalendars(tok, 'writer'));
    const target = calendars.find((x) => x.id === c.calendarId);
    if (!target) throw new HttpError(403, 'You can’t add events to that calendar. Pick one you own or can edit.', 'forbidden');

    const config: CalendarSyncConfig = {
      enabled: true,
      ownerUid: ctx.uid,
      calendarId: target.id,
      calendarName: target.summary,
      direction: c.direction,
      addAssigneesAsAttendees: c.addAssigneesAsAttendees,
      meetPropertyId: c.meetPropertyId || null,
    };
    const previous = await loadSyncRecord(ctx.db, database.id, prop.id);
    const record: CalendarSyncRecord = {
      kind: 'calendar_sync',
      id: recordRef.id,
      workspaceId: ctx.workspaceId,
      databaseId: database.id,
      propertyId: prop.id,
      containerPageId: container.id,
      config,
      updatedAt: now,
      updatedBy: ctx.uid,
      lastSyncAt: previous?.lastSyncAt ?? null,
      lastError: null,
    };
    const batch = ctx.db.batch();
    batch.set(recordRef, record);
    batch.update(ctx.db.collection(COLLECTIONS.databases).doc(database.id), propField, config, 'updatedAt', now, 'updatedBy', ctx.uid);
    await batch.commit();
    return NextResponse.json({ config, pushAvailable: !!calendarWebhookUrl() });
  });
}
