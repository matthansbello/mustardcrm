import { NextResponse } from 'next/server';
import { FieldPath } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { isWorkspaceAdmin } from '@/lib/workspace/shared/permissions';
import type { Database, Page } from '@/lib/workspace/shared/types';
import { deriveComputed } from '@/lib/workspace/shared/workItems';

const bodySchema = z.object({
  task: z.literal('work_items'),
  cursor: z.string().max(128).regex(/^[A-Za-z0-9_-]*$/).nullish(),
});

const PAGE = 300;

/**
 * POST (workspace admins): fill the My Tasks fields (`computed.assigneeIds / dueAt / done`)
 * on rows written before Phase 3. One page of up to 300 pages per call; the client calls
 * again with `nextCursor` until it is null. Safe to repeat: unchanged rows aren't written.
 */
export async function POST(request: Request) {
  return handle('admin.backfill', async () => {
    const ctx = await getWsContext(request);
    if (!isWorkspaceAdmin(ctx.member?.role)) throw new HttpError(403, 'Only workspace admins can do that.', 'forbidden');
    const { cursor } = await readJson(request, (d) => bodySchema.parse(d));
    let query = ctx.db.collection(COLLECTIONS.pages).where('workspaceId', '==', ctx.workspaceId).orderBy(FieldPath.documentId()).limit(PAGE);
    if (cursor) query = query.startAfter(cursor);
    const snap = await query.get();
    const databases = new Map<string, Database | null>();
    const batch = ctx.db.batch();
    let updated = 0;
    for (const doc of snap.docs) {
      const page = doc.data() as Page;
      if (!page.databaseId || page.isTemplate) continue;
      if (!databases.has(page.databaseId)) {
        const d = await ctx.db.collection(COLLECTIONS.databases).doc(page.databaseId).get();
        databases.set(page.databaseId, d.exists ? (d.data() as Database) : null);
      }
      const database = databases.get(page.databaseId);
      if (!database) continue;
      const next = deriveComputed(database, page);
      const cur = page.computed ?? {};
      if (JSON.stringify(cur.assigneeIds ?? null) === JSON.stringify(next.assigneeIds) && (cur.dueAt ?? null) === next.dueAt && cur.done === next.done) continue;
      batch.update(doc.ref, { 'computed.assigneeIds': next.assigneeIds, 'computed.dueAt': next.dueAt, 'computed.done': next.done });
      updated++;
    }
    if (updated) await batch.commit();
    const last = snap.docs[snap.docs.length - 1];
    return NextResponse.json({ processed: snap.size, updated, nextCursor: snap.size === PAGE && last ? last.id : null });
  });
}
