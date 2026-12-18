import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { bootstrapWorkspace } from '@/lib/workspace/server/bootstrap';

/** POST /api/ws/bootstrap: provision membership (from the CRM) and return the workspace. */
export async function POST(request: Request) {
  return handle('bootstrap', async () => {
    const ctx = await getWsContext(request, { allowNonMember: true });
    const result = await bootstrapWorkspace(ctx);
    return NextResponse.json(result);
  });
}
