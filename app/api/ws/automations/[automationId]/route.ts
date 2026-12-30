import { NextResponse } from 'next/server';
import { automationAction } from '@/lib/workspace/server/automations';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { automationActionRequestSchema } from '@/lib/workspace/shared/automationSchemas';

type Params = { params: Promise<{ automationId: string }> };

/** POST /api/ws/automations/{id} with `{ action }`: update, setEnabled, rotateSecret, delete. */
export async function POST(request: Request, { params }: Params) {
  return handle('automations.action', async () => {
    const { automationId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => automationActionRequestSchema.parse(d));
    return NextResponse.json(await automationAction(ctx, automationId, input, new URL(request.url).origin));
  });
}
