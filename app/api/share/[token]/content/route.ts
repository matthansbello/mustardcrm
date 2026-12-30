import { sanitizePublicState } from '@/lib/workspace/core/publicDoc';
import { readSnapshot } from '@/lib/workspace/core/snapshot';
import { loadPublicPage } from '@/lib/workspace/server/collab';
import { handle, loadAdmin } from '@/lib/workspace/server/context';

type Params = { params: Promise<{ token: string }> };

/**
 * GET /api/share/{token}/content?p={subPageId}: the published page's Yjs state (read-only),
 * cleaned of private page titles, people's ids and database ids (lib/workspace/core/publicDoc).
 */
export async function GET(request: Request, { params }: Params) {
  return handle('share.content', async () => {
    const { token } = await params;
    const admin = await loadAdmin();
    const sub = new URL(request.url).searchParams.get('p');
    const { page, meta } = await loadPublicPage(admin.adminDb, token, sub);
    const { state } = await readSnapshot(admin.adminStorage.bucket(), page.id);
    const publicPageIds = new Set([meta.rootId, meta.id, ...meta.path.map((p) => p.id), ...meta.children.map((c) => c.id)]);
    const clean = sanitizePublicState(state, { publicPageIds });
    return new Response(Buffer.from(clean), {
      headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=30', 'X-Robots-Tag': 'noindex, nofollow' },
    });
  });
}
