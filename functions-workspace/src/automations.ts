/**
 * Phase 3 Cloud Functions: database automations (notionprd.md §8.2). Re-exported from ./index.ts.
 *
 *  - wsAutomationsOnPageCreated / wsAutomationsOnPageUpdated: row writes → page_added,
 *    form_submitted and property_edited triggers.
 *  - wsAutomationsScheduler (every minute): `scheduled` (cron) and `date_arrives` triggers,
 *    claimed through `nextRunAt` so overlapping invocations never run one twice.
 *  - wsAutomationRunsCleanup (daily): drops run log entries older than 30 days.
 *
 * Execution happens directly in these functions with the engine's depth guard (the PRD
 * suggests Cloud Tasks; runs are short and bounded, so direct execution keeps one moving part
 * fewer). Writes made by automations carry `updatedBy: automation:{id}` and
 * `automationDepth`; the update trigger reads them back, so loops stop at depth 5.
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onDocumentCreated, onDocumentUpdated } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  computeNextRunAt,
  createFirestoreAutomationStore,
  dispatchEvent,
  eventsForPageWrite,
  runDueAutomation,
  type EngineDeps,
} from '../../lib/workspace/core/automations';
import type { IntegrationPorts } from '../../lib/workspace/core/ports';
import { coreEnvFromProcess } from '../../lib/workspace/core/records';
import { createGooglePorts } from '../../lib/workspace/server/google/ports';
import { aiPort } from '../../lib/workspace/server/ports/ai';
import { createEmailPort } from '../../lib/workspace/server/ports/email';
import { webhookPort } from '../../lib/workspace/server/ports/webhook';
import { AUTOMATION_RUN_RETENTION_DAYS, COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import type { Automation, Page } from '../../lib/workspace/shared/types';

const REGION = 'us-central1';
const db = (): Firestore => getFirestore();

function deps(workspaceId: string): EngineDeps {
  const env = coreEnvFromProcess(db());
  const google = createGooglePorts(env.db);
  const ports: IntegrationPorts = {
    chat: google.chat,
    calendar: google.calendar,
    email: createEmailPort(env, workspaceId),
    webhook: webhookPort,
    ai: aiPort,
  };
  return { store: createFirestoreAutomationStore(env, { bucket: getStorage().bucket() }), ports, appUrl: env.appUrl };
}

async function enabledAutomations(databaseId: string): Promise<Automation[]> {
  const snap = await db().collection(COLLECTIONS.automations).where('databaseId', '==', databaseId).where('enabled', '==', true).get();
  return snap.docs.map((d) => ({ ...(d.data() as Automation), id: d.id }));
}

async function handleRowWrite(eventId: string, before: Page | null, after: Page | null) {
  const events = eventsForPageWrite(before, after);
  if (!events.length || !after?.databaseId) return;
  const automations = await enabledAutomations(after.databaseId);
  const types = new Set(events.map((e) => e.type));
  if (!automations.some((a) => types.has(a.trigger.type))) return;
  const engine = deps(after.workspaceId);
  for (const event of events) {
    const runs = await dispatchEvent(engine, automations, event, { dedupeKey: `ev_${eventId}_${event.type}` });
    for (const run of runs) {
      if (run.status !== 'success') logger.info('Automation run', { automationId: run.automationId, pageId: run.pageId, status: run.status, error: run.error, depth: run.depth });
    }
  }
}

export const wsAutomationsOnPageCreated = onDocumentCreated({ document: `${COLLECTIONS.pages}/{pageId}`, region: REGION, timeoutSeconds: 120 }, async (event) => {
  const data = event.data?.data() as Page | undefined;
  if (!data?.databaseId) return;
  await handleRowWrite(event.id, null, { ...data, id: event.params.pageId });
});

export const wsAutomationsOnPageUpdated = onDocumentUpdated({ document: `${COLLECTIONS.pages}/{pageId}`, region: REGION, timeoutSeconds: 120 }, async (event) => {
  const before = event.data?.before.data() as Page | undefined;
  const after = event.data?.after.data() as Page | undefined;
  if (!before || !after?.databaseId) return;
  await handleRowWrite(event.id, { ...before, id: event.params.pageId }, { ...after, id: event.params.pageId });
});

// ---------------------------------------------------------------------------
// Scheduled + date triggers
// ---------------------------------------------------------------------------

/**
 * Every minute: automations whose `nextRunAt` has passed. Each one is claimed in a
 * transaction that moves `nextRunAt` forward first, then run. date_arrives runs once per
 * row per day (deterministic run ids are the idempotency markers).
 */
export const wsAutomationsScheduler = onSchedule(
  { schedule: 'every 1 minutes', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 300, memory: '512MiB' },
  async () => {
    const firestore = db();
    const now = new Date();
    const snap = await firestore.collection(COLLECTIONS.automations).where('nextRunAt', '<=', now.toISOString()).orderBy('nextRunAt').limit(50).get();
    const tzCache = new Map<string, string>();
    let ran = 0;
    for (const doc of snap.docs) {
      const claimed = await firestore.runTransaction(async (tx) => {
        const fresh = await tx.get(doc.ref);
        const a = fresh.exists ? ({ ...(fresh.data() as Automation), id: fresh.id } as Automation) : null;
        if (!a || !a.nextRunAt || a.nextRunAt > now.toISOString()) return null;
        if (!tzCache.has(a.workspaceId)) {
          const ws = await tx.get(firestore.collection(COLLECTIONS.workspaces).doc(a.workspaceId));
          tzCache.set(a.workspaceId, (ws.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE);
        }
        tx.update(doc.ref, { nextRunAt: computeNextRunAt(a, tzCache.get(a.workspaceId), now) });
        return a.enabled && (a.trigger.type === 'scheduled' || a.trigger.type === 'date_arrives') ? a : null;
      });
      if (!claimed) continue;
      try {
        const runs = await runDueAutomation(deps(claimed.workspaceId), claimed);
        ran += runs.length;
      } catch (err) {
        logger.error('Scheduled automation crashed', { automationId: claimed.id, message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (snap.size) logger.info('wsAutomationsScheduler finished', { due: snap.size, runs: ran });
  }
);

// ---------------------------------------------------------------------------
// Run log retention
// ---------------------------------------------------------------------------

/** Daily: delete ws_automation_runs older than AUTOMATION_RUN_RETENTION_DAYS. */
export const wsAutomationRunsCleanup = onSchedule(
  { schedule: 'every day 03:30', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 540 },
  async () => {
    const firestore = db();
    const cutoff = new Date(Date.now() - AUTOMATION_RUN_RETENTION_DAYS * 86_400_000).toISOString();
    let removed = 0;
    for (let round = 0; round < 40; round++) {
      const snap = await firestore.collection(COLLECTIONS.automationRuns).where('startedAt', '<', cutoff).limit(500).get();
      if (snap.empty) break;
      const batch = firestore.batch();
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      removed += snap.size;
      if (snap.size < 500) break;
    }
    logger.info('wsAutomationRunsCleanup finished', { removed, cutoff });
  }
);
