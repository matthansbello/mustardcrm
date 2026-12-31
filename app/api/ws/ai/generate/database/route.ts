import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiJsonError } from '@/lib/workspace/server/ai/errors';
import { generateDatabaseSchema, proposeDatabase } from '@/lib/workspace/server/ai/generate';

/** POST /api/ws/ai/generate/database { description } → { proposal } (a preview; nothing is created). */
export async function POST(request: Request) {
  return handle('ai.generate.database', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => generateDatabaseSchema.parse(d));
    const guard = await requireAi(ctx, 'generate_database');
    return aiJsonError(async () => NextResponse.json({ proposal: await proposeDatabase(guard, input.description, request.signal) }));
  });
}
