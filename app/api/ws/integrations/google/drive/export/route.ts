import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { exportPageToDrive } from '@/lib/workspace/server/google/workspaceOps';

const schema = z.object({ pageId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/), format: z.enum(['gdoc', 'pdf']) });

/** POST { pageId, format: 'gdoc' | 'pdf' } — export a page into the caller's Google Drive. */
export async function POST(request: Request) {
  return handle('google.drive.export', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    return NextResponse.json(await exportPageToDrive(ctx, input), { status: 201 });
  });
}
