import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { createGeneratedDatabase, createGeneratedDatabaseSchema } from '@/lib/workspace/server/ai/generate';

/**
 * POST /api/ws/ai/generate/database/create { proposal, parent } → { rootPageId, page }.
 * Creates the proposal the user confirmed (re-validated; no model call, so no AI usage).
 */
export async function POST(request: Request) {
  return handle('ai.generate.database.create', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => createGeneratedDatabaseSchema.parse(d));
    return NextResponse.json(await createGeneratedDatabase(ctx, input.proposal, input.parent), { status: 201 });
  });
}
