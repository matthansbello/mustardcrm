import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listMyTasks } from '@/lib/workspace/server/myTasks';

/** GET: open database rows assigned to the caller (My Tasks on Home). */
export async function GET(request: Request) {
  return handle('myTasks.list', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json(await listMyTasks(ctx), { headers: { 'Cache-Control': 'private, no-store' } });
  });
}
