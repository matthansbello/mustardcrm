import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { searchPages } from '@/lib/workspace/server/search';

/** GET /api/ws/search?q=…&archived=1: pages the caller can read, best matches first. */
export async function GET(request: Request) {
  return handle('search', async () => {
    const ctx = await getWsContext(request);
    const url = new URL(request.url);
    const q = (url.searchParams.get('q') || '').slice(0, 200);
    const hits = await searchPages(ctx, q, { includeArchived: url.searchParams.get('archived') === '1' });
    return NextResponse.json({ hits });
  });
}
