/**
 * Phase 4 Cloud Functions: AI autofill property (notionprd.md §9.2.3). Re-exported from ./index.ts.
 *
 *  - wsAiAutofillOnRowWritten: a row is created or its sources change → fill its ai_autofill
 *    properties that have auto-update on. Debounced (trailing edge): the invocation waits
 *    AUTOFILL_DEBOUNCE_MS, re-reads the row and gives up if the inputs changed again
 *    meanwhile — the later write's own invocation will do the work. Writes that only touch
 *    generated values or `computed` never pass the pre-filter, so a fill can't re-trigger
 *    itself; the source hash in `computed.aiAutofill` catches anything else.
 *  - wsAiJobsOnWritten: "Fill all rows" jobs (ws_ai_jobs), one batch per invocation; each
 *    batch's progress write triggers the next (lib/workspace/core/ai/autofillJobs.ts).
 *  - wsAiJobsSweep (every 10 minutes): re-nudges jobs whose worker died mid-batch.
 *
 * All checks (workspace / teamspace AI switch, inherited "AI excluded", monthly limits) run in
 * lib/workspace/core/ai/autofill.ts. The Gemini key comes from Secret Manager (GEMINI_API_KEY).
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { runAutofillWithFirestore } from '../../lib/workspace/core/ai/autofill';
import { processAutofillJobBatch, resumeStalledAutofillJobs } from '../../lib/workspace/core/ai/autofillJobs';
import { autofillInputsMayHaveChanged, isAiAutofill } from '../../lib/workspace/shared/aiAutofill';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import type { Database, Page } from '../../lib/workspace/shared/types';

const REGION = 'us-central1';
const AI_SECRETS = ['GEMINI_API_KEY'];
const AUTOFILL_DEBOUNCE_MS = 12_000;
const db = (): Firestore => getFirestore();
const bucket = () => getStorage().bucket();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Database schemas, cached briefly per instance (every row write in every database lands here). */
const dbCache = new Map<string, { at: number; value: Database | null }>();
async function loadDatabase(id: string): Promise<Database | null> {
  const hit = dbCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.value;
  const snap = await db().collection(COLLECTIONS.databases).doc(id).get();
  const value = snap.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null;
  dbCache.set(id, { at: Date.now(), value });
  return value;
}

export const wsAiAutofillOnRowWritten = onDocumentWritten(
  { document: `${COLLECTIONS.pages}/{pageId}`, region: REGION, secrets: AI_SECRETS, timeoutSeconds: 120 },
  async (event) => {
    const before = event.data?.before.exists ? ({ ...(event.data.before.data() as Page), id: event.params.pageId } as Page) : null;
    const after = event.data?.after.exists ? ({ ...(event.data.after.data() as Page), id: event.params.pageId } as Page) : null;
    if (!after || !after.databaseId || after.deletedAt || after.isTemplate) return;

    const database = await loadDatabase(after.databaseId);
    if (!database) return;
    const schema = database.properties ?? {};
    const candidates = Object.values(schema).filter(isAiAutofill).filter((d) => d.autoUpdate !== false);
    const changed = candidates.filter((d) => autofillInputsMayHaveChanged(d, schema, before, after));
    if (!changed.length) return;

    await sleep(AUTOFILL_DEBOUNCE_MS);
    const freshSnap = await db().collection(COLLECTIONS.pages).doc(after.id).get();
    if (!freshSnap.exists) return;
    const fresh = { ...(freshSnap.data() as Page), id: freshSnap.id } as Page;
    if (fresh.deletedAt) return;
    // Inputs changed again since this event: the newer event's invocation handles it.
    const stillCurrent = changed.filter((d) => !autofillInputsMayHaveChanged(d, schema, after, fresh));
    if (!stillCurrent.length) return;

    // AI is for active, non-guest members: an edit by a guest (or a suspended member) doesn't
    // spend the workspace's AI budget. A member's next edit fills the value.
    const actorUid = fresh.lastEditedBy || null;
    if (actorUid && !actorUid.startsWith('automation:') && actorUid !== 'system' && actorUid !== 'form') {
      const member = await db().collection(COLLECTIONS.members).doc(`${fresh.workspaceId}_${actorUid}`).get();
      if (!member.exists || member.get('status') !== 'active' || member.get('role') === 'guest') return;
    }

    try {
      const outcomes = await runAutofillWithFirestore(db(), bucket(), {
        page: fresh,
        database,
        propertyIds: stillCurrent.map((d) => d.id),
        actorUid: fresh.lastEditedBy || null,
        principals: null,
        autoOnly: true,
      });
      const notable = outcomes.filter((o) => o.status !== 'skipped');
      if (notable.length) logger.info('AI autofill', { pageId: fresh.id, workspaceId: fresh.workspaceId, outcomes: notable.map((o) => ({ p: o.propertyId, s: o.status, c: o.code })) });
    } catch (err) {
      logger.error('AI autofill failed', { pageId: fresh.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
);

export const wsAiJobsOnWritten = onDocumentWritten(
  { document: `${COLLECTIONS.aiJobs}/{jobId}`, region: REGION, secrets: AI_SECRETS, timeoutSeconds: 540, memory: '512MiB' },
  async (event) => {
    const after = event.data?.after.data();
    if (!after || after.kind !== 'autofill_all' || (after.status !== 'queued' && after.status !== 'running') || after.leaseUntil) return;
    try {
      const result = await processAutofillJobBatch(db(), bucket(), event.params.jobId);
      if (result === 'finished') logger.info('AI fill-all job finished', { jobId: event.params.jobId });
    } catch (err) {
      logger.error('AI fill-all batch failed', { jobId: event.params.jobId, message: err instanceof Error ? err.message : String(err) });
      // Leave the lease to expire; the sweep resumes the job.
    }
  }
);

export const wsAiJobsSweep = onSchedule({ schedule: 'every 10 minutes', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 60 }, async () => {
  const nudged = await resumeStalledAutofillJobs(db());
  if (nudged) logger.info('wsAiJobsSweep resumed jobs', { nudged });
});
