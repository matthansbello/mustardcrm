import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { databaseSchemaAction } from '@/lib/workspace/server/databaseSchema';
import { databaseSchemaActionSchema } from '@/lib/workspace/shared/databaseSchemas';

type Params = { params: Promise<{ databaseId: string }> };

/** POST: schema changes that span databases or set server-only fields (relations, sub-items, dependencies). */
export async function POST(request: Request, { params }: Params) {
  return handle('databases.schema', async () => {
    const { databaseId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => databaseSchemaActionSchema.parse(d));
    return NextResponse.json(await databaseSchemaAction(ctx, databaseId, input));
  });
}
