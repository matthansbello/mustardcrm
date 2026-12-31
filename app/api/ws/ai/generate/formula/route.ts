import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { aiJsonError } from '@/lib/workspace/server/ai/errors';
import { generateFormulaSchema, writeFormula } from '@/lib/workspace/server/ai/generate';

/**
 * POST /api/ws/ai/generate/formula { databaseId, propertyId?, request } →
 * { expression, explanation, resultType, attempts }. Only expressions that pass the formula
 * type checker against the database schema are returned (one retry with the checker's error).
 */
export async function POST(request: Request) {
  return handle('ai.generate.formula', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => generateFormulaSchema.parse(d));
    const guard = await requireAi(ctx, 'generate_formula');
    return aiJsonError(async () => NextResponse.json(await writeFormula(ctx, guard, input, request.signal)));
  });
}
