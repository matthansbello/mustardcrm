import { NextResponse } from 'next/server';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canEdit } from '@/lib/workspace/shared/permissions';
import type { AiAutofillJob } from '@/lib/workspace/shared/aiAutofill';
import type { Database, Page } from '@/lib/workspace/shared/types';
import { newId } from '@/lib/workspace/shared/ids';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { getWsContext, handle, HttpError, nowIso, readJson } from '@/lib/workspace/server/context';

const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), databaseId: z.string().min(1).max(128), propertyId: z.string().min(1).max(64), force: z.boolean().optional() }),
  z.object({ action: z.literal('cancel'), jobId: z.string().min(1).max(128) }),
]);

/**
 * POST /api/ws/ai/autofill/jobs
 *   { action: 'start', databaseId, propertyId, force? } → { jobId }: "Fill all rows". Needs edit
 *     access to the database; runs in Cloud Functions (wsAiJobsOnWritten), charged to the caller.
 *   { action: 'cancel', jobId } → { ok }: only the person who started it.
 * Progress: the client listens to ws_ai_jobs/{jobId} (readable by its creator).
 */
export async function POST(request: Request) {
  return handle('ai.autofill.jobs', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));

    if (input.action === 'cancel') {
      const ref = ctx.db.collection(COLLECTIONS.aiJobs).doc(input.jobId);
      const snap = await ref.get();
      const job = snap.data() as AiAutofillJob | undefined;
      if (!job || job.workspaceId !== ctx.workspaceId || job.createdBy !== ctx.uid) throw new HttpError(404, 'Job not found.', 'not_found');
      if (job.status === 'queued' || job.status === 'running') await ref.update({ status: 'cancelled', updatedAt: nowIso(), finishedAt: nowIso() });
      return NextResponse.json({ ok: true });
    }

    const dbSnap = await ctx.db.collection(COLLECTIONS.databases).doc(input.databaseId).get();
    const database = dbSnap.exists ? ({ ...(dbSnap.data() as Database), id: dbSnap.id } as Database) : null;
    if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
    if (database.properties?.[input.propertyId]?.type !== 'ai_autofill') throw new HttpError(400, 'That property is not an AI autofill property.', 'bad_request');
    const containerSnap = await ctx.db.collection(COLLECTIONS.pages).doc(database.containerPageId).get();
    const container = containerSnap.exists ? (containerSnap.data() as Page) : null;
    if (!container || container.deletedAt || !canEdit(container, ctx.principals)) throw new HttpError(403, 'You need edit access to this database.', 'forbidden');

    // Checks the AI switch, role and limits up front (the job re-checks limits per row).
    const guard = await requireAi(ctx, 'autofill');
    const blocked = await guard.access.check(container);
    if (blocked && blocked !== 'no_access') throw new HttpError(403, blocked === 'excluded' ? 'This database is excluded from AI.' : 'AI is turned off for this teamspace.', `ai_${blocked}`);

    // One running job per property at a time.
    const running = await ctx.db
      .collection(COLLECTIONS.aiJobs)
      .where('workspaceId', '==', ctx.workspaceId)
      .where('createdBy', '==', ctx.uid)
      .where('databaseId', '==', database.id)
      .limit(20)
      .get();
    const existing = running.docs.map((d) => ({ ...(d.data() as AiAutofillJob), id: d.id })).find((j) => j.propertyId === input.propertyId && (j.status === 'queued' || j.status === 'running'));
    if (existing) return NextResponse.json({ jobId: existing.id, existing: true });

    const count = await ctx.db.collection(COLLECTIONS.pages).where('databaseId', '==', database.id).count().get();
    const now = nowIso();
    const job: AiAutofillJob = {
      id: newId(),
      kind: 'autofill_all',
      workspaceId: ctx.workspaceId,
      databaseId: database.id,
      propertyId: input.propertyId,
      createdBy: ctx.uid,
      status: 'queued',
      total: count.data().count,
      done: 0,
      filled: 0,
      skipped: 0,
      failed: 0,
      cursor: null,
      force: !!input.force,
      error: null,
      leaseUntil: null,
      createdAt: now,
      updatedAt: now,
      finishedAt: null,
    };
    await ctx.db.collection(COLLECTIONS.aiJobs).doc(job.id).set(job);
    return NextResponse.json({ jobId: job.id }, { status: 201 });
  });
}
