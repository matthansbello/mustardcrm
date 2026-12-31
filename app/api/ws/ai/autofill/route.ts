import { NextResponse } from 'next/server';
import { z } from 'zod';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import { canEdit } from '@/lib/workspace/shared/permissions';
import type { Page } from '@/lib/workspace/shared/types';
import { runAutofillWithFirestore } from '@/lib/workspace/core/ai/autofill';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { wsBucket } from '@/lib/workspace/server/content';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';

const schema = z.object({
  pageId: z.string().min(1).max(128),
  propertyIds: z.array(z.string().min(1).max(64)).min(1).max(20).optional(),
});

/**
 * POST /api/ws/ai/autofill { pageId, propertyIds? }: (re)generate a row's AI autofill values
 * now (the cell's Generate / Regenerate). Needs edit access to the row; charged to the caller.
 * Returns the per-property outcomes; the new values arrive through the row listener too.
 */
export async function POST(request: Request) {
  return handle('ai.autofill', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    const snap = await ctx.db.collection(COLLECTIONS.pages).doc(input.pageId).get();
    const page = snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null;
    if (!page || page.workspaceId !== ctx.workspaceId || !page.databaseId) throw new HttpError(404, 'Row not found.', 'not_found');
    if (!canEdit(page, ctx.principals)) throw new HttpError(403, 'You need edit access to this row.', 'forbidden');
    const guard = await requireAi(ctx, 'autofill');
    const outcomes = await runAutofillWithFirestore(ctx.db, wsBucket(ctx), {
      page,
      propertyIds: input.propertyIds,
      actorUid: ctx.uid,
      principals: ctx.principals,
      force: true,
      limitsChecked: true,
      provider: guard.provider,
    });
    const failed = outcomes.find((o) => o.status === 'blocked' || o.status === 'error');
    if (failed && outcomes.length === 1) {
      const status = failed.code === 'ai_no_access' ? 404 : failed.code === 'ai_limit' ? 429 : failed.code === 'ai_failed' ? 502 : 403;
      throw new HttpError(status, failed.message || 'AI autofill failed.', failed.code);
    }
    return NextResponse.json({ outcomes });
  });
}
