import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { submitInternalForm } from '@/lib/workspace/server/forms';

type Params = { params: Promise<{ viewId: string }> };

const schema = z.object({ answers: z.record(z.string(), z.unknown()) });

/**
 * POST /api/ws/forms/{viewId}/submit: an in-app form submission by a signed-in member with
 * edit access. Answers are validated against the form; the new row records its source.
 */
export async function POST(request: Request, { params }: Params) {
  return handle('forms.submit', async () => {
    const { viewId } = await params;
    const ctx = await getWsContext(request);
    const { answers } = await readJson(request, (d) => schema.parse(d));
    const result = await submitInternalForm(ctx, viewId, answers);
    if (!result.ok) return NextResponse.json({ error: result.message, code: 'invalid', errors: result.errors }, { status: 400 });
    return NextResponse.json({ ok: true, rowId: result.rowId, message: result.message }, { status: 201 });
  });
}
