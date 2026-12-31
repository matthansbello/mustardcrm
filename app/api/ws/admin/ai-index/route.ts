import { NextResponse } from 'next/server';
import { FieldPath } from 'firebase-admin/firestore';
import { z } from 'zod';
import { recordAudit } from '@/lib/workspace/core/records';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';

const bodySchema = z.object({
  cursor: z.string().max(128).regex(/^[A-Za-z0-9_-]*$/).nullish(),
});

const PAGE = 400;

/**
 * POST (workspace admins): "Rebuild search index" (Settings → AI). Queues every page of the
 * workspace for re-embedding (forced: the stored text hash is cleared, so a changed embedding
 * model re-embeds everything). The functions worker (wsAiIndexWorker) does the work in the
 * background, ~60 pages every 2 minutes. Call again with `nextCursor` until it is null.
 */
export async function POST(request: Request) {
  return handle('admin.ai_index', async () => {
    const ctx = await getWsContext(request);
    if (!isWorkspaceAdmin(ctx.member?.role)) throw new HttpError(403, 'Only workspace admins can do that.', 'forbidden');
    const { cursor } = await readJson(request, (d) => bodySchema.parse(d));
    let query = ctx.db.collection(COLLECTIONS.pages).where('workspaceId', '==', ctx.workspaceId).orderBy(FieldPath.documentId()).select().limit(PAGE);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    const now = new Date().toISOString();
    const batch = ctx.db.batch();
    for (const d of snap.docs) {
      batch.set(
        ctx.db.collection(COLLECTIONS.aiIndex).doc(d.id),
        { workspaceId: ctx.workspaceId, pageId: d.id, dueAt: now, firstQueuedAt: now, textHash: null, status: 'pending', attempts: 0 },
        { merge: true }
      );
    }
    if (snap.size) await batch.commit();
    if (!cursor) await recordAudit(ctx.db, { workspaceId: ctx.workspaceId, actorId: ctx.uid, action: 'ai.index_rebuilt', targetId: null });
    const last = snap.docs[snap.docs.length - 1];
    return NextResponse.json({ queued: snap.size, nextCursor: snap.size === PAGE && last ? last.id : null });
  });
}
