import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { createRows } from '@/lib/workspace/server/pages';
import { createRowsSchema } from '@/lib/workspace/shared/schemas';

type Params = { params: Promise<{ databaseId: string }> };

/** POST: bulk-create up to 500 rows (CSV import, paste). */
export async function POST(request: Request, { params }: Params) {
  return handle('rows.create', async () => {
    const { databaseId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => createRowsSchema.parse(d));
    return NextResponse.json(await createRows(ctx, databaseId, input.rows), { status: 201 });
  });
}
