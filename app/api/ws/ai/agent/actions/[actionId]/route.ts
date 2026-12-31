import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { actOnAgentAction, getAgentAction } from '@/lib/workspace/server/ai/agent';

type Params = { params: Promise<{ actionId: string }> };

const bodySchema = z.object({ op: z.enum(['confirm', 'cancel', 'undo']) });

/** GET: one of my agent proposals (status, preview, undoable). */
export async function GET(request: Request, { params }: Params) {
  return handle('ai.agent.action.get', async () => {
    const { actionId } = await params;
    const ctx = await getWsContext(request);
    return NextResponse.json({ action: await getAgentAction(ctx, actionId) });
  });
}

/**
 * POST { op: 'confirm' | 'cancel' | 'undo' }: the ONLY way an agent write is executed. The
 * write is re-validated with the caller's current permissions, recorded in the audit log and
 * stores undo data.
 */
export async function POST(request: Request, { params }: Params) {
  return handle('ai.agent.action', async () => {
    const { actionId } = await params;
    const ctx = await getWsContext(request);
    const { op } = await readJson(request, (d) => bodySchema.parse(d));
    return NextResponse.json({ action: await actOnAgentAction(ctx, actionId, op) });
  });
}
