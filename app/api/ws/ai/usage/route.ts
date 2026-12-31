import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { aiUsageReport } from '@/lib/workspace/server/ai/settings';

/** GET /api/ws/ai/usage?month=YYYY-MM (admins): usage by member and feature, cost, history. */
export async function GET(request: Request) {
  return handle('ai.usage', async () => {
    const ctx = await getWsContext(request);
    const month = new URL(request.url).searchParams.get('month') ?? undefined;
    return NextResponse.json(await aiUsageReport(ctx, month));
  });
}
