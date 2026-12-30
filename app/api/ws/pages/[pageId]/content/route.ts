import { afterContentSaved } from '@/lib/workspace/core/afterSave';
import { coreEnvFromProcess } from '@/lib/workspace/core/records';
import { MAX_CONTENT_UPDATE_BYTES } from '@/lib/workspace/shared/config';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { loadSnapshot, mergeUpdate, wsBucket } from '@/lib/workspace/server/content';
import { assertCanEdit, assertCanView, loadPage } from '@/lib/workspace/server/pages';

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

/**
 * PUT: body is a Yjs update. Merges it, refreshes derived metadata (versions, mentions,
 * Updates feed) and returns the merged state. Used when the collab server isn't configured.
 */
export async function PUT(request: Request, { params }: Params) {
  return handle('content.put', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    const page = await loadPage(ctx, pageId);
    assertCanEdit(ctx, page);
    if (page.deletedAt) throw new HttpError(409, 'This page is in the trash.', 'trashed');
    if (page.archivedAt) throw new HttpError(409, 'This page is archived.', 'archived');
    if (page.locked) throw new HttpError(423, 'This page is locked.', 'locked');

    // Refuse oversized bodies before buffering them (and again after, for chunked bodies).
    const declared = Number(request.headers.get('content-length') || 0);
    if (declared > MAX_CONTENT_UPDATE_BYTES) throw new HttpError(413, 'This change is too large to save in one go.', 'too_large');
    const update = new Uint8Array(await request.arrayBuffer());
    if (update.byteLength > MAX_CONTENT_UPDATE_BYTES) throw new HttpError(413, 'This change is too large to save in one go.', 'too_large');
    const { doc, state, changed } = await mergeUpdate(ctx, pageId, update);
    if (changed) await afterContentSaved(coreEnvFromProcess(ctx.db), wsBucket(ctx), { page, uid: ctx.uid, doc, state });
    return new Response(Buffer.from(state), { headers: { ...BINARY, 'X-Ws-Changed': changed ? '1' : '0' } });
  });
}
