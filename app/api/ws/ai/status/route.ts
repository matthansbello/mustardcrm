import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { aiStatus } from '@/lib/workspace/server/ai/guard';
import { aiModels } from '@/lib/workspace/core/ai';

/**
 * GET /api/ws/ai/status: whether AI entry points should show for the caller (workspace
 * switch, model configured, role), their limits and this month's usage. Spends no rate token.
 */
export async function GET(request: Request) {
  return handle('ai.status', async () => {
    const ctx = await getWsContext(request);
    const status = await aiStatus(ctx);
    return NextResponse.json({
      ...status,
      available: status.enabled && status.configured && status.allowedForRole,
      imageGeneration: !!aiModels().imageModel,
    });
  });
}
