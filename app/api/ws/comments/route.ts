import { NextResponse } from 'next/server';
import { commentAction } from '@/lib/workspace/server/comments';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { commentActionSchema } from '@/lib/workspace/shared/schemas';

/** POST /api/ws/comments with `{ action, ... }`: create threads, reply, edit, delete, resolve, react. */
export async function POST(request: Request) {
  return handle('comments', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => commentActionSchema.parse(d));
    return NextResponse.json(await commentAction(ctx, input));
  });
}
