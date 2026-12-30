import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parentRefSchema } from '@/lib/workspace/shared/schemas';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { driveFileIdFrom } from '@/lib/workspace/server/google/sheetsMapping';
import { importGoogleDoc } from '@/lib/workspace/server/google/workspaceOps';

const schema = z.object({ file: z.string().min(1).max(500), parent: parentRefSchema.default({ type: 'private' }) });

/** POST { file: id or URL, parent? } — import a Google Doc as a new page. */
export async function POST(request: Request) {
  return handle('google.docs.import', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    const fileId = driveFileIdFrom(input.file);
    if (!fileId) throw new HttpError(400, 'Paste a Google Doc link or pick a Doc.', 'bad_request');
    const result = await importGoogleDoc(ctx, { fileId, parent: input.parent });
    return NextResponse.json(result, { status: 201 });
  });
}
