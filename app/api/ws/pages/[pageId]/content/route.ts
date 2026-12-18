import { getWsContext, handle, HttpError, nowIso } from '@/lib/workspace/server/context';
import { deriveContent, loadSnapshot, mergeUpdate } from '@/lib/workspace/server/content';
import { assertCanEdit, assertCanView, loadPage } from '@/lib/workspace/server/pages';
import { COLLECTIONS } from '@/lib/workspace/shared/config';

type Params = { params: Promise<{ pageId: string }> };

const BINARY = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, no-store' };

/** GET: the page's merged Yjs state (empty body when the page has no content yet). */
export async function GET(request: Request, { params }: Params) {
  return handle('content.get', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    assertCanView(ctx, await loadPage(ctx, pageId));
    const { state } = await loadSnapshot(ctx, pageId);
    return new Response(Buffer.from(state), { headers: BINARY });
  });
}

/** PUT: body is a Yjs update. Merges it, refreshes derived metadata, returns the merged state. */
export async function PUT(request: Request, { params }: Params) {
  return handle('content.put', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    const page = await loadPage(ctx, pageId);
    assertCanEdit(ctx, page);
    if (page.deletedAt) throw new HttpError(409, 'This page is in the trash.', 'trashed');
    if (page.locked) throw new HttpError(423, 'This page is locked.', 'locked');

    const update = new Uint8Array(await request.arrayBuffer());
    const { doc, state, changed } = await mergeUpdate(ctx, pageId, update);

    if (changed) {
      const derived = deriveContent(doc);
      const now = nowIso();
      await ctx.db.collection(COLLECTIONS.pages).doc(pageId).update({
        plainTextPreview: derived.plainTextPreview,
        linkedPageIds: derived.linkedPageIds,
        mentionedUserIds: derived.mentionedUserIds,
        lastEditedAt: now,
        lastEditedBy: ctx.uid,
        updatedAt: now,
        updatedBy: ctx.uid,
      });
    }
    return new Response(Buffer.from(state), { headers: { ...BINARY, 'X-Ws-Changed': changed ? '1' : '0' } });
  });
}
