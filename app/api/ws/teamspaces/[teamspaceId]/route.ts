import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { teamspaceAction } from '@/lib/workspace/server/teamspaces';
import { teamspaceActionSchema } from '@/lib/workspace/shared/schemas';

type Params = { params: Promise<{ teamspaceId: string }> };

/** POST /api/ws/teamspaces/{id} with `{ action, ... }`: update, join, leave, request access, members, owners. */
export async function POST(request: Request, { params }: Params) {
  return handle('teamspaces.action', async () => {
    const { teamspaceId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => teamspaceActionSchema.parse(d));
    return NextResponse.json(await teamspaceAction(ctx, teamspaceId, input));
  });
}
