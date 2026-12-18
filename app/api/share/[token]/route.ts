import { NextResponse } from 'next/server';
import { loadPublicPage } from '@/lib/workspace/server/collab';
import { handle, loadAdmin } from '@/lib/workspace/server/context';

type Params = { params: Promise<{ token: string }> };

/**
 * GET /api/share/{token}?p={subPageId}: metadata of a page published to the web.
 * No sign-in. Only the published page and its sub-pages are reachable; nothing else
 * (no ACLs, ids of other pages, workspace or member data) is returned.
 */
export async function GET(request: Request, { params }: Params) {
  return handle('share.meta', async () => {
    const { token } = await params;
    const admin = await loadAdmin();
    const sub = new URL(request.url).searchParams.get('p');
    const { meta } = await loadPublicPage(admin.adminDb, token, sub);
    return NextResponse.json({ page: meta }, { headers: { 'Cache-Control': 'public, max-age=30, s-maxage=30', 'X-Robots-Tag': 'noindex, nofollow' } });
  });
}
