import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { createPage } from '@/lib/workspace/server/pages';
import { createPageSchema } from '@/lib/workspace/shared/schemas';

/** POST /api/ws/pages: create a page, a database (full-page or inline) or a database row. */
export async function POST(request: Request) {
  return handle('pages.create', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => createPageSchema.parse(d));
    const result = await createPage(ctx, input);
    return NextResponse.json(result, { status: 201 });
  });
}
