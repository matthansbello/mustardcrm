import { loadVersionState } from '@/lib/workspace/server/collab';
import { getWsContext, handle } from '@/lib/workspace/server/context';

type Params = { params: Promise<{ pageId: string; versionId: string }> };

/** GET: the Yjs state of a content version (for preview and restore). */
export async function GET(request: Request, { params }: Params) {
  return handle('versions.get', async () => {
    const { pageId, versionId } = await params;
    const ctx = await getWsContext(request);
    const state = await loadVersionState(ctx, pageId, versionId);
    return new Response(Buffer.from(state), { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=3600' } });
  });
}
