import { NextResponse } from 'next/server';
import { sanitizePublicState } from '@/lib/workspace/core/publicDoc';
import { mergeIntoSnapshot, readSnapshot } from '@/lib/workspace/core/snapshot';
import { loadPublicPage } from '@/lib/workspace/server/collab';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { createPage } from '@/lib/workspace/server/pages';

type Params = { params: Promise<{ token: string }> };

/** POST /api/share/{token}/duplicate?p=…: copy a published page into the caller's Private section. */
export async function POST(request: Request, { params }: Params) {
  return handle('share.duplicate', async () => {
    const { token } = await params;
    const ctx = await getWsContext(request);
    const sub = new URL(request.url).searchParams.get('p');
    const { page, meta } = await loadPublicPage(ctx.db, token, sub);
    if (!meta.allowDuplicate) throw new HttpError(403, 'Duplicating isn’t allowed for this page.', 'forbidden');
    const { page: copy } = await createPage(ctx, { parent: { type: 'private' }, kind: 'page', title: page.title ? `${page.title} (copy)` : '', icon: page.icon ?? null });
    if (!copy) throw new HttpError(500, 'Could not create the copy.', 'internal');
    const bucket = ctx.admin.adminStorage.bucket();
    const { state } = await readSnapshot(bucket, page.id);
    // The copy gets exactly what the public page shows (no private titles or database ids).
    const publicPageIds = new Set([meta.rootId, meta.id, ...meta.path.map((p) => p.id), ...meta.children.map((c) => c.id)]);
    const clean = sanitizePublicState(state, { publicPageIds });
    if (clean.byteLength) await mergeIntoSnapshot(bucket, copy.id, clean);
    return NextResponse.json({ page: copy }, { status: 201 });
  });
}
