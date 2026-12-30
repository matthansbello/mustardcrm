import { NextResponse } from 'next/server';
import { previewAffectedPages } from '@/lib/workspace/server/automations';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { automationPreviewSchema } from '@/lib/workspace/shared/automationSchemas';

/** POST /api/ws/automations/preview: rows (that the caller can read) matching a filter. */
export async function POST(request: Request) {
  return handle('automations.preview', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => automationPreviewSchema.parse(d));
    return NextResponse.json(await previewAffectedPages(ctx, input));
  });
}
