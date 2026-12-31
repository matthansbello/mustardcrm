import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { exportDownloadUrl } from '@/lib/workspace/server/workspaceExport';

type Params = { params: Promise<{ exportId: string }> };

/** GET /api/ws/exports/{id}: a 10-minute signed download URL for a finished export (admins) → { url }. */
export async function GET(request: Request, { params }: Params) {
  return handle('exports.download', async () => {
    const { exportId } = await params;
    const ctx = await getWsContext(request);
    return NextResponse.json({ url: await exportDownloadUrl(ctx, exportId) });
  });
}
