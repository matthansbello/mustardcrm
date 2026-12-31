import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listArchived } from '@/lib/workspace/server/search';

/** GET /api/ws/archive: archived pages and rows the caller can see, newest first. */
export async function GET(request: Request) {
  return handle('archive', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ items: await listArchived(ctx) });
  });
}
