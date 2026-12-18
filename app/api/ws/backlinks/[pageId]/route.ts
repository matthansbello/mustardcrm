import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { assertCanView, loadPage } from '@/lib/workspace/server/pages';
import { backlinks } from '@/lib/workspace/server/search';

type Params = { params: Promise<{ pageId: string }> };

/** GET: pages linking to this one that the caller can see. */
export async function GET(request: Request, { params }: Params) {
  return handle('backlinks', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    assertCanView(ctx, await loadPage(ctx, pageId));
    return NextResponse.json({ pages: await backlinks(ctx, pageId) });
  });
}
