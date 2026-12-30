import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { attachDriveFile } from '@/lib/workspace/server/google/workspaceOps';

const id = z.string().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/);
const schema = z.object({ pageId: id, propertyId: id, fileId: id });

/** POST { pageId, propertyId, fileId } — add a Drive file (link) to a row's Files property. */
export async function POST(request: Request) {
  return handle('google.drive.attach', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    return NextResponse.json(await attachDriveFile(ctx, input));
  });
}
