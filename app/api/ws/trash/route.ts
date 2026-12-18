import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listTrash } from '@/lib/workspace/server/search';

/** GET /api/ws/trash: trashed pages and rows the caller can see, newest first. */
export async function GET(request: Request) {
  return handle('trash', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ items: await listTrash(ctx) });
  });
}
