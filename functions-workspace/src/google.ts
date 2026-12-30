/**
 * Phase 3 Cloud Functions: Google integrations (notionprd.md §8.3). Re-exported from ./index.ts.
 *
 *  wsGoogleCalendarRowSync     ws_pages writes → create / update / delete the row's Calendar
 *                              event (target: within 30 s)
 *  wsGoogleCalendarSyncConfig  a property's sync turned on/changed/off → push channel + backfill
 *  wsCalendarNotify            HTTPS receiver for Calendar push notifications → row dates
 *                              (target: within 60 s)
 *  wsCalendarRenewChannels     every 6 h: replace channels that expire within 36 h
 *  wsCalendarNightlyResync     daily: re-push drifted rows, pull missed calendar changes
 *  wsSheetsScheduledExport     hourly: run due view → Sheet exports
 *
 * All logic lives in lib/workspace/server/google (shared with the Next.js routes).
 * Configuration: GOOGLE_CLIENT_ID, APP_URL, WS_KMS_KEY_NAME, WS_CALENDAR_WEBHOOK_URL in
 * functions-workspace/.env; GOOGLE_CLIENT_SECRET (and WS_TOKEN_ENC_KEY when not using KMS)
 * as Secret Manager secrets (docs/runbooks/google-integrations.md).
 */
import { getFirestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  handleNotification,
  nightlyResync,
  onSyncRecordWritten,
  renewChannels,
  syncRowWrite,
  type CalendarSyncRecord,
  type SyncEnv,
} from '../../lib/workspace/server/google/calendarSync';
import { appBaseUrl, calendarWebhookUrl } from '../../lib/workspace/server/google/env';
import { runDueSheetsExports } from '../../lib/workspace/server/google/sheetsExport';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import type { Page } from '../../lib/workspace/shared/types';

const REGION = 'us-central1';

/**
 * Secrets bound to the functions that call Google. Evaluated when the Firebase CLI loads the
 * code (functions-workspace/.env is loaded then), so WS_TOKEN_ENC_KEY is only required when
 * Cloud KMS isn't configured.
 */
const SECRETS = process.env.WS_KMS_KEY_NAME ? ['GOOGLE_CLIENT_SECRET'] : ['GOOGLE_CLIENT_SECRET', 'WS_TOKEN_ENC_KEY'];

const env = (): SyncEnv => ({
  db: getFirestore(),
  appUrl: appBaseUrl(),
  webhookUrl: calendarWebhookUrl(),
  log: (message, data) => logger.warn(message, data),
});

/** Row → event. No retries: a failure is recorded on the sync and the nightly resync repairs it. */
export const wsGoogleCalendarRowSync = onDocumentWritten(
  { document: `${COLLECTIONS.pages}/{pageId}`, region: REGION, secrets: SECRETS, timeoutSeconds: 120 },
  async (event) => {
    const before = (event.data?.before.data() as Page | undefined) ?? null;
    const after = (event.data?.after.data() as Page | undefined) ?? null;
    // Cheap exit for everything that isn't a database row (most page writes).
    if (!before?.databaseId && !after?.databaseId) return;
    try {
      const results = await syncRowWrite(env(), event.params.pageId, before, after);
      if (results.some((r) => r !== 'unchanged')) logger.info('Calendar row sync', { pageId: event.params.pageId, results });
    } catch (err) {
      logger.error('Calendar row sync failed', { pageId: event.params.pageId, message: err instanceof Error ? err.message : String(err) });
    }
  }
);

/** Sync settings changed (written only by /api/ws/integrations/google/calendar-sync). */
export const wsGoogleCalendarSyncConfig = onDocumentWritten(
  { document: `${COLLECTIONS.integrationSecrets}/{docId}`, region: REGION, secrets: SECRETS, timeoutSeconds: 540, memory: '512MiB' },
  async (event) => {
    if (!event.params.docId.startsWith('calendarSync_')) return;
    const before = (event.data?.before.data() as CalendarSyncRecord | undefined) ?? null;
    const after = (event.data?.after.data() as CalendarSyncRecord | undefined) ?? null;
    // Status-only updates (lastSyncAt / lastError) don't change the config.
    if (before && after && JSON.stringify(before.config) === JSON.stringify(after.config)) return;
    try {
      await onSyncRecordWritten(env(), before?.kind === 'calendar_sync' ? before : null, after?.kind === 'calendar_sync' ? after : null);
    } catch (err) {
      logger.error('Calendar sync setup failed', { docId: event.params.docId, message: err instanceof Error ? err.message : String(err) });
    }
  }
);

/**
 * Calendar push notifications. Point WS_CALENDAR_WEBHOOK_URL at this function's URL (or at
 * the Next.js route /api/ws/integrations/google/calendar/notify). Only the channel id + secret
 * token headers are trusted; the body is ignored.
 */
export const wsCalendarNotify = onRequest({ region: REGION, secrets: SECRETS, timeoutSeconds: 60, cors: false }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).end();
    return;
  }
  try {
    const result = await handleNotification(env(), {
      channelId: req.get('x-goog-channel-id') || null,
      channelToken: req.get('x-goog-channel-token') || null,
      resourceId: req.get('x-goog-resource-id') || null,
      resourceState: req.get('x-goog-resource-state') || null,
    });
    res.status(result.status).end();
  } catch (err) {
    logger.error('Calendar notification failed', { message: err instanceof Error ? err.message : String(err) });
    res.status(500).end();
  }
});

export const wsCalendarRenewChannels = onSchedule(
  { schedule: 'every 6 hours', timeZone: DEFAULT_TIMEZONE, region: REGION, secrets: SECRETS, timeoutSeconds: 300 },
  async () => {
    const result = await renewChannels(env());
    logger.info('wsCalendarRenewChannels finished', result);
  }
);

export const wsCalendarNightlyResync = onSchedule(
  { schedule: 'every day 02:30', timeZone: DEFAULT_TIMEZONE, region: REGION, secrets: SECRETS, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const result = await nightlyResync(env());
    logger.info('wsCalendarNightlyResync finished', result);
  }
);

export const wsSheetsScheduledExport = onSchedule(
  { schedule: 'every 60 minutes', timeZone: DEFAULT_TIMEZONE, region: REGION, secrets: SECRETS, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const result = await runDueSheetsExports(getFirestore(), appBaseUrl());
    logger.info('wsSheetsScheduledExport finished', result);
  }
);
