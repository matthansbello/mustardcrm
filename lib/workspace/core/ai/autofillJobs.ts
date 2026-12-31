/**
 * "Fill all rows" for an AI autofill property (notionprd.md §9.2.3: bulk on demand, with
 * progress). The route creates a ws_ai_jobs doc; a Cloud Function (functions-workspace/src/ai.ts)
 * calls `processAutofillJobBatch` each time the doc is written. One call claims the job with a
 * lease, fills AI_JOB_BATCH_SIZE rows in document-id order, then writes progress + cursor and
 * releases the lease — and that write triggers the next batch. A scheduled sweep re-nudges
 * jobs whose lease expired (a crashed worker). The person who started the job watches the doc.
 *
 * Usage is charged to the job's creator (they asked for it) and the workspace.
 */
import { FieldPath, type Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../../shared/config';
import { AI_JOB_BATCH_SIZE, type AiAutofillJob } from '../../shared/aiAutofill';
import { canEdit, principalsFor } from '../../shared/permissions';
import type { Database, Page, WorkspaceMember } from '../../shared/types';
import type { WsBucket } from '../snapshot';
import { firestoreAutofillStore, runAutofill, type AutofillStore } from './autofill';
import type { AiProvider } from './provider';

const LEASE_MS = 5 * 60_000;

export type JobBatchResult = 'processed' | 'finished' | 'not_runnable' | 'leased';

export async function processAutofillJobBatch(
  db: Firestore,
  bucket: WsBucket | null,
  jobId: string,
  opts: { store?: AutofillStore; provider?: AiProvider; now?: () => Date } = {}
): Promise<JobBatchResult> {
  const now = opts.now ?? (() => new Date());
  const ref = db.collection(COLLECTIONS.aiJobs).doc(jobId);

  const job = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return 'not_runnable' as const;
    const j = { ...(snap.data() as AiAutofillJob), id: snap.id };
    if (j.kind !== 'autofill_all' || (j.status !== 'queued' && j.status !== 'running')) return 'not_runnable' as const;
    if (j.leaseUntil && j.leaseUntil > now().toISOString()) return 'leased' as const;
    const at = now();
    tx.update(ref, { status: 'running', leaseUntil: new Date(at.getTime() + LEASE_MS).toISOString(), updatedAt: at.toISOString() });
    return j;
  });
  if (typeof job === 'string') return job;

  const finish = (patch: Partial<AiAutofillJob>) =>
    ref.update({ ...patch, leaseUntil: null, updatedAt: now().toISOString(), finishedAt: now().toISOString() });

  const dbSnap = await db.collection(COLLECTIONS.databases).doc(job.databaseId).get();
  const database = dbSnap.exists ? ({ ...(dbSnap.data() as Database), id: dbSnap.id } as Database) : null;
  if (!database || database.properties?.[job.propertyId]?.type !== 'ai_autofill') {
    await finish({ status: 'failed', error: 'The property no longer exists.' });
    return 'finished';
  }

  // Re-check the person who started the job on every batch: a removed, suspended or guest
  // creator stops the job, and rows they can't edit are skipped.
  const creatorSnap = await db.collection(COLLECTIONS.members).doc(`${job.workspaceId}_${job.createdBy}`).get();
  const creator = creatorSnap.exists ? (creatorSnap.data() as WorkspaceMember) : null;
  if (!creator || creator.status !== 'active' || creator.role === 'guest') {
    await finish({ status: 'failed', error: 'The person who started this job no longer has access.' });
    return 'finished';
  }
  const creatorPrincipals = principalsFor(job.createdBy, job.workspaceId, creator.role, creator.teamspaceIds ?? []);

  let q = db.collection(COLLECTIONS.pages).where('databaseId', '==', job.databaseId).orderBy(FieldPath.documentId()).limit(AI_JOB_BATCH_SIZE);
  if (job.cursor) q = q.startAfter(job.cursor);
  const snap = await q.get();

  const store = opts.store ?? firestoreAutofillStore(db, bucket);
  let { filled, skipped, failed, done } = job;
  let stopError: string | null = null;
  for (const d of snap.docs) {
    const page = { ...(d.data() as Page), id: d.id };
    if (page.deletedAt || page.isTemplate || page.workspaceId !== job.workspaceId) continue;
    if (!canEdit(page, creatorPrincipals)) {
      done += 1;
      skipped += 1;
      continue;
    }
    const outcomes = await runAutofill(store, {
      page,
      database,
      propertyIds: [job.propertyId],
      actorUid: job.createdBy,
      principals: null,
      force: job.force,
      provider: opts.provider,
    });
    done += 1;
    const o = outcomes[0];
    if (!o || o.status === 'skipped') skipped += 1;
    else if (o.status === 'filled' || o.status === 'empty') filled += 1;
    else {
      failed += 1;
      // Workspace-wide refusals stop the whole job; per-row ones (excluded page) don't.
      if (o.code === 'ai_limit' || o.code === 'ai_disabled' || o.code === 'ai_unavailable') {
        stopError = o.message || 'AI is not available.';
        break;
      }
    }
  }

  const last = snap.docs[snap.docs.length - 1];
  const fresh = await ref.get();
  const cancelled = fresh.get('status') === 'cancelled';
  const progress = { filled, skipped, failed, done, cursor: last ? last.id : job.cursor, total: Math.max(job.total, done) };
  if (cancelled) {
    await finish({ ...progress, status: 'cancelled' });
    return 'finished';
  }
  if (stopError) {
    await finish({ ...progress, status: 'failed', error: stopError });
    return 'finished';
  }
  if (snap.size < AI_JOB_BATCH_SIZE) {
    await finish({ ...progress, status: 'done', total: done });
    return 'finished';
  }
  // Releasing the lease is a write, which triggers the next batch.
  await ref.update({ ...progress, leaseUntil: null, updatedAt: now().toISOString() });
  return 'processed';
}

/** Jobs left running with an expired lease (a worker crashed or timed out): nudge them. */
export async function resumeStalledAutofillJobs(db: Firestore, now = new Date()): Promise<number> {
  const snap = await db.collection(COLLECTIONS.aiJobs).where('status', '==', 'running').limit(100).get();
  let nudged = 0;
  for (const d of snap.docs) {
    const j = d.data() as AiAutofillJob;
    if (j.kind !== 'autofill_all') continue;
    if (j.leaseUntil && j.leaseUntil > now.toISOString()) continue;
    if (Date.parse(j.updatedAt) > now.getTime() - 60_000) continue;
    await d.ref.update({ leaseUntil: null, updatedAt: now.toISOString() });
    nudged++;
  }
  return nudged;
}
