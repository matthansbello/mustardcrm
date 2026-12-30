import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { templateAction } from '@/lib/workspace/server/rowTemplates';
import { templateActionSchema } from '@/lib/workspace/shared/databaseSchemas';

type Params = { params: Promise<{ databaseId: string }> };

/** POST: row template actions — make a row from a template, set the default, set a recurrence. */
export async function POST(request: Request, { params }: Params) {
  return handle('databases.templates', async () => {
    const { databaseId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => templateActionSchema.parse(d));
    const result = await templateAction(ctx, databaseId, input);
    return NextResponse.json(result, { status: input.action === 'instantiate' ? 201 : 200 });
  });
}
