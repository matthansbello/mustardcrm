import { NextResponse } from 'next/server';
import { retryRun } from '@/lib/workspace/server/automations';
import { getWsContext, handle } from '@/lib/workspace/server/context';

type Params = { params: Promise<{ runId: string }> };

/** POST /api/ws/automations/runs/{runId}/retry: re-run a failed automation run. */
export async function POST(request: Request, { params }: Params) {
  return handle('automations.retry', async () => {
    const { runId } = await params;
    const ctx = await getWsContext(request);
    return NextResponse.json(await retryRun(ctx, runId, new URL(request.url).origin));
  });
}
