import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiJsonError } from '@/lib/workspace/server/ai/errors';
import { generateRowsSchema, proposeRows } from '@/lib/workspace/server/ai/generate';

/**
 * POST /api/ws/ai/generate/rows { databaseId, text } → { rows, skipped }: rows in the
 * createRows input format, for a preview. The client creates them with the rows route.
 */
export async function POST(request: Request) {
  return handle('ai.generate.rows', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => generateRowsSchema.parse(d));
    const guard = await requireAi(ctx, 'generate_rows');
    return aiJsonError(async () => NextResponse.json(await proposeRows(ctx, guard, input.databaseId, input.text, request.signal)));
  });
}
