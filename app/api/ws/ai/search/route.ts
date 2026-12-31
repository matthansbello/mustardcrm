import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiJsonError } from '@/lib/workspace/server/ai/errors';
import { smartSearch, smartSearchSchema } from '@/lib/workspace/server/ai/generate';

/**
 * POST /api/ws/ai/search { query } → { result: { databaseId, containerPageId, title, filter,
 * sorts, summary } | null, message? }. The client runs the filter with the shared query engine.
 */
export async function POST(request: Request) {
  return handle('ai.search', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => smartSearchSchema.parse(d));
    const guard = await requireAi(ctx, 'smart_search');
    return aiJsonError(async () => NextResponse.json(await smartSearch(ctx, guard, input.query, request.signal)));
  });
}
